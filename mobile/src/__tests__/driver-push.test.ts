import { driverPush, taskEvent, type PushOptions } from "../features/driver-v2/driver-push";
import { selectAndroidQaRelease } from "../features/fixture-mode";

const event = { eventId: "event-1", tripId: "trip-1", assignmentId: "a1", type: "TRIP_PUBLISHED" };
function setup() {
  let recent: string[] = [];
  const history = { read: () => recent, save: (ids: string[]) => { recent = ids; } };
  const row = { trip: { id: event.tripId, status: "DISPATCHED" },
    assignment: { id: "a1", driverId: "driver", status: "ASSIGNED", actualEndTime: null } };
  const options = {
    scope: { driverId: "driver", auth: { accessToken: "", user: { id: "user", role: "DRIVER", grants: [] },
      expiresAt: new Date(Date.now() + 60000).toISOString() } },
    detail: jest.fn(async () => row), open: jest.fn(), isCurrent: jest.fn(() => true),
    binding: { replace: jest.fn(async () => {}), revoke: jest.fn(async () => {}) },
  } satisfies PushOptions;
  return { ...options, row, push: driverPush(options, history), restart: () => driverPush(options, history) };
}

it("checks assignment, opens detail once and deduplicates after cold start", async () => {
  const c = setup();
  await Promise.all([c.push.tap(event), c.push.tap(event)]);
  await c.restart().tap(event);
  expect(c.detail).toHaveBeenCalledTimes(1);
  expect(c.open).toHaveBeenCalledTimes(1);
  expect(c.open).toHaveBeenCalledWith(event.tripId);
});
it.each([{ id: "replacement" }, { driverId: "other" }, { status: "REJECTED" }, { actualEndTime: "ended" }])(
  "refuses stale assignments %j", async patch => {
    const c = setup();
    Object.assign(c.row.assignment, patch);
    await c.push.tap({ ...event, type: "TRIP_PLAN_UPDATED" });
    expect(c.open).not.toHaveBeenCalled();
  });
it("drops delayed reads after logout and refuses expired or non-driver sessions", async () => {
  const c = setup();
  const opening = c.push.tap(event);
  await c.push.stop();
  await opening;
  expect(c.open).not.toHaveBeenCalled();
  c.scope.auth.user.role = "CUSTOMER";
  await c.restart().tap(event);
  c.scope.auth.user.role = "DRIVER";
  c.scope.auth.expiresAt = new Date(0).toISOString();
  await c.restart().tap(event);
  expect(c.detail).toHaveBeenCalledTimes(1);
});
it("rejects malformed links and retries failed checks without consuming event", async () => {
  expect(taskEvent({ ...event, tripId: "../execution" })).toBeUndefined();
  expect(taskEvent({ ...event, type: "START" })).toBeUndefined();
  const c = setup();
  c.detail.mockRejectedValueOnce(new Error("offline"));
  await expect(c.push.tap(event)).rejects.toThrow("offline");
  await c.push.tap(event);
  expect(c.open).toHaveBeenCalledTimes(1);
});
it("serializes binding rotation, deduplicates and revokes the final binding", async () => {
  const c = setup();
  const a = { applicationId: "app", projectId: "project", token: "test-a" };
  const b = { ...a, token: "test-b" };
  await Promise.all([c.push.sync(a), c.push.sync(a), c.push.sync(b)]);
  await c.push.stop();
  await c.push.sync(a);
  expect(c.binding.replace).toHaveBeenCalledTimes(2);
  expect(c.binding.replace).toHaveBeenLastCalledWith(c.scope, b, a);
  expect(c.binding.revoke).toHaveBeenCalledWith(c.scope, b);
});
it("isolates push builds from Shop and frozen Driver QA", () => {
  const url = "http://127.0.0.1:4028";
  const select = (role: string, channel: string) => selectAndroidQaRelease(false, role, role,
    "com.smarttms.driver.pushqa", url, url, channel, channel);
  expect(select("driver", "push")).toBe("DRIVER_LIVE");
  expect(select("driver", "v6")).toBe("CONFLICT");
  expect(select("shop", "push")).toBe("CONFLICT");
});
