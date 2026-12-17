import type { QueueDatabase } from "../offline-queue/sqlite-store";
import type { Scope } from "./lifecycle";
import type { Row, Sample, TelemetryStore } from "./telemetry";

interface SqlRow { seq: number; payload: string; received_at: number | null }
const keys = (scope: Scope) => [scope.ownerId, scope.assignmentId, scope.tripId, scope.executionId] as const;
const where = "owner_id = ? AND assignment_id = ? AND trip_id = ? AND execution_id = ?";

export type BackgroundLease = Readonly<{ id: string; scope: Scope; startsAt: number; expiresAt: number }>;
export type GpsRejection = "INVALID_GPS_SAMPLE" | "VALIDATION_ERROR" | "GPS_SEQUENCE_CONFLICT";
export interface GpsSummary {
  synchronized?: number;
  measured: number | null; confirmed: number | null; received: number | null; pending: number; rejected: number;
}
export interface BackgroundTelemetryStore extends TelemetryStore {
  extendBackground(lease: BackgroundLease, expiresAt: number, now: number): Promise<boolean>;
  pendingBatch(scope: Scope, cutoff: number): Promise<readonly Row[]>;
  summary(scope: Scope): Promise<GpsSummary>;
  revokeOrphanedBackground(): Promise<void>;
  armBackground(lease: BackgroundLease): Promise<void>;
  revokeBackground(id: string): Promise<void>;
  appendBackground(sample: Sample, lease: BackgroundLease, authorized: () => boolean): Promise<boolean>;
  quarantine(scope: Scope, sampleId: string, reason: GpsRejection): Promise<void>;
  quarantineCount(scope: Scope): Promise<number>;
}
const scopeKey = (scope: Scope) => JSON.stringify([...keys(scope), scope.generation]);
const insert = `INSERT INTO driver_gps
  (owner_id, assignment_id, trip_id, execution_id, sample_id, measured_at, payload)
  VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`;
const parameters = (sample: Sample) => [...keys(sample.scope), sample.id, sample.measuredAt, JSON.stringify(sample)] as const;

export async function openTelemetryStore(database: QueueDatabase): Promise<BackgroundTelemetryStore> {
  await database.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
  await database.transaction(async tx => {
    const [version] = await tx.all<{ user_version: number }>("PRAGMA user_version");
    if (!version || ![0, 1].includes(version.user_version)) throw new Error("UNSUPPORTED_TELEMETRY_SCHEMA");
    await tx.exec(`
      CREATE TABLE IF NOT EXISTS driver_gps (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL, assignment_id TEXT NOT NULL, trip_id TEXT NOT NULL, execution_id TEXT NOT NULL,
        sample_id TEXT NOT NULL, measured_at INTEGER NOT NULL, payload TEXT NOT NULL,
        received_at INTEGER CHECK(received_at IS NULL OR received_at >= 0),
        UNIQUE (owner_id, assignment_id, trip_id, execution_id, sample_id),
        UNIQUE (owner_id, assignment_id, trip_id, execution_id, measured_at)
      );
      CREATE INDEX IF NOT EXISTS driver_gps_scope_seq ON driver_gps(owner_id, assignment_id, trip_id, execution_id, seq);
      CREATE TABLE IF NOT EXISTS driver_gps_quarantine (
        seq INTEGER PRIMARY KEY REFERENCES driver_gps(seq) ON DELETE CASCADE,
        reason TEXT NOT NULL CHECK(reason IN ('INVALID_GPS_SAMPLE', 'VALIDATION_ERROR', 'GPS_SEQUENCE_CONFLICT'))
      );
      PRAGMA user_version = 1;
    `);
  });
  return {
    async append(sample) {
      return database.transaction(async tx => (await tx.run(insert, ...parameters(sample))).changes === 1);
    },
    async revokeOrphanedBackground() {
      await database.transaction(async tx => {
        const [table] = await tx.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'driver_gps_lease'");
        if (table) await tx.run("UPDATE driver_gps_lease SET active = 0 WHERE slot = 1 AND active = 1");
      });
    },
    async armBackground(lease) {
      await database.transaction(async tx => {
        await tx.exec(`CREATE TABLE IF NOT EXISTS driver_gps_lease (
          slot INTEGER PRIMARY KEY CHECK(slot = 1), id TEXT NOT NULL, scope TEXT NOT NULL,
          starts_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
          active INTEGER NOT NULL CHECK(active IN (0, 1))
        );`);
        await tx.run(`INSERT INTO driver_gps_lease(slot, id, scope, starts_at, expires_at, active)
          VALUES (1, ?, ?, ?, ?, 1) ON CONFLICT(slot) DO UPDATE SET id = excluded.id, scope = excluded.scope,
          starts_at = excluded.starts_at, expires_at = excluded.expires_at, active = 1`,
        lease.id, scopeKey(lease.scope), lease.startsAt, lease.expiresAt);
      });
    },
    async extendBackground(lease, expiresAt, now) {
      return database.transaction(async tx => (await tx.run(
        "UPDATE driver_gps_lease SET expires_at = ? WHERE slot = 1 AND active = 1 AND id = ? AND scope = ? AND expires_at = ? AND expires_at > ?",
        expiresAt, lease.id, scopeKey(lease.scope), lease.expiresAt, now)).changes === 1);
    },
    async revokeBackground(id) {
      await database.transaction(async tx => {
        await tx.run("UPDATE driver_gps_lease SET active = 0 WHERE id = ?", id);
      });
    },
    async appendBackground(sample, lease, authorized) {
      return database.transaction(async tx => {
        if (!authorized()) return false;
        const [match] = await tx.all<{ active: number }>(`SELECT active FROM driver_gps_lease
          WHERE slot = 1 AND active = 1 AND id = ? AND scope = ? AND starts_at = ? AND expires_at = ?
          AND starts_at <= ? AND expires_at > ?`, lease.id, scopeKey(sample.scope), lease.startsAt, lease.expiresAt,
        sample.measuredAt, sample.capturedAt);
        if (!match || !authorized()) return false;
        return (await tx.run(insert, ...parameters(sample))).changes === 1;
      });
    },
    list(scope, pendingOnly) {
      return database.all<SqlRow>(`SELECT seq, payload, received_at FROM driver_gps
        WHERE ${where} ${pendingOnly ? "AND received_at IS NULL AND seq NOT IN (SELECT seq FROM driver_gps_quarantine)" : ""} ORDER BY seq`, ...keys(scope))
        .then(rows => rows.map((row): Row => ({
          sample: JSON.parse(row.payload), sequence: row.seq, receivedAt: row.received_at ?? undefined,
        })));
    },
    async pendingBatch(scope, cutoff) {
      const rows = await database.all<SqlRow>(`SELECT seq, payload FROM driver_gps
        WHERE ${where} AND received_at IS NULL AND measured_at <= ?
        AND seq NOT IN (SELECT seq FROM driver_gps_quarantine) ORDER BY seq LIMIT 20`, ...keys(scope), cutoff);
      return rows.map(row => ({ sample: JSON.parse(row.payload), sequence: row.seq }));
    },
    async summary(scope) {
      const [row] = await database.all<GpsSummary>(`SELECT MAX(measured_at) AS measured,
        MAX(CASE WHEN received_at IS NOT NULL THEN measured_at END) AS confirmed,
        MAX(received_at) AS received, COUNT(received_at) AS synchronized,
        COUNT(CASE WHEN received_at IS NULL AND q.seq IS NULL THEN 1 END) AS pending,
        COUNT(q.seq) AS rejected
        FROM driver_gps g LEFT JOIN driver_gps_quarantine q ON g.seq = q.seq WHERE ${where}`, ...keys(scope));
      return row;
    },
    async quarantine(scope, sampleId, reason) {
      await database.transaction(async tx => {
        await tx.run(`INSERT OR IGNORE INTO driver_gps_quarantine (seq, reason)
          SELECT seq, ? FROM driver_gps WHERE ${where} AND sample_id = ? AND received_at IS NULL`,
        reason, ...keys(scope), sampleId);
      });
    },
    async quarantineCount(scope) {
      const [row] = await database.all<{ count: number }>(`SELECT COUNT(*) AS count FROM driver_gps
        WHERE ${where} AND seq IN (SELECT seq FROM driver_gps_quarantine)`, ...keys(scope));
      return row.count;
    },
    async acknowledge(scope, acknowledgements) {
      await database.transaction(async tx => {
        for (const ack of acknowledgements) {
          await tx.run(`UPDATE driver_gps SET received_at = ? WHERE ${where} AND sample_id = ? AND received_at IS NULL`,
            ack.receivedAt, ...keys(scope), ack.id);
        }
      });
    },
  };
}
