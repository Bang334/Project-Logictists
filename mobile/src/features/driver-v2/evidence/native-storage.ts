import { Directory, File, Paths } from "expo-file-system";
import { CryptoDigestAlgorithm, digest, randomUUID } from "expo-crypto";
import { openDatabaseAsync } from "expo-sqlite";
import { EvidenceError, scopeKey, type EvidenceScope, type TransferIdentity } from "./model";
import type { IncidentRequest } from "../incidents/fixture-authority";
import { boundedSize, createEvidenceStore, opaqueFileRef, type EvidenceMetadata, type LocalRow } from "./persistence";
import { createUploader, type Attempt, type History } from "./upload";

function draftFile(uri: string) {
  const root = Paths.cache.uri.replace(/\/$/, "") + "/";
  const relative = uri.startsWith(root) ? uri.slice(root.length) : "";
  if (!/^Camera\/[A-Za-z0-9_-]+\.(?:jpe?g|png)$/i.test(relative)) throw new EvidenceError("INVALID");
  return new File(Paths.cache, ...relative.split("/"));
}
export function deleteCameraDraft(uri: string) {
  try {
    const file = draftFile(uri);
    if (file.exists) file.delete();
  } catch {
    // Camera cache cleanup is best effort and never touches persisted evidence.
  }
}

const folder = () => new Directory(Paths.document, "driver-v2-dv7-evidence");
const privateFile = (id: string) => new File(folder(), opaqueFileRef(id) + ".photo");

async function boundedRead(file: File) {
  const size = boundedSize(file.size);
  const handle = file.open();
  try {
    const bytes = handle.readBytes(size + 1);
    if (bytes.length !== size) throw new EvidenceError("INVALID");
    return bytes;
  } finally {
    handle.close();
  }
}
async function sha256(bytes: Uint8Array) {
  const hash = await digest(CryptoDigestAlgorithm.SHA256, Uint8Array.from(bytes));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function openStore() {
  const sql = await openDatabaseAsync("driver-v2-dv7-evidence.db");
  await sql.execAsync("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 4000");
  await sql.withExclusiveTransactionAsync(async tx => {
    const schema = await tx.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
    if (schema?.user_version === 3) return;
    if (schema?.user_version !== 0 && schema?.user_version !== 1 && schema?.user_version !== 2) throw new EvidenceError("STATE");
    if (schema.user_version === 0) await tx.execAsync(`
      CREATE TABLE evidence (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, assignment TEXT NOT NULL, trip TEXT NOT NULL,
        task TEXT NOT NULL, key TEXT NOT NULL, file_ref TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
        request TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('STAGING', 'PENDING', 'QUARANTINED')),
        reason TEXT, receipt TEXT DEFAULT NULL, UNIQUE(owner, key)
      );
      CREATE INDEX evidence_target ON evidence(owner, assignment, trip, task);
    `);
    if (schema.user_version < 2) await tx.execAsync(`
      CREATE TABLE evidence_upload (
        evidence_id TEXT PRIMARY KEY, owner TEXT NOT NULL, state TEXT NOT NULL,
        revision INTEGER NOT NULL, attempts INTEGER NOT NULL, retry_at INTEGER NOT NULL, receipt TEXT
      );
    `);
    await tx.execAsync(`
      CREATE TABLE incident_pending (scope TEXT PRIMARY KEY, key TEXT NOT NULL, request TEXT NOT NULL);
      PRAGMA user_version = 3;
    `);
  });
  const metadata: EvidenceMetadata = {
    async list(access) {
      const rows = await sql.getAllAsync<{
        request: string; file_ref: string; created_at: number; state: LocalRow["state"]; reason: LocalRow["reason"] | null;
      }>("SELECT request, file_ref, created_at, state, reason FROM evidence WHERE owner = ? AND assignment = ? AND trip = ? AND task = ? ORDER BY created_at",
        access.ownerId, access.assignmentId, access.tripId, access.target.taskId);
      return rows.map(row => ({
        request: JSON.parse(row.request) as TransferIdentity, fileRef: opaqueFileRef(row.file_ref),
        createdAt: row.created_at, state: row.state, reason: row.reason ?? undefined,
      })).filter(row => {
        const { scope, target } = row.request;
        return scope.ownerId === access.ownerId && scope.assignmentId === access.assignmentId && scope.tripId === access.tripId &&
          target.stopId === access.target.stopId && target.taskId === access.target.taskId &&
          target.packageId === access.target.packageId && target.allocationId === access.target.allocationId;
      });
    },
    async insert(row) {
      const { request, fileRef, createdAt } = row;
      await sql.runAsync("INSERT INTO evidence(id, owner, assignment, trip, task, key, file_ref, created_at, request, state) VALUES(?,?,?,?,?,?,?,?,?,'STAGING')",
        request.evidenceId, request.scope.ownerId, request.scope.assignmentId, request.scope.tripId, request.target.taskId,
        request.idempotencyKey, fileRef, createdAt, JSON.stringify(request));
    },
    async change(row, state, reason) {
      const result = await sql.runAsync("UPDATE evidence SET state = ?, reason = ? WHERE id = ? AND owner = ? AND state = ?",
        state, reason ?? null, row.request.evidenceId, row.request.scope.ownerId, row.state);
      if (result.changes !== 1) throw new EvidenceError("STATE");
    },
  };
  const history: History = {
    async read(row) {
      const value = await sql.getFirstAsync<Attempt & { wireReceipt: string | null }>(
        "SELECT state, revision, attempts, retry_at AS retryAt, receipt AS wireReceipt FROM evidence_upload WHERE evidence_id=? AND owner=?",
        row.request.evidenceId, row.request.scope.ownerId);
      if (!value) return undefined;
      const { wireReceipt, ...attempt } = value;
      return { ...attempt, receipt: wireReceipt ? JSON.parse(wireReceipt) : undefined };
    },
    async write(row, previous, next) {
      await sql.withExclusiveTransactionAsync(async tx => {
        const id = row.request.evidenceId, owner = row.request.scope.ownerId;
        const current = await tx.getFirstAsync<{ state: string }>("SELECT state FROM evidence WHERE id=? AND owner=?", id, owner);
        if (current?.state !== "PENDING") throw new EvidenceError("STATE");
        const receipt = next.receipt ? JSON.stringify(next.receipt) : null;
        const result = previous
          ? await tx.runAsync("UPDATE evidence_upload SET state=?, revision=?, attempts=?, retry_at=?, receipt=? WHERE evidence_id=? AND owner=? AND revision=?",
            next.state, next.revision, next.attempts, next.retryAt, receipt, id, owner, previous.revision)
          : await tx.runAsync("INSERT INTO evidence_upload(evidence_id,owner,state,revision,attempts,retry_at,receipt) VALUES(?,?,?,?,?,?,?)",
            id, owner, next.state, next.revision, next.attempts, next.retryAt, receipt);
        if (result.changes !== 1) throw new EvidenceError("STATE");
        if (next.state === "CONFIRMED" && row.request.replacesId) {
          await tx.runAsync("UPDATE evidence_upload SET state='SUPERSEDED', revision=revision+1 WHERE evidence_id=? AND owner=? AND state='CONFIRMED'",
            row.request.replacesId, owner);
        }
      });
    },
  };
  const persistence = createEvidenceStore({
    readDraft: uri => boundedRead(draftFile(uri)),
    async writePrivate(ref, bytes) {
      folder().create({ idempotent: true, intermediates: true });
      const file = privateFile(ref);
      file.create();
      file.write(bytes);
    },
    readPrivate: ref => boundedRead(privateFile(ref)),
    previewUri: ref => privateFile(ref).uri,
  }, metadata, sha256, randomUUID);
  return { ...persistence, upload: createUploader(history, ref => boundedRead(privateFile(ref)), sha256), attempt: history.read,
    async pendingIncident(scope: EvidenceScope): Promise<IncidentRequest | undefined> {
      const row = await sql.getFirstAsync<{ request: string }>("SELECT request FROM incident_pending WHERE scope=?", scopeKey(scope));
      return row ? JSON.parse(row.request) : undefined;
    },
    async saveIncident(request: IncidentRequest) {
      await sql.runAsync("INSERT INTO incident_pending(scope,key,request) VALUES(?,?,?)",
        scopeKey(request.scope), request.idempotencyKey, JSON.stringify(request));
    },
    async finishIncident(request: IncidentRequest) {
      await sql.runAsync("DELETE FROM incident_pending WHERE scope=? AND key=?", scopeKey(request.scope), request.idempotencyKey);
    },
  };
}
let store: ReturnType<typeof openStore> | undefined;
export function localEvidenceStore() {
  store ??= openStore().catch(error => { store = undefined; throw error; });
  return store;
}
