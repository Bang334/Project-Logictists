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
      let armed = false, started = false;
      try {
        if (!this.current(grant)) return false;
        await this.store.armBackground(lease);
        armed = true;
        if (!this.current(grant)) return false;
        await this.source.begin();
        started = Boolean(this.current(grant));
        return started;
      } finally {
        if (!started) {
          grant.active = false;
          await this.end(grant, armed);
        }
      }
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

  // Pin native callback failure handling to the grant that received the callback.
  callbackGuard() {
    const grant = this.grant;
    return {
      current: () => this.grant === grant && !!grant,
      stop: async () => { if (grant && this.grant === grant) await this.stop(grant.lease.scope); },
    };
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

  // Extend only the same, still live grant, after a successful server renewal.
  extend(scope: BackgroundLease["scope"]) {
    const grant = this.grant;
    return this.serialize(async () => {
      if (!grant || !sameScope(grant.lease.scope, scope) || !await this.source.authorized()) return false;
      const eligibility = this.current(grant);
      if (!eligibility) return false;
      const now = this.now();
      const expiresAt = Math.min(eligibility.expiresAt, now + backgroundQaLeaseMs);
      if (expiresAt <= grant.lease.expiresAt) return expiresAt === grant.lease.expiresAt;
      if (!await this.store.extendBackground(grant.lease, expiresAt, now) || !this.current(grant)) return false;
      grant.lease = { ...grant.lease, expiresAt };
      return true;
    });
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
