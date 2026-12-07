import { decideCollector, evaluateSample, sameScope, type Collector, type Coordinates, type Lifecycle,
  type Mode, type Ticket } from "./lifecycle";
import type { TelemetryStore } from "./telemetry";

export interface NativeCollector {
  watch(mode: Mode, onSample: (sample: Coordinates) => void): Promise<() => void>;
}
export class TrackingCollector {
  private collector: Collector = { state: "IDLE" };
  private stop?: () => void;
  private disabled = false;
  private tail = Promise.resolve();
  private lastMeasuredAt?: number;
  constructor(private readonly port: NativeCollector, private readonly store: TelemetryStore,
    private readonly getInput: () => Omit<Lifecycle, "collector">, private readonly nextId: () => string,
    private readonly changed: () => void, private readonly failed: (type: "NATIVE" | "STORAGE") => void) {}

  status() { return this.collector.state; }
  private lifecycle(): Lifecycle {
    const input = this.getInput();
    return { ...input, eligibility: this.disabled ? undefined : input.eligibility, collector: this.collector };
  }
  private serialize(job: () => Promise<void>) {
    const pending = this.tail.then(job);
    this.tail = pending.catch(() => undefined);
    return pending;
  }
  reconcile() {
    // Invalidate the callback synchronously, even if a native start promise is still in flight.
    const immediate = decideCollector(this.lifecycle());
    if (immediate.action === "STOP" && this.collector.state !== "IDLE") {
      this.collector = { ...this.collector, state: "STOPPING" };
    }
    return this.serialize(async () => {
      if (this.collector.state === "STOPPING") {
        this.stop?.();
        this.stop = undefined;
        this.collector = { state: "IDLE" };
        this.changed();
      }
      const decision = decideCollector(this.lifecycle());
      if (decision.action !== "START") return;
      const ticket = { ...decision.scope, collectorId: this.nextId() };
      this.collector = { state: "STARTING", ticket, mode: decision.mode };
      this.lastMeasuredAt = undefined;
      this.changed();
      try {
        this.stop = await this.port.watch(decision.mode, sample => {
          void this.capture(ticket, sample);
        });
        if (this.collector.state !== "STARTING" || decideCollector(this.lifecycle()).action === "STOP") {
          this.stop();
          this.stop = undefined;
          this.collector = { state: "IDLE" };
        } else {
          this.collector = { state: "RUNNING", ticket, mode: decision.mode };
        }
      } catch {
        this.collector = { state: "IDLE" };
        this.failed("NATIVE");
      }
      this.changed();
    });
  }

  private capture(ticket: Ticket, sample: Coordinates) {
    return this.serialize(async () => {
      const input = this.lifecycle();
      if (!input.eligibility || evaluateSample(input, ticket, sample, this.lastMeasuredAt) !== "ACCEPT") return;
      const { scope, versions } = input.eligibility;
      try {
        if (await this.store.append({ ...sample, ...versions, scope, capturedAt: input.now, id: this.nextId() })) {
          if (this.collector.state === "RUNNING" && this.collector.ticket.collectorId === ticket.collectorId &&
            sameScope(scope, this.collector.ticket)) {
            this.lastMeasuredAt = sample.measuredAt;
            this.changed();
          }
        }
      } catch { this.failed("STORAGE"); }
    });
  }

  close() {
    this.disabled = true;
    return this.reconcile();
  }
}
