import { decideCollector, evaluateFreshness, sameScope, validCoordinates,
  type Coordinates, type Eligibility } from "./lifecycle";
import type { BackgroundLease, BackgroundTelemetryStore } from "./sqlite";

export const backgroundQaLeaseMs = 5 * 60_000;

interface Source {
  begin(): Promise<void>;
  stop(): Promise<void>;
  authorized(): Promise<boolean>;
}

interface Grant {
  lease: BackgroundLease;
  eligibility(): Eligibility | undefined;
  active: boolean;
}

export class BackgroundCapture {
  private grant?: Grant;
  private initialization?: Promise<void>;
  private tail = Promise.resolve();
  private generation = 0;

  constructor(private readonly source: Source, private readonly store: BackgroundTelemetryStore,
    private readonly now: () => number, private readonly nextId: () => string) {}

  initialize() {
    // A fresh runtime has no grant. The durable UUID is only used with its live in-memory grant.
    this.initialization ??= this.store.revokeOrphanedBackground().catch(error => {
      this.initialization = undefined;
      throw error;
    });
    return this.initialization;
  }

  private serialize<T>(work: () => Promise<T>) {
    const pending = this.tail.then(work);
    this.tail = pending.then(() => undefined, () => undefined);
    return pending;
  }

  private current(grant: Grant) {
    const now = this.now();
    const eligibility = grant.eligibility();
    if (this.grant !== grant || !grant.active || now < grant.lease.startsAt || now >= grant.lease.expiresAt ||
      !eligibility || !sameScope(eligibility.scope, grant.lease.scope)) return;
    const decision = decideCollector({ eligibility, now, permission: "BACKGROUND", runtime: "BACKGROUND",
      foreground: false, collector: { state: "IDLE" } });
    return decision.action === "START" ? eligibility : undefined;
  }

  start(eligibility: () => Eligibility | undefined) {
    const generation = this.generation;
    return this.serialize(async () => {
      await this.initialize();
      if (this.grant || generation !== this.generation) return false;
      const initial = eligibility();
      if (!initial || !await this.source.authorized() || generation !== this.generation) return false;
      const startsAt = this.now();
      const lease = { id: this.nextId(), scope: initial.scope, startsAt,
        expiresAt: Math.min(initial.expiresAt, startsAt + backgroundQaLeaseMs) };
      const grant = { lease, eligibility, active: true };
      this.grant = grant;
      let armed = false;
      try {
        if (!this.current(grant)) return false;
        await this.store.armBackground(lease);
        armed = true;
        if (!this.current(grant)) return false;
        await this.source.begin();
        if (!this.current(grant)) return false;
        return true;
      } finally {
        if (!armed || !this.current(grant)) {
          grant.active = false;
          await this.end(grant, armed);
        }
      }
    }).catch(async error => {
      await this.stop();
      throw error;
    });
  }

  private async end(grant: Grant, armed = true) {
    try {
      if (armed) await this.store.revokeBackground(grant.lease.id);
    } finally {
      if (this.grant === grant) this.grant = undefined;
      await this.source.stop();
    }
  }

  stop(scope?: BackgroundLease["scope"]) {
    if (scope && (!this.grant || !sameScope(scope, this.grant.lease.scope))) return Promise.resolve();
    this.generation++;
    const grant = this.grant;
    if (grant) grant.active = false;
    return this.serialize(async () => {
      if (grant && this.grant === grant) await this.end(grant);
    });
  }

  isTracking(scope: BackgroundLease["scope"]) {
    return Boolean(this.grant && sameScope(this.grant.lease.scope, scope) && this.current(this.grant));
  }

  async reconcile() {
    const grant = this.grant;
    if (!grant) return false;
    if (this.current(grant) && await this.source.authorized() && this.current(grant)) return true;
    if (this.grant === grant) await this.stop();
    return false;
  }

  receive(samples: readonly Coordinates[]) {
    const grant = this.grant;
    return this.serialize(async () => {
      if (!grant || this.grant !== grant) return 0;
      if (!this.current(grant) || !await this.source.authorized()) {
        grant.active = false;
        await this.end(grant);
        return 0;
      }
      let count = 0;
      for (const sample of samples) {
        const eligibility = this.current(grant);
        const capturedAt = this.now();
        if (!eligibility) break;
        if (sample.measuredAt < grant.lease.startsAt || evaluateFreshness(sample.measuredAt, capturedAt) !== "FRESH" ||
          !validCoordinates(sample)) continue;
        if (await this.store.appendBackground({ ...sample, ...eligibility.versions, id: this.nextId(),
          scope: grant.lease.scope, capturedAt }, grant.lease, () => Boolean(this.current(grant)))) count++;
      }
      return count;
    });
  }
}
