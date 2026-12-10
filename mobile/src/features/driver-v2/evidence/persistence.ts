import { captureEvidence, EvidenceError, fixtureMaxBytes, scopeKey, targetKey,
  type EvidenceScope, type HandoverTarget, type LocalEvidence, type TransferIdentity } from "./model";

export type Access = Readonly<{
  ownerId: string;
  assignmentId: string;
  tripId: string;
  target: HandoverTarget;
  live?: Readonly<{ scope: EvidenceScope; tripVersion: number; unloadedAt: number }>;
}>;
export type LocalRow = Omit<LocalEvidence, "state"> & {
  state: "STAGING" | "PENDING" | "QUARANTINED";
  reason?: "FILE_INTEGRITY" | "SCOPE_CHANGED" | "INTERRUPTED";
};
export type EvidenceFiles = {
  readDraft: (uri: string) => Promise<Uint8Array>;
  writePrivate: (id: string, bytes: Uint8Array) => Promise<void>;
  readPrivate: (id: string) => Promise<Uint8Array>;
  previewUri: (id: string) => string;
};
export type EvidenceMetadata = {
  list: (access: Access) => Promise<LocalRow[]>;
  insert: (row: LocalRow) => Promise<void>;
  change: (row: LocalRow, state: LocalRow["state"], reason?: LocalRow["reason"]) => Promise<void>;
};

export function opaqueFileRef(value: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)) throw new EvidenceError("INVALID");
  return value;
}

export function boundedSize(size: number) {
  if (!Number.isSafeInteger(size) || size < 1 || size > fixtureMaxBytes) throw new EvidenceError("INVALID");
  return size;
}

function currentFor(access: Access, request: TransferIdentity) {
  return access.live && scopeKey(access.live.scope) === scopeKey(request.scope) &&
    access.live.tripVersion === request.expectedTripVersion && access.live.unloadedAt <= request.capturedAt &&
    targetKey(access.target) === targetKey(request.target);
}

function accessKey(access: Access) {
  return JSON.stringify([access.ownerId, access.assignmentId, access.tripId, targetKey(access.target)]);
}

export function createEvidenceStore(files: EvidenceFiles, db: EvidenceMetadata,
  digest: (bytes: Uint8Array) => Promise<string>, id: () => string, now = Date.now) {
  let tail: Promise<unknown> = Promise.resolve();
  function serial<T>(work: () => Promise<T>) {
    const job = tail.then(work);
    tail = job.catch(() => undefined);
    return job;
  }

  return {
    save(authorize: () => Access, draft: { uri: string; capturedAt: number }, replaces?: string) {
      return serial(async () => {
        const access = authorize();
        const live = access.live;
        if (!live || live.unloadedAt > draft.capturedAt) throw new EvidenceError("SCOPE");
        const guard = () => {
          const fresh = authorize();
          if (!fresh.live || scopeKey(fresh.live.scope) !== scopeKey(live.scope) ||
            fresh.live.tripVersion !== live.tripVersion || accessKey(fresh) !== accessKey(access)) throw new EvidenceError("STALE");
        };
        const bytes = await files.readDraft(draft.uri);
        guard();
        boundedSize(bytes.length);
        const contentHash = await digest(bytes);
        guard();
        const rows = await db.list(access);
        guard();
        const currentRows = rows.filter(row => scopeKey(row.request.scope) === scopeKey(live.scope));
        if (currentRows.some(row => row.state !== "QUARANTINED" && row.request.contentHash === contentHash)) {
          throw new EvidenceError("CONFLICT");
        }
        if (replaces && !currentRows.some(row => row.request.evidenceId === replaces && row.state === "PENDING")) {
          throw new EvidenceError("SCOPE");
        }
        const key = opaqueFileRef(id());
        const request: TransferIdentity = {
          scope: live.scope, target: access.target, expectedTripVersion: live.tripVersion,
          idempotencyKey: key, evidenceId: key, type: "PHOTO", mimeType: bytes[0] === 137 ? "image/png" : "image/jpeg",
          sizeBytes: bytes.length, contentHash, capturedAt: draft.capturedAt, replacesId: replaces,
        };
        const row: LocalRow = { ...captureEvidence(request, key, now(), bytes), state: "STAGING" };
        await db.insert(row);
        guard();
        await files.writePrivate(key, bytes);
        guard();
        const persisted = await files.readPrivate(key);
        guard();
        const hash = await digest(persisted);
        guard();
        if (persisted.length !== request.sizeBytes || hash !== request.contentHash) {
          await db.change(row, "QUARANTINED", "FILE_INTEGRITY");
          throw new EvidenceError("INVALID");
        }
        await db.change(row, "PENDING");
        guard();
        return { ...row, state: "PENDING" as const };
      });
    },
    recover(authorize: () => Access) {
      return serial(async () => {
        const access = authorize();
        const guard = () => {
          const fresh = authorize();
          if (accessKey(fresh) !== accessKey(access)) throw new EvidenceError("SCOPE");
          return fresh;
        };
        const rows = await db.list(access);
        guard();
        const result: (LocalRow & { uri?: string })[] = [];
        for (const row of rows) {
          guard();
          if (row.state === "QUARANTINED") {
            result.push(row);
            continue;
          }
          let correct = false;
          try {
            const bytes = await files.readPrivate(row.fileRef);
            correct = bytes.length === row.request.sizeBytes && await digest(bytes) === row.request.contentHash;
          } catch {
            // Local bytes can disappear or become unreadable between app runs.
          }
          const fresh = guard();
          const reason = !correct ? row.state === "STAGING" ? "INTERRUPTED" : "FILE_INTEGRITY"
            : row.state === "STAGING" && !currentFor(fresh, row.request) ? "SCOPE_CHANGED" : undefined;
          const state = reason ? "QUARANTINED" : "PENDING";
          if (row.state !== state) await db.change(row, state, reason);
          guard();
          result.push({ ...row, state, reason, ...(state === "PENDING" ? { uri: files.previewUri(row.fileRef) } : {}) });
        }
        return result;
      });
    },
  };
}
