import { advanceEvidence, EvidenceError, scopeKey, targetKey, validateBytes,
  type EvidenceReceipt, type TransferIdentity } from "./model";
import type { Access, LocalRow } from "./persistence";

export type UploadState = "UPLOADING" | "SENT_UNCERTAIN" | "CONFIRMED" | "FAILED" | "AUTH_PAUSED" | "CONFLICT" | "QUARANTINED" | "SUPERSEDED";
export type Attempt = { state: UploadState; revision: number; attempts: number; retryAt: number; receipt?: EvidenceReceipt };
export type UploadResult = { receipt: EvidenceReceipt; active: boolean };
export type History = {
  read: (row: LocalRow) => Promise<Attempt | undefined>;
  write: (row: LocalRow, previous: Attempt | undefined, next: Attempt) => Promise<void>;
};
export class TransportError extends Error {
  constructor(readonly kind: "UNCERTAIN" | "AUTH_PAUSED" | "CONFLICT" | "FAILED") { super(kind); }
}

export function createUploader(history: History, file: (ref: string) => Promise<Uint8Array>,
  hash: (bytes: Uint8Array) => Promise<string>, now = Date.now) {
  let flying = false;
  return async (row: LocalRow, authorize: () => Access,
    send: (request: TransferIdentity, bytes: Uint8Array) => Promise<UploadResult>) => {
    if (flying) return;
    flying = true;
    try {
      const guard = () => {
        const access = authorize();
        if (!access.live || scopeKey(access.live.scope) !== scopeKey(row.request.scope) ||
          targetKey(access.target) !== targetKey(row.request.target) || row.state !== "PENDING") throw new EvidenceError("SCOPE");
        return access.live;
      };
      const live = guard();
      const previous = await history.read(row);
      guard();
      if (previous && ["QUARANTINED", "CONFLICT", "SUPERSEDED"].includes(previous.state)) return;
      if (previous && previous.retryAt > now()) return;
      const replay = previous && ["CONFIRMED", "UPLOADING", "SENT_UNCERTAIN", "AUTH_PAUSED"].includes(previous.state);
      if (!replay && live.tripVersion !== row.request.expectedTripVersion) {
        await history.write(row, previous, { state: "CONFLICT", revision: (previous?.revision ?? 0) + 1,
          attempts: previous?.attempts ?? 0, retryAt: 0 });
        return;
      }
      let bytes: Uint8Array;
      try {
        bytes = await file(row.fileRef);
        validateBytes(row.request, bytes, now());
        if (await hash(bytes) !== row.request.contentHash) throw new EvidenceError("INVALID");
      } catch {
        guard();
        await history.write(row, previous, { state: "QUARANTINED", revision: (previous?.revision ?? 0) + 1,
          attempts: previous?.attempts ?? 0, retryAt: 0, receipt: previous?.receipt });
        return;
      }
      guard();
      const attempt: Attempt = { state: "UPLOADING", revision: (previous?.revision ?? 0) + 1,
        attempts: (previous?.attempts ?? 0) + 1, retryAt: 0, receipt: previous?.receipt };
      await history.write(row, previous, attempt);
      let result: UploadResult;
      try {
        guard();
        result = await send(row.request, bytes);
        guard();
        try {
          if (typeof result.active !== "boolean") throw new EvidenceError("RECEIPT_MISMATCH");
          advanceEvidence({ ...row, state: "UPLOADING" }, "CONFIRMED", result.receipt);
        } catch { throw new EvidenceError("RECEIPT_MISMATCH"); }
      } catch (error) {
        const state = error instanceof TransportError ? (error.kind === "UNCERTAIN" ? "SENT_UNCERTAIN" : error.kind) :
          error instanceof EvidenceError && error.code === "RECEIPT_MISMATCH" ? "QUARANTINED" : "SENT_UNCERTAIN";
        await history.write(row, attempt, { ...attempt, state, revision: attempt.revision + 1,
          retryAt: state === "SENT_UNCERTAIN" ? now() + Math.min(30_000, 1000 * 2 ** Math.min(attempt.attempts, 5)) : 0 });
        return;
      }
      await history.write(row, attempt, { ...attempt, state: result.active ? "CONFIRMED" : "SUPERSEDED",
        revision: attempt.revision + 1, receipt: result.receipt });
      guard();
      return result;
    } finally {
      flying = false;
    }
  };
}
