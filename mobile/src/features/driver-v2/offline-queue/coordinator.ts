import { matchesReceipt, open, seal, type Block, type Entry, type Fingerprint,
  type QueueSession, type QueueStore, type Transport, type WireCommand } from "./envelope";

type Drain = "DONE" | "INACTIVE" | "OFFLINE" | "RECONCILE";
const storeFlights = new WeakMap<QueueStore, Promise<Drain>>();
const chain = (entry: Entry) => JSON.stringify([entry.command.tripId, entry.command.assignmentId]);

// Async port of the checkpointed TV3 QueueCoordinator. Storage must resolve only after commit.
export class QueueCoordinator {
  private active?: QueueSession;
  private lastGeneration = -1;
  private reconciled = false;
  private inFlight?: { readonly session: QueueSession; readonly promise: Promise<Drain> };

  constructor(
    private readonly store: QueueStore,
    private readonly transport: Transport,
    private readonly digest: Fingerprint,
    private readonly now: () => number,
    private readonly isOnline: () => boolean,
    private readonly visibleInScope: (command: Entry["command"]) => boolean = () => true,
  ) {}

  activate(session: QueueSession) {
    if (!session.ownerId || !Number.isSafeInteger(session.generation) || session.generation <= this.lastGeneration) {
      throw new Error("INVALID_SESSION");
    }
    this.active = session;
    this.lastGeneration = session.generation;
    this.reconciled = false;
  }
  deactivate(session: QueueSession) {
    if (this.active === session) {
      this.active = undefined;
      this.reconciled = false;
    }
  }
  async entries(session: QueueSession) {
    if (this.active !== session) return [];
    const rows = await this.store.list(session.ownerId);
    return this.active === session ? rows.filter(row => row.command.ownerId === session.ownerId && this.visibleInScope(row.command)) : [];
  }
  async enqueue(session: QueueSession, command: WireCommand) {
    if (this.active !== session || session.ownerId !== command.ownerId) throw new Error("OWNER_MISMATCH");
    const sealed = await seal(command, this.digest);
    const candidate = await open(sealed, this.digest);
    if (this.active !== session) throw new Error("INACTIVE");
    const block = await this.transport.authorize(session, candidate, "ENQUEUE");
    if (this.active !== session) throw new Error("INACTIVE");
    if (block) throw new Error(block.issue);
    const entry = await this.store.append(sealed);
    if (this.active !== session) throw new Error("INACTIVE");
    return entry;
  }
  sync(session: QueueSession, reconcile = false): Promise<Drain> {
    if (this.active !== session) return Promise.resolve("INACTIVE");
    if (reconcile) this.reconciled = true;
    if (!this.reconciled) return Promise.resolve("RECONCILE");
    if (this.inFlight) {
      const existing = this.inFlight;
      return existing.session === session ? existing.promise :
        existing.promise.then(() => this.sync(session, reconcile), () => this.sync(session, reconcile));
    }
    const storeFlight = storeFlights.get(this.store);
    if (storeFlight) {
      return storeFlight.then(() => this.sync(session, reconcile), () => this.sync(session, reconcile));
    }
    const promise = Promise.resolve().then(() => this.drain(session, reconcile)).finally(() => {
      storeFlights.delete(this.store);
      this.inFlight = undefined;
    });
    this.inFlight = { session, promise };
    storeFlights.set(this.store, promise);
    return promise;
  }

  private async drain(session: QueueSession, reconcile: boolean): Promise<Drain> {
    const blocked = new Set<string>();
    const rows = (await this.entries(session)).slice().sort((a, b) => a.sequence - b.sequence);
    for (const entry of rows) {
      if (this.active !== session) return "INACTIVE";
      if (!this.isOnline()) return "OFFLINE";
      const scope = chain(entry);
      if (entry.status === "CONFIRMED" || blocked.has(scope)) continue;
      blocked.add(scope);
      if (["CONFLICT", "QUARANTINED", "REJECTED"].includes(entry.status) ||
        (entry.status === "AUTH_PAUSED" && !reconcile) ||
        (entry.status === "RETRY_WAIT" && (entry.retryAt ?? Infinity) > this.now())) continue;
      let command: WireCommand;
      try { command = await open(entry.command, this.digest); }
      catch {
        if (this.active === session) await this.save(entry, { ...entry, status: "QUARANTINED", issue: "INVALID" });
        continue;
      }
      let denied: Block | undefined;
      try { denied = await this.transport.authorize(session, command, "REPLAY"); }
      catch { denied = { kind: "TEMPORARY", issue: "NETWORK" }; }
      if (this.active !== session) return "INACTIVE";
      if (denied) {
        await this.save(entry, this.result(entry, denied));
        continue;
      }
      if (!this.isOnline()) return "OFFLINE";
      const sent: Entry = {
        ...entry, revision: entry.revision + 1, transmission: "SENT_UNCERTAIN", status: "PENDING", attempts: entry.attempts + 1,
        retryAt: undefined, issue: undefined,
      };
      if (!await this.store.save(entry, sent)) continue;
      if (this.active !== session) return "INACTIVE";
      if (!this.isOnline()) return "OFFLINE";
      let result: Awaited<ReturnType<Transport["send"]>>;
      try { result = await this.transport.send(session, sent.command); }
      catch { result = { kind: "TEMPORARY", issue: "UNKNOWN" }; }
      if (this.active !== session) return "INACTIVE";
      if (result.kind === "ACK") {
        if (matchesReceipt(sent.command, command, result.receipt)) {
          if (await this.save(sent, { ...sent, status: "CONFIRMED", receipt: result.receipt, confirmedAt: this.now() })) {
            blocked.delete(scope);
          }
        } else {
          await this.save(sent, { ...sent, status: "QUARANTINED", issue: "BAD_RECEIPT" });
        }
      } else {
        await this.save(sent, this.result(sent, result));
      }
    }
    return this.active === session ? "DONE" : "INACTIVE";
  }

  private save(previous: Entry, next: Entry) {
    return this.store.save(previous, { ...next, revision: previous.revision + 1 });
  }
  private result(entry: Entry, block: Block): Entry {
    const { kind, issue } = block;
    if (kind === "TEMPORARY") {
      const timeout = Math.min(60_000, 1000 * 2 ** Math.min(6, Math.max(0, entry.attempts - 1)));
      return { ...entry, status: "RETRY_WAIT", retryAt: this.now() + timeout, issue };
    }
    const statusByKind = {
      AUTH: "AUTH_PAUSED", DENIED: "QUARANTINED", CONFLICT: "CONFLICT", REJECTED: "REJECTED",
    } as const;
    return { ...entry, status: statusByKind[kind], issue, retryAt: undefined };
  }
}
