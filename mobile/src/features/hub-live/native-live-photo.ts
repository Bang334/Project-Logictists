import { evidenceKey, type Purpose } from "./evidence-rights";
import { CryptoDigestAlgorithm, digest, randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { openDatabaseAsync } from "expo-sqlite";
import { boundedSize } from "../driver-v2/evidence/persistence";
import { cameraDraftFile } from "../driver-v2/evidence/native-camera-draft";
import { ensure } from "./checks";
import type { LiveExecution, LiveTarget, LiveVersions } from "./driver-adapter";

export type PhotoScope = { purpose?: Purpose; authority: string; ownerId: string; execution: LiveExecution; target: LiveTarget };
export type DamageWire = {key:string; body:LiveVersions & {observedAt:string;note:string;expectedIncidentVersion:number;proofId?:string}};
export type PendingPhoto = LiveVersions & { purpose?: Purpose; key: string; capturedAt: string; sha256: string; size: number; mime: string; replacesId?: string };
export const scopeKey = ({ authority, ownerId, execution, target, purpose }: PhotoScope) =>
  evidenceKey([authority, ownerId, execution.tripId, execution.assignmentId, execution.id, target.stopId, target.taskId, target.packageId, target.allocationId], purpose);
const folder = () => new Directory(Paths.document, "hub-live-photos");
const privateFile = (key: string) => {
  ensure(/^[a-f0-9-]{36}$/.test(key), "INVALID_PHOTO_KEY");
  return new File(folder(), key + ".jpg");
};

export async function fingerprint(file: File) {
  const size = boundedSize(file.size);
  const handle = file.open();
  let bytes: Uint8Array;
  try { bytes = handle.readBytes(size + 1); }
  finally { handle.close(); }
  ensure(bytes.length === size && bytes[0] === 255 && bytes[1] === 216 && bytes.at(-2) === 255 && bytes.at(-1) === 217, "INVALID_PHOTO_BYTES");
  const hash = await digest(CryptoDigestAlgorithm.SHA256, Uint8Array.from(bytes));
  return { bytes, size, sha256: Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("") };
}

async function openStore() {
  const db = await openDatabaseAsync("smart-tms-hub-live-photos-v1.db");
  await db.execAsync(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS live_photo (
      key TEXT PRIMARY KEY, scope TEXT NOT NULL, metadata TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('PENDING','REVIEW','CONFIRMED')),
      receipt TEXT
    );
    CREATE TABLE IF NOT EXISTS damage_request(scope TEXT PRIMARY KEY, command TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS live_photo_pending ON live_photo(scope) WHERE state='PENDING';`);
  return {
    async damage(scope:PhotoScope):Promise<DamageWire | undefined> {
      const row=await db.getFirstAsync<{command:string}>("SELECT command FROM damage_request WHERE scope=?",scopeKey(scope));
      return row ? JSON.parse(row.command) : undefined;
    },
    async reserve(scope:PhotoScope, wire:DamageWire) {
      ensure(scope.purpose==="INCIDENT","PHOTO_SCOPE_CHANGED");
      const key=scopeKey(scope), json=JSON.stringify(wire);
      await db.runAsync("INSERT OR IGNORE INTO damage_request(scope,command) VALUES (?,?)",key,json);
      const row=await db.getFirstAsync<{command:string}>("SELECT command FROM damage_request WHERE scope=?",key);
      ensure(row?.command===json,"INCIDENT_RECONCILIATION_REQUIRED");
    },
    async resolve(scope:PhotoScope, wire:DamageWire) {
      await db.runAsync("DELETE FROM damage_request WHERE scope=? AND command=?",scopeKey(scope),JSON.stringify(wire));
    },
    async lastIncidentPhoto(scope:PhotoScope) {
      if (scope.purpose !== "INCIDENT") return;
      const row=await db.getFirstAsync<{id:string}>("SELECT json_extract(receipt,'$.id') AS id FROM live_photo WHERE scope=? AND state='CONFIRMED' ORDER BY rowid DESC LIMIT 1",scopeKey(scope));
      return row?.id;
    },
    async review(scope: PhotoScope) {
      const row = await db.getFirstAsync<{state:string}>("SELECT state FROM live_photo WHERE scope=? ORDER BY rowid DESC LIMIT 1",scopeKey(scope));
      return row?.state === "REVIEW";
    },
    async pending(scope: PhotoScope): Promise<PendingPhoto | null> {
      const row = await db.getFirstAsync<{ metadata: string }>("SELECT metadata FROM live_photo WHERE scope=? AND state='PENDING'", scopeKey(scope));
      return row ? JSON.parse(row.metadata) : null;
    },
    async hasPendingFromPriorExecution(scope: PhotoScope) {
      const { authority, ownerId, execution, target } = scope;
      const row = await db.getFirstAsync<{ found: number }>(`SELECT 1 AS found FROM live_photo
        WHERE state='PENDING' AND json_extract(scope,'$[0]')=? AND json_extract(scope,'$[1]')=?
          AND json_extract(scope,'$[2]')=? AND json_extract(scope,'$[3]')=? AND json_extract(scope,'$[4]')<>?
          AND json_extract(scope,'$[5]')=? AND json_extract(scope,'$[6]')=? AND json_extract(scope,'$[7]')=?
          AND json_extract(scope,'$[8]')=? AND COALESCE(json_extract(scope,'$[9]'),'HANDOVER')=? LIMIT 1`, authority, ownerId, execution.tripId, execution.assignmentId, execution.id,
        target.stopId, target.taskId, target.packageId, target.allocationId, scope.purpose ?? "HANDOVER");
      return Boolean(row);
    },
    async stage(scope: PhotoScope, versions: LiveVersions, draft: { uri: string; capturedAt: string }, guard: () => boolean, replacesId?: string) {
      ensure(guard(), "PHOTO_SCOPE_CHANGED");
      ensure(scope.purpose !== "INCIDENT" || !replacesId, "PHOTO_SCOPE_CHANGED");
      const source = cameraDraftFile(draft.uri);
      const { bytes, ...claim } = await fingerprint(source);
      ensure(guard(), "PHOTO_SCOPE_CHANGED");
      const key = randomUUID();
      const file = privateFile(key);
      const row = { ...versions, ...claim, purpose: scope.purpose, key, capturedAt: draft.capturedAt, mime: "image/jpeg", replacesId };
      folder().create({ idempotent: true, intermediates: true });
      try {
        file.create();
        file.write(bytes);
        const check = await fingerprint(privateFile(key));
        ensure(check.size === claim.size && check.sha256 === claim.sha256 && guard(), "PHOTO_SCOPE_CHANGED");
        await db.runAsync("INSERT INTO live_photo(key,scope,metadata,state) VALUES(?,?,?,'PENDING')", key, scopeKey(scope), JSON.stringify(row));
        return row;
      } catch (error) {
        if (file.exists) file.delete();
        throw error;
      }
    },
    async form(scope: PhotoScope, row: PendingPhoto) {
      const saved = await this.pending(scope);
      ensure((row.purpose ?? "HANDOVER") === (scope.purpose ?? "HANDOVER") && saved && JSON.stringify(saved) === JSON.stringify(row), "PHOTO_SCOPE_CHANGED");
      const file = privateFile(row.key);
      const checked = await fingerprint(file);
      ensure(checked.size === row.size && checked.sha256 === row.sha256, "INVALID_PHOTO_BYTES");
      const form = new FormData();
      const { key: _key, ...fields } = row;
      for (const [name, value] of Object.entries({ ...scope.target, ...fields })) if (value !== undefined) form.append(name, String(value));
      form.append("file", file, "proof.jpg");
      return form;
    },
    async settle(scope: PhotoScope, key: string, receipt: string | null) {
      await db.runAsync("UPDATE live_photo SET state=?,receipt=? WHERE key=? AND scope=? AND state='PENDING'",
        receipt ? "CONFIRMED" : "REVIEW", receipt, key, scopeKey(scope));
    },
  };
}

let opening: ReturnType<typeof openStore> | undefined;
export function livePhotoStore() {
  opening ??= openStore().catch(error => { opening = undefined; throw error; });
  return opening;
}
