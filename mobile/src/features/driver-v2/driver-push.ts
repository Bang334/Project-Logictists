import type { HubSession } from "../hub-live/transport";

export type DriverScope = { auth: HubSession; driverId: string };
type Token = { projectId: string; applicationId: string; token: string };
// TV2 must bind atomically to the authenticated session and revoke only its own binding.
export interface DriverTokenBinding {
  replace(scope: DriverScope, next: Token, previous?: Token): Promise<void>;
  revoke(scope: DriverScope, token: Token): Promise<void>;
}
export interface PushOptions {
  scope: DriverScope;
  isCurrent(): boolean;
  detail(tripId: string): Promise<{
    trip: { id: string; status: string };
    assignment: { driverId: string; id: string; status: string; actualEndTime: string | null };
  }>;
  open(tripId: string): void;
  binding?: DriverTokenBinding;
}
export function taskEvent(raw: unknown) {
  if (!raw || typeof raw !== "object") return;
  const { eventId, type, tripId, assignmentId } = raw as Record<string, unknown>;
  if (type !== "TRIP_PUBLISHED" && type !== "TRIP_PLAN_UPDATED") return;
  if (!identifier(eventId) || !identifier(tripId) || !identifier(assignmentId)) return;
  return { eventId, tripId, assignmentId };
}
function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}
export function driverPush(options: PushOptions, history: { read(): string[]; save(ids: string[]): void }) {
  const { scope, binding } = options;
  const pending = new Set<string>();
  let closed = false;
  let last: Token | undefined;
  let writes = Promise.resolve();
  const valid = () => !closed && options.isCurrent() && scope.auth.user.role === "DRIVER" &&
    !!scope.driverId && Date.parse(scope.auth.expiresAt) > Date.now();
  return {
    valid,
    async tap(raw: unknown) {
      const event = taskEvent(raw);
      if (!event || !valid() || pending.has(event.eventId) || history.read().includes(event.eventId)) return;
      const { eventId, tripId, assignmentId } = event;
      pending.add(eventId);
      try {
        const { trip, assignment } = await options.detail(tripId);
        if (!valid() || trip.id !== tripId || !["DISPATCHED", "IN_PROGRESS"].includes(trip.status) ||
            assignment.id !== assignmentId || assignment.driverId !== scope.driverId || assignment.actualEndTime ||
            !["ASSIGNED", "ACCEPTED"].includes(assignment.status)) return;
        const recent = history.read();
        if (recent.includes(eventId)) return;
        options.open(tripId);
        history.save([...recent.slice(-127), eventId]);
      } finally { pending.delete(eventId); }
    },
    sync(token: Token) {
      if (!binding || !valid()) return Promise.resolve();
      writes = writes.catch(() => undefined).then(async () => {
        if (!valid() || token.token === last?.token) return;
        await binding.replace(scope, token, last);
        last = token;
      });
      return writes;
    },
    async stop() {
      closed = true;
      await writes.catch(() => undefined);
      if (last && binding) await binding.revoke(scope, last);
    },
  };
}
