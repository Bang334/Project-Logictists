import { z } from "zod";

const identity = z.string().regex(/^[A-Za-z0-9:_./-]{1,160}$/);
const version = z.number().int().positive().safe();
const envelope = z.object({
  schema: z.literal(1),
  ownerId: identity,
  key: identity,
  assignmentId: identity,
  tripId: identity,
  assignmentVersion: version,
  tripVersion: version,
  createdAt: z.number().int().nonnegative().safe(),
});
const atStop = envelope.extend({ stopId: identity, planRevision: version.optional() });
const atTask = atStop.extend({
  taskId: identity,
  packageId: identity,
  allocationId: identity,
  planRevision: version,
});
const wireSchema = z.discriminatedUnion("type", [
  atStop.extend({ type: z.literal("ARRIVE") }).strict(),
  atTask.extend({ type: z.literal("PICKUP") }).strict(),
  atTask.extend({ type: z.literal("LOAD") }).strict(),
  atTask.extend({ type: z.literal("UNLOAD") }).strict(),
  atTask.extend({ type: z.literal("HANDOVER_REPORT") }).strict(),
]);
export type WireCommand = Readonly<z.infer<typeof wireSchema>>;
export type Identity = Pick<WireCommand, "ownerId" | "assignmentId" | "tripId" | "key">;
export type SealedCommand = Readonly<Identity & { wire: string; fingerprint: string }>;
export type Fingerprint = (wire: string) => Promise<string>;
export type QueueSession = Readonly<{ ownerId: string; generation: number }>;
export type Receipt = Readonly<Identity & { fingerprint: string; assignmentVersion: number; tripVersion: number }>;
export type Transmission = "NEVER_SENT" | "SENT_UNCERTAIN";
export type Status = "PENDING" | "RETRY_WAIT" | "CONFIRMED" | "AUTH_PAUSED" | "CONFLICT" | "QUARANTINED" | "REJECTED";
export type Issue = "NETWORK" | "TIMEOUT" | "TRANSIENT" | "UNKNOWN" | "AUTH_EXPIRED" | "NO_PERMISSION" |
  "WRONG_SCOPE" | "INVALID" | "VERSION_CONFLICT" | "PLAN_CONFLICT" | "BAD_RECEIPT";
export interface Entry {
  readonly sequence: number;
  readonly revision: number;
  readonly command: SealedCommand;
  readonly transmission: Transmission;
  readonly status: Status;
  readonly attempts: number;
  readonly retryAt?: number;
  readonly issue?: Issue;
  readonly receipt?: Receipt;
  readonly confirmedAt?: number;
}
export interface QueueStore {
  append(command: SealedCommand): Promise<Entry>;
  list(ownerId: string): Promise<readonly Entry[]>;
  save(previous: Entry, next: Entry): Promise<boolean>;
}
export type Block = Readonly<{
  kind: "TEMPORARY" | "AUTH" | "DENIED" | "CONFLICT" | "REJECTED";
  issue: Issue;
}>;
export interface Transport {
  /** ENQUEUE checks the confirmed snapshot locally. REPLAY checks current authority, before sending. */
  authorize(session: QueueSession, command: WireCommand, phase: "ENQUEUE" | "REPLAY"): Promise<Block | undefined>;
  send(session: QueueSession, command: SealedCommand): Promise<Block | { kind: "ACK"; receipt: Receipt }>;
}
export async function seal(command: WireCommand, digest: Fingerprint): Promise<SealedCommand> {
  const parsed = wireSchema.parse(command);
  const wire = JSON.stringify(parsed);
  const { ownerId, assignmentId, tripId, key } = parsed;
  return { ownerId, assignmentId, tripId, key, wire, fingerprint: await digest(wire) };
}
export async function open(sealed: SealedCommand, digest: Fingerprint): Promise<WireCommand> {
  const parsed = wireSchema.parse(JSON.parse(sealed.wire));
  if (JSON.stringify(parsed) !== sealed.wire || parsed.ownerId !== sealed.ownerId ||
    parsed.assignmentId !== sealed.assignmentId || parsed.tripId !== sealed.tripId ||
    parsed.key !== sealed.key || await digest(sealed.wire) !== sealed.fingerprint) {
    throw new Error("INVALID_ENVELOPE");
  }
  return parsed;
}
export function sameSeal(left: SealedCommand, right: SealedCommand) {
  return left.ownerId === right.ownerId && left.assignmentId === right.assignmentId && left.tripId === right.tripId &&
    left.key === right.key && left.wire === right.wire && left.fingerprint === right.fingerprint;
}
export function matchesReceipt(entry: SealedCommand, command: WireCommand, receipt: Receipt) {
  return entry.ownerId === receipt.ownerId && entry.assignmentId === receipt.assignmentId &&
    entry.tripId === receipt.tripId && entry.key === receipt.key && entry.fingerprint === receipt.fingerprint &&
    Number.isSafeInteger(receipt.assignmentVersion) && receipt.assignmentVersion > command.assignmentVersion &&
    Number.isSafeInteger(receipt.tripVersion) && receipt.tripVersion > command.tripVersion;
}
