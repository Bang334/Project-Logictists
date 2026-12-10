export type EvidenceScope = Readonly<{
  ownerId: string;
  assignmentId: string;
  tripId: string;
  executionId: string;
}>;
export type HandoverTarget = Readonly<{
  stopId: string;
  taskId: string;
  packageId: string;
  allocationId: string;
}>;
export type EvidenceType = "PHOTO" | "SIGNATURE";
export type EvidenceState = "CAPTURED" | "PENDING" | "UPLOADING" | "CONFIRMED" | "FAILED" |
  "SENT_UNCERTAIN" | "QUARANTINED" | "SUPERSEDED";

export type TransferIdentity = Readonly<{
  scope: EvidenceScope;
  target: HandoverTarget;
  expectedTripVersion: number;
  idempotencyKey: string;
  evidenceId: string;
  type: EvidenceType;
  mimeType: string;
  sizeBytes: number;
  contentHash: string;
  capturedAt: number;
  replacesId?: string;
}>;
export type EvidenceReceipt = TransferIdentity & Readonly<{ authority: "DV7_FIXTURE"; confirmedAt: number }>;
export type LocalEvidence = Readonly<{
  request: TransferIdentity;
  fileRef: string;
  createdAt: number;
  state: EvidenceState;
  receipt?: EvidenceReceipt;
}>;
export const fixtureMaxBytes = 5 * 1024 * 1024;
const keyPattern = /^[A-Za-z0-9_-]{8,128}$/;
const hashPattern = /^[a-f0-9]{64}$/;
export class EvidenceError extends Error {
  constructor(readonly code: "SCOPE" | "INVALID" | "CONFLICT" | "RECEIPT_MISMATCH" | "STATE" | "STALE") {
    super(code);
  }
}
export function scopeKey(scope: EvidenceScope) {
  return JSON.stringify([scope.ownerId, scope.assignmentId, scope.tripId, scope.executionId]);
}
export function targetKey(target: HandoverTarget) {
  return JSON.stringify([target.stopId, target.taskId, target.packageId, target.allocationId]);
}
export function fingerprint(req: TransferIdentity) {
  return JSON.stringify([scopeKey(req.scope), targetKey(req.target), req.expectedTripVersion, req.idempotencyKey,
    req.evidenceId, req.type, req.mimeType, req.sizeBytes, req.contentHash, req.capturedAt, req.replacesId ?? null]);
}
export function validateBytes(req: TransferIdentity, bytes: Uint8Array, now: number) {
  const png = [137, 80, 78, 71, 13, 10, 26, 10];
  const isPng = bytes.length > png.length && png.every((value, index) => bytes[index] === value);
  const isJpeg = bytes.length > 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 &&
    bytes.at(-2) === 255 && bytes.at(-1) === 217;
  if (!keyPattern.test(req.idempotencyKey) || !keyPattern.test(req.evidenceId) ||
    (req.type !== "PHOTO" && req.type !== "SIGNATURE") ||
    (req.mimeType === "image/jpeg" ? !isJpeg : req.mimeType === "image/png" ? !isPng : true) ||
    !Number.isSafeInteger(req.sizeBytes) || req.sizeBytes !== bytes.length || req.sizeBytes > fixtureMaxBytes ||
    !hashPattern.test(req.contentHash) || !Number.isSafeInteger(req.capturedAt) || req.capturedAt <= 0 ||
    req.capturedAt > now || !Number.isSafeInteger(req.expectedTripVersion) || req.expectedTripVersion < 1) {
    throw new EvidenceError("INVALID");
  }
}
export function captureEvidence(request: TransferIdentity, fileRef: string, createdAt: number, bytes: Uint8Array): LocalEvidence {
  validateBytes(request, bytes, createdAt);
  if (!keyPattern.test(fileRef) || !Number.isSafeInteger(createdAt)) throw new EvidenceError("INVALID");
  return { request: { ...request, scope: { ...request.scope }, target: { ...request.target } }, fileRef, createdAt, state: "CAPTURED" };
}

const transition: Readonly<Record<EvidenceState, readonly EvidenceState[]>> = {
  CAPTURED: ["PENDING", "QUARANTINED"],
  PENDING: ["UPLOADING", "QUARANTINED"],
  UPLOADING: ["CONFIRMED", "FAILED", "SENT_UNCERTAIN", "QUARANTINED"],
  FAILED: ["PENDING", "QUARANTINED"],
  SENT_UNCERTAIN: ["UPLOADING", "QUARANTINED"],
  CONFIRMED: ["SUPERSEDED", "QUARANTINED"],
  QUARANTINED: [],
  SUPERSEDED: [],
};
export function advanceEvidence(local: LocalEvidence, next: EvidenceState, receipt?: EvidenceReceipt): LocalEvidence {
  if (!transition[local.state].includes(next)) throw new EvidenceError("STATE");
  if (next === "CONFIRMED" && (!receipt || receipt.authority !== "DV7_FIXTURE" ||
    fingerprint(local.request) !== fingerprint(receipt) || !Number.isSafeInteger(receipt.confirmedAt) ||
    receipt.confirmedAt < local.request.capturedAt)) throw new EvidenceError("RECEIPT_MISMATCH");
  return { ...local, state: next, receipt: next === "CONFIRMED" ? receipt : local.receipt };
}
