import { sameSeal, type Entry, type Issue, type QueueStore, type Status,
  type Transmission } from "./envelope";

type SqlValue = string | number | null;
export interface SqlConnection {
  run(sql: string, ...parameters: SqlValue[]): Promise<{ changes: number }>;
  all<T>(sql: string, ...parameters: SqlValue[]): Promise<readonly T[]>;
  exec(sql: string): Promise<void>;
}
export interface QueueDatabase extends SqlConnection {
  transaction<T>(work: (connection: SqlConnection) => Promise<T>): Promise<T>;
}

const schema = `
  CREATE TABLE IF NOT EXISTS driver_queue (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    row_revision INTEGER NOT NULL DEFAULT 0 CHECK(row_revision >= 0),
    owner_id TEXT NOT NULL,
    command_key TEXT NOT NULL,
    assignment_id TEXT NOT NULL,
    trip_id TEXT NOT NULL,
    wire TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN
      ('PENDING', 'RETRY_WAIT', 'CONFIRMED', 'AUTH_PAUSED', 'CONFLICT', 'QUARANTINED', 'REJECTED')),
    transmission TEXT NOT NULL DEFAULT 'NEVER_SENT' CHECK(transmission IN ('NEVER_SENT', 'SENT_UNCERTAIN')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
    issue TEXT,
    retry_at INTEGER,
    receipt_assignment_version INTEGER,
    receipt_trip_version INTEGER,
    confirmed_at INTEGER,
    UNIQUE (owner_id, command_key),
    CHECK (status != 'CONFIRMED' OR (transmission = 'SENT_UNCERTAIN' AND attempts > 0
      AND receipt_assignment_version IS NOT NULL AND receipt_assignment_version > 0
      AND receipt_trip_version IS NOT NULL AND receipt_trip_version > 0 AND confirmed_at IS NOT NULL))
  );
  CREATE INDEX IF NOT EXISTS driver_queue_owner_order ON driver_queue (owner_id, seq);
  CREATE UNIQUE INDEX IF NOT EXISTS driver_queue_active_chain ON driver_queue (owner_id, trip_id, assignment_id)
    WHERE status != 'CONFIRMED';
`;

interface Row {
  seq: number;
  row_revision: number;
  owner_id: string;
  command_key: string;
  assignment_id: string;
  trip_id: string;
  wire: string;
  fingerprint: string;
  status: Status;
  transmission: Transmission;
  attempts: number;
  issue: Issue | null;
  retry_at: number | null;
  receipt_assignment_version: number | null;
  receipt_trip_version: number | null;
  confirmed_at: number | null;
}
function read(row: Row): Entry {
  const ids = { ownerId: row.owner_id, key: row.command_key, assignmentId: row.assignment_id, tripId: row.trip_id };
  return {
    sequence: row.seq, revision: row.row_revision, command: { ...ids, wire: row.wire, fingerprint: row.fingerprint },
    status: row.status, transmission: row.transmission, attempts: row.attempts,
    issue: row.issue ?? undefined, retryAt: row.retry_at ?? undefined, confirmedAt: row.confirmed_at ?? undefined,
    receipt: row.status === "CONFIRMED" && row.receipt_assignment_version !== null && row.receipt_trip_version !== null ?
      { ...ids, fingerprint: row.fingerprint, assignmentVersion: row.receipt_assignment_version,
        tripVersion: row.receipt_trip_version } : undefined,
  };
}

export async function createSqliteQueueStore(db: QueueDatabase): Promise<QueueStore> {
  await db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
  await db.transaction(async tx => {
    const [current] = await tx.all<{ user_version: number }>("PRAGMA user_version");
    if (!current || ![0, 1].includes(current.user_version)) throw new Error("UNSUPPORTED_QUEUE_SCHEMA");
    await tx.exec(schema);
    if (current.user_version === 0) await tx.exec("PRAGMA user_version = 1");
  });
  return {
    append(command) {
      return db.transaction(async tx => {
        const { ownerId, key, assignmentId, tripId, wire, fingerprint } = command;
        const byKey = () => tx.all<Row>("SELECT * FROM driver_queue WHERE owner_id = ? AND command_key = ?", ownerId, key);
        const [previous] = await byKey();
        if (previous) {
          const existing = read(previous);
          if (!sameSeal(existing.command, command)) throw new Error("COMMAND_KEY_CONFLICT");
          return existing;
        }
        const result = await tx.run(`INSERT OR IGNORE INTO driver_queue
          (owner_id, command_key, assignment_id, trip_id, wire, fingerprint) VALUES (?, ?, ?, ?, ?, ?)`,
        ownerId, key, assignmentId, tripId, wire, fingerprint);
        if (result.changes !== 1) throw new Error("CHAIN_BLOCKED");
        const [created] = await byKey();
        if (!created) throw new Error("QUEUE_WRITE_FAILED");
        return read(created);
      });
    },
    async list(ownerId) {
      return (await db.all<Row>("SELECT * FROM driver_queue WHERE owner_id = ? ORDER BY seq", ownerId)).map(read);
    },
    async save(previous, next) {
      if (previous.status === "CONFIRMED" || !sameSeal(previous.command, next.command) ||
        previous.sequence !== next.sequence || next.revision !== previous.revision + 1 ||
        (previous.transmission === "SENT_UNCERTAIN" && next.transmission === "NEVER_SENT")) {
        throw new Error("INVALID_QUEUE_TRANSITION");
      }
      const result = await db.transaction(tx => tx.run(`UPDATE driver_queue SET row_revision = ?, status = ?,
        transmission = ?, attempts = ?, issue = ?, retry_at = ?, receipt_assignment_version = ?,
        receipt_trip_version = ?, confirmed_at = ? WHERE seq = ? AND owner_id = ? AND command_key = ? AND row_revision = ?`,
      next.revision, next.status, next.transmission, next.attempts, next.issue ?? null, next.retryAt ?? null,
      next.receipt?.assignmentVersion ?? null, next.receipt?.tripVersion ?? null, next.confirmedAt ?? null,
      previous.sequence, previous.command.ownerId, previous.command.key, previous.revision));
      return result.changes === 1;
    },
  };
}
