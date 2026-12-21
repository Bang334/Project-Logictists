import { selectFixtureMode } from "../features/fixture-mode";
import { createDriverV2Repository, type Command, type Session } from "../features/driver-v2/repository";

const time = Date.parse("2026-12-04T12:00:00Z");

function setup(options?: Parameters<typeof createDriverV2Repository>[0]) {
  const repo = createDriverV2Repository({ now: () => time, ...options });
  const primary = repo.signIn("dv1.qa");
  function command(session: Session, type: Command["type"], id = "dv1-asgn-main", extra: Partial<Command> = {}): Command {
    const { detail } = repo.read(session, id);
    return { assignmentId: id, tripId: detail.trip.id, type, submissionId: repo.nextSubmissionId(session),
      expectedVersion: detail.version, expectedTripVersion: detail.trip.version,
      reason: type === "REJECT" ? "Chuyến không phù hợp" : undefined, ...extra };
  }
  return { repo, primary, command };
}

test.each([
  [false, "1", "1", "LEGACY"], [false, "0", "1", "LEGACY"],
  [true, undefined, undefined, "LEGACY"], [true, "1", "0", "SHOP"],
  [true, "0", "1", "DRIVER_V2"], [true, "1", "1", "CONFLICT"],
])("root mode dev=%s shop=%s DV1=%s → %s", (dev, shop, dv1, mode) => {
  expect(selectFixtureMode(dev, shop, dv1)).toBe(mode);
});

test("Accept changes only assignment state and versions, with explicit Start and no tracking side effects", async () => {
  const { repo, primary, command } = setup();
  await expect(repo.submit(primary, command(primary, "START"))).rejects.toMatchObject({ code: "INVALID_STATE" });
  const accepted = await repo.submit(primary, command(primary, "ACCEPT"));
  expect(accepted).toMatchObject({ actualStart: null, assignmentVersion: 2, tripVersion: 2 });
  const preTrip = repo.read(primary, accepted.assignmentId);
  expect(preTrip.detail).toMatchObject({ status: "ACCEPTED", trip: { status: "DISPATCHED" } });
  expect(preTrip.policy).toMatchObject({ stage: "START_ELIGIBLE", canEnterExecution: false });
  expect(() => repo.readExecution(primary, accepted.assignmentId)).toThrow("FORBIDDEN");
  const result = await repo.submit(primary, command(primary, "START"));
  expect(result).toMatchObject({ actualStart: new Date(time).toISOString(), assignmentVersion: 3, tripVersion: 3 });
  expect(repo.readExecution(primary, accepted.assignmentId).policy.stage).toBe("IN_PROGRESS");
  expect(Object.keys(result)).toEqual(["submissionId", "assignmentId", "tripId", "assignmentVersion", "tripVersion", "actualStart"]);
});

test("Reject requires fixture reason, keeps trip dispatched and forbids Start", async () => {
  const { repo, primary, command } = setup();
  await expect(repo.submit(primary, command(primary, "REJECT", "dv1-asgn-reject", { reason: "  " })))
    .rejects.toMatchObject({ code: "INVALID_INPUT" });
  const rejected = await repo.submit(primary, command(primary, "REJECT", "dv1-asgn-reject"));
  expect(repo.read(primary, rejected.assignmentId).detail).toMatchObject({
    status: "REJECTED", rejectionReason: "Chuyến không phù hợp", trip: { status: "DISPATCHED" },
  });
  await expect(repo.submit(primary, command(primary, "START", rejected.assignmentId)))
    .rejects.toMatchObject({ code: "INVALID_STATE" });
});

test.each(["relief", "secondary", "unknown-role"])("%s cannot list, read, execute or respond to an assignment", async role => {
  const { repo, primary, command } = setup();
  const driver = repo.signIn("dv1." + role);
  const assignmentId = "dv1-asgn-" + role;
  const tripId = "DV1-TRIP-" + role;
  expect(repo.list(driver)).toMatchObject({ total: 0, data: [] });
  expect(repo.canAccessAssignment(driver, assignmentId, tripId)).toBe(false);
  expect(() => repo.read(driver, assignmentId)).toThrow("NOT_FOUND");
  expect(() => repo.readExecution(driver, assignmentId)).toThrow("NOT_FOUND");
  for (const type of ["ACCEPT", "REJECT", "START"] as const) {
    const request = { ...command(primary, type), assignmentId, tripId };
    await expect(repo.submit(driver, request)).rejects.toMatchObject({ code: "NOT_FOUND" });
  }
});

test("foreign assignment, wrong Trip, revoked assignment and duplicate active PRIMARY fail closed", async () => {
  const { repo, primary, command } = setup();
  const other = repo.signIn("dv1.other");
  const request = command(primary, "ACCEPT");
  await expect(repo.submit(other, request)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(repo.submit(primary, { ...request, tripId: "wrong" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  for (const [session, id] of [[primary, "dv1-asgn-revoked"], [primary, "dv1-asgn-conflict"],
    [other, "dv1-asgn-conflict-other"]] as const) {
    expect(repo.list(session).data.map(row => row.id)).not.toContain(id);
    expect(() => repo.read(session, id)).toThrow("NOT_FOUND");
    await expect(repo.submit(session, { ...request, assignmentId: id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  }
});

test("accepted assignment can start before its scheduled departure", async () => {
  const { repo, primary, command } = setup();
  await expect(repo.submit(primary, command(primary, "START", "dv1-asgn-early")))
    .resolves.toMatchObject({ tripVersion: 2 });
});

test("schedule/eligibility/online checks prevent unsafe Start, including stale CAS", async () => {
  const { repo, primary, command } = setup();
  await expect(repo.submit(primary, command(primary, "START", "dv1-asgn-unknown")))
    .rejects.toMatchObject({ code: "ELIGIBILITY_UNKNOWN" });
  await expect(repo.submit(primary, command(primary, "START", "dv1-asgn-occupied")))
    .rejects.toMatchObject({ code: "ACTOR_CONFLICT" });
  const offline = repo.signIn("dv1.offline");
  await expect(repo.submit(offline, command(offline, "START", "dv1-asgn-late")))
    .rejects.toMatchObject({ code: "OFFLINE" });
  await expect(repo.submit(primary, command(primary, "START", "dv1-asgn-late", { expectedTripVersion: 99 })))
    .rejects.toMatchObject({ code: "STALE_VERSION" });
  await expect(repo.submit(primary, command(primary, "START", "dv1-asgn-late"))).resolves.toMatchObject({ tripVersion: 2 });
});

test("two devices with the same snapshot allow exactly one different Start", async () => {
  const { repo, primary, command } = setup();
  await repo.submit(primary, command(primary, "ACCEPT"));
  const otherDevice = repo.signIn("dv1.qa");
  const first = command(primary, "START");
  const second = command(otherDevice, "START");
  const result = await Promise.allSettled([repo.submit(primary, first), repo.submit(otherDevice, second)]);
  expect(result.map(item => item.status)).toEqual(["fulfilled", "rejected"]);
  expect(result[1]).toMatchObject({ reason: { code: "STALE_VERSION" } });
  await expect(repo.submit(otherDevice, first)).resolves.toEqual((result[0] as PromiseFulfilledResult<unknown>).value);
});

test("uncertain Start exact retry returns original receipt, including after fixture window closes", async () => {
  let now = time;
  const { repo, primary, command } = setup({ now: () => now });
  await repo.submit(primary, command(primary, "ACCEPT"));
  const uncertain = repo.signIn("dv1.uncertain");
  const request = command(uncertain, "START");
  await expect(repo.submit(uncertain, request)).rejects.toMatchObject({ code: "UNCERTAIN" });
  await expect(repo.submit(uncertain, { ...request, expectedVersion: request.expectedVersion + 1 }))
    .rejects.toMatchObject({ code: "KEY_CONFLICT" });
  now += 600 * 60_000;
  const newSession = repo.signIn("dv1.qa");
  await expect(repo.submit(newSession, request)).resolves.toMatchObject({
    actualStart: new Date(time).toISOString(), tripVersion: 3,
  });
  expect(repo.read(newSession, request.assignmentId).detail.trip.version).toBe(3);
});

test("revocation preserves historical assignment and denies replay to the prior actor", async () => {
  const { repo, primary, command } = setup();
  const accept = command(primary, "ACCEPT");
  await repo.submit(primary, accept);
  const replacement = repo.reassignBeforeStart(accept.assignmentId, "driver-b");
  await expect(repo.submit(primary, accept)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(() => repo.read(primary, accept.assignmentId)).toThrow("NOT_FOUND");
  const next = repo.signIn("dv1.other");
  await expect(repo.submit(next, command(next, "ACCEPT", replacement))).resolves.toMatchObject({ tripVersion: 4 });
});

test("expiry/logout prevent a response in flight from reaching a later generation", async () => {
  let now = time;
  let release!: () => void;
  const { repo, primary, command } = setup({ now: () => now, deliver: () => new Promise(resolve => { release = resolve; }) });
  const pending = repo.submit(primary, command(primary, "ACCEPT"));
  repo.signOut(primary);
  const next = repo.signIn("dv1.other");
  release();
  await expect(pending).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
  expect(repo.list(next).data.map(item => item.id)).not.toContain("dv1-asgn-main");
  const expires = repo.signIn("dv1.expired");
  now = expires.expiresAt;
  expect(() => repo.list(expires)).toThrow("SESSION_EXPIRED");
});
