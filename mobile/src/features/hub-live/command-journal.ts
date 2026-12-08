import type { QueueDatabase } from "../driver-v2/offline-queue/sqlite-store";
import type { Wire } from "./transport";

export type CommandScope = Readonly<{ authority: string; ownerId: string; driverId: string; tripId: string; assignmentId: string }>;
export type LiveCommandState = "NEVER_SENT" | "SENT_UNCERTAIN" | "CONFIRMED" | "CONFLICT" | "REJECTED";
export type LiveCommandRow = Readonly<{
  key: string; wire: string; fingerprint: string; state: LiveCommandState; revision: number; attempts: number;
  createdAt: number; updatedAt: number; receipt: string | null;
}>;

export type CommandJournalKind = "ASSIGNMENT" | "START" | "FINISH";
type VersionedWire = Wire & { expectedTripVersion: number; expectedAssignmentVersion: number };
const tables = { ASSIGNMENT: "hub_live_command", START: "hub_live_start", FINISH: "hub_live_finish" } as const;
const schema = (table: string, index: string) => `
CREATE TABLE IF NOT EXISTS ${table} (
 authority TEXT NOT NULL, owner TEXT NOT NULL, driver TEXT NOT NULL, trip TEXT NOT NULL, assignment TEXT NOT NULL,
 command_key TEXT NOT NULL, method TEXT NOT NULL CHECK(method = 'POST'), path TEXT NOT NULL, body TEXT NOT NULL,
 assignment_version INTEGER NOT NULL, trip_version INTEGER NOT NULL, wire TEXT NOT NULL, fingerprint TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('NEVER_SENT','SENT_UNCERTAIN','CONFIRMED','CONFLICT','REJECTED')),
 revision INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, receipt TEXT,
 PRIMARY KEY (authority, owner, command_key),
 CHECK ((state = 'CONFIRMED') = (receipt IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS ${index}
 ON ${table}(authority, owner, driver, trip, assignment)
 WHERE state IN ('NEVER_SENT','SENT_UNCERTAIN');
`;
const match = "authority=? AND owner=? AND driver=? AND trip=? AND assignment=?";
const fields = "command_key AS key, wire, fingerprint, state, revision, attempts, created_at AS createdAt, updated_at AS updatedAt, receipt";
const parameters = (scope: CommandScope) => [scope.authority, scope.ownerId, scope.driverId, scope.tripId, scope.assignmentId] as const;

export async function openLiveCommandStore(db: QueueDatabase, kind: CommandJournalKind = "ASSIGNMENT") {
  const table = tables[kind];
  await db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
  await db.transaction(tx => tx.exec(schema(table, kind === "ASSIGNMENT" ? "hub_live_assignment_pending" : table + "_pending")));
  return {
    async pending(scope: CommandScope) {
      const [row] = await db.all<LiveCommandRow>(
        "SELECT " + fields + " FROM " + table + " WHERE " + match + " AND state IN ('NEVER_SENT','SENT_UNCERTAIN')", ...parameters(scope));
      return row;
    },
    async persist(scope: CommandScope, command: VersionedWire, fingerprint: string, now: number) {
      const wire = JSON.stringify(command);
      return db.transaction(async tx => {
        await tx.run(`INSERT INTO ${table}
          (authority,owner,driver,trip,assignment,command_key,method,path,body,assignment_version,trip_version,wire,fingerprint,state,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'NEVER_SENT',?,?) ON CONFLICT DO NOTHING`,
        ...parameters(scope), command.key, command.method, command.path, command.body,
        command.expectedAssignmentVersion, command.expectedTripVersion, wire, fingerprint, now, now);
        const [row] = await tx.all<LiveCommandRow>(
          "SELECT " + fields + " FROM " + table + " WHERE " + match + " AND command_key=?", ...parameters(scope), command.key);
        if (!row || row.fingerprint !== fingerprint || row.wire !== wire) throw new Error("LIVE_COMMAND_PENDING_OR_KEY_CONFLICT");
        return row;
      });
    },
    async begin(scope: CommandScope, row: LiveCommandRow, now: number) {
      if (row.state !== "SENT_UNCERTAIN" && row.state !== "NEVER_SENT") throw new Error("LIVE_COMMAND_TERMINAL");
      const result = await db.transaction(tx => tx.run(
        "UPDATE " + table + " SET state='SENT_UNCERTAIN', revision=revision+1, attempts=attempts+1, updated_at=? WHERE " +
        match + " AND command_key=? AND revision=? AND state IN ('NEVER_SENT','SENT_UNCERTAIN')",
        now, ...parameters(scope), row.key, row.revision));
      if (result.changes !== 1) throw new Error("LIVE_COMMAND_CHANGED");
      return { ...row, state: "SENT_UNCERTAIN" as const, attempts: row.attempts + 1, revision: row.revision + 1, updatedAt: now };
    },
    async settle(scope: CommandScope, row: LiveCommandRow, state: "CONFIRMED" | "CONFLICT" | "REJECTED",
      receipt: string | null, now: number) {
      const result = await db.transaction(tx => tx.run(
        "UPDATE " + table + " SET state=?,receipt=?,revision=revision+1,updated_at=? WHERE " + match +
        " AND command_key=? AND revision=? AND state IN ('NEVER_SENT','SENT_UNCERTAIN')",
        state, receipt, now, ...parameters(scope), row.key, row.revision));
      if (result.changes !== 1) throw new Error("LIVE_COMMAND_CHANGED");
    },
  };
}

export type LiveCommandStore = Awaited<ReturnType<typeof openLiveCommandStore>>;
