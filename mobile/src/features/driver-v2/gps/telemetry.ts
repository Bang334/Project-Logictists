import { evaluateFreshness, sameExecution, sameScope, validCoordinates,
  type Coordinates, type Scope, type Versions } from "./lifecycle";

export interface Sample extends Coordinates, Versions {
  readonly id: string;
  readonly scope: Scope;
  readonly capturedAt: number;
}
export interface Row {
  readonly sample: Sample;
  readonly sequence: number;
  readonly receivedAt?: number;
}
export interface TelemetryStore {
  append(sample: Sample): Promise<boolean>;
  list(scope: Scope, pendingOnly?: boolean): Promise<readonly Row[]>;
  acknowledge(scope: Scope, acknowledgements: readonly Ack[]): Promise<void>;
}
export interface Ack { readonly id: string; readonly receivedAt: number }
export interface TelemetryTransport { send(scope: Scope, samples: readonly Sample[]): Promise<readonly Ack[]> }

export function validSample(sample: Sample, now: number) {
  const timing = evaluateFreshness(sample.measuredAt, now);
  return (timing === "FRESH" || timing === "STALE") && validCoordinates(sample) &&
    typeof sample.id === "string" && /^[a-z0-9-]{1,80}$/i.test(sample.id) &&
    [sample.scope.ownerId, sample.scope.assignmentId, sample.scope.tripId, sample.scope.executionId]
      .every(value => typeof value === "string" && value.length > 0 && value.length <= 160) &&
    Number.isSafeInteger(sample.scope.generation) && sample.scope.generation >= 0 &&
    Number.isSafeInteger(sample.capturedAt) && sample.capturedAt >= 0 &&
    [sample.assignmentVersion, sample.tripVersion, sample.routeVersion ?? 1].every(v => Number.isSafeInteger(v) && v > 0);
}

// Fixture authority. Auth scope comes from the execution fixture, never from a batch body.
export function createTelemetryLedger(now: () => number) {
  const entries = new Map<string, Row>();
  const latest = new Map<string, Row>();
  const key = (scope: Scope) => JSON.stringify([scope.ownerId, scope.assignmentId, scope.tripId, scope.executionId]);
  return {
    ingest(scope: Scope, samples: readonly Sample[]): readonly Ack[] {
      const accepted: Ack[] = [];
      const epoch = now();
      for (const sample of samples.slice(0, 20)) {
        if (!sameExecution(scope, sample.scope) || !validSample(sample, epoch)) continue;
        const identity = key(scope);
        const id = identity + "/" + sample.id;
        const previous = entries.get(id);
        if (previous) {
          if (JSON.stringify(previous.sample) === JSON.stringify(sample) && previous.receivedAt !== undefined) {
            accepted.push({ id: sample.id, receivedAt: previous.receivedAt });
          }
          continue;
        }
        const row = { sample, sequence: entries.size + 1, receivedAt: epoch };
        entries.set(id, row);
        const recent = latest.get(identity);
        if (!recent || recent.sample.measuredAt < sample.measuredAt) latest.set(identity, row);
        accepted.push({ id: sample.id, receivedAt: epoch });
      }
      return accepted;
    },
    latest: (scope: Scope) => latest.get(key(scope)),
    rows: () => [...entries.values()],
  };
}

export function telemetrySummary(rows: readonly Row[], now: number, routeVersion?: number) {
  const newest = rows.reduce<Row | undefined>((best, row) =>
    (routeVersion === undefined || row.sample.routeVersion === routeVersion) &&
    (!best || best.sample.measuredAt < row.sample.measuredAt) ? row : best, undefined);
  const received = rows.flatMap(row => row.receivedAt ?? []);
  return {
    pending: rows.length - received.length, synced: received.length,
    latestMeasuredAt: newest?.sample.measuredAt,
    latestReceivedAt: received.length ? received.reduce((latest, value) => Math.max(latest, value), 0) : undefined,
    accuracy: newest?.sample.accuracy ?? null,
    freshness: evaluateFreshness(newest?.sample.measuredAt, now),
  };
}

export class TelemetrySync {
  private inFlight?: Promise<void>;
  constructor(private readonly store: TelemetryStore, private readonly transport: TelemetryTransport,
    private readonly current: () => Scope | undefined, private readonly online: () => boolean) {}
  sync() {
    if (this.inFlight) return this.inFlight;
    const scope = this.current();
    if (!scope || !this.online()) return Promise.resolve();
    const stillCurrent = () => {
      const latest = this.current();
      return latest && sameScope(latest, scope) && this.online();
    };
    const job = Promise.resolve().then(async () => {
      if (!stillCurrent()) return;
      const rows = (await this.store.list(scope, true)).slice(0, 20);
      if (!rows.length || !stillCurrent()) return;
      const acks = await this.transport.send(scope, rows.map(row => row.sample));
      if (!stillCurrent()) return;
      const sent = new Set(rows.map(row => row.sample.id));
      await this.store.acknowledge(scope, acks.filter(ack => sent.has(ack.id) &&
        Number.isSafeInteger(ack.receivedAt) && ack.receivedAt >= 0));
    }).finally(() => { this.inFlight = undefined; });
    this.inFlight = job;
    return job;
  }
}
