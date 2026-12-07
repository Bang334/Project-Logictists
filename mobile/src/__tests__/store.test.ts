import { Api, apiUrl } from "../api";
import { profileSchema } from "../contracts";
import { DriverStore } from "../store";
import {
  assignment,
  date,
  detail,
  harness,
  list,
  profile,
  reply,
} from "./fixtures";

test("configuration is explicit and rejects credentials", () => {
  expect(() => apiUrl(undefined)).toThrow("EXPO_PUBLIC_API_URL");
  expect(() => apiUrl("http://user:secret@host")).toThrow();
  expect(apiUrl("http://host/")).toBe("http://host");
});
test("login validates driver profile before storing token; double submit is ignored", async () => {
  const h = harness();
  await Promise.all([
    h.store.login(" a ", "password"),
    h.store.login("a", "password"),
  ]);
  expect(h.store.snapshot().profile?.id).toBe("driver-a");
  expect(h.saved()).toBe("token-a");
  expect(
    h.fetcher.mock.calls.filter(([p]) => String(p).endsWith("/auth/login")),
  ).toHaveLength(1);
  expect(h.store.snapshot().list?.data[0].id).toBe("a");
});
test.each([401, 403])(
  "login error %i never persists a session",
  async (status) => {
    const h = harness();
    h.fetcher.mockResolvedValueOnce(
      reply({ code: "DENIED", message: "Không được đăng nhập" }, status),
    );
    await h.store.login("a", "bad");
    expect(h.saved()).toBeNull();
    expect(h.store.snapshot().authenticated).toBe(false);
    expect(h.store.snapshot().error).toBe("Không được đăng nhập");
  },
);
test("login with no driver link revokes issued session and does not continue", async () => {
  const h = harness();
  h.fetcher
    .mockResolvedValueOnce(reply({ accessToken: "issued", expiresAt: date }))
    .mockResolvedValueOnce(reply({ message: "Thiếu quyền" }, 403));
  await h.store.login("a", "password");
  expect(h.saved()).toBeNull();
  expect(h.store.snapshot().profile).toBeNull();
  expect(
    h.fetcher.mock.calls.some(([p]) => String(p).endsWith("/auth/logout")),
  ).toBe(true);
});
test("backend unavailable is explicit; restore retains token for retry", async () => {
  const h = harness("token-a");
  h.fetcher.mockRejectedValueOnce(new Error("offline"));
  await h.store.restore();
  expect(h.store.snapshot().error).toContain("Không kết nối");
  expect(h.store.snapshot().profile).toBeNull();
  expect(h.saved()).toBe("token-a");
  await h.store.restore();
  expect(h.store.snapshot().profile?.id).toBe("driver-a");
});
test("reopen verifies profile, loads fresh assignments; logout clears storage and cache", async () => {
  const h = harness("token-a");
  await h.store.restore();
  expect(h.store.snapshot().profile?.id).toBe("driver-a");
  await h.store.open("a");
  expect(h.store.snapshot().detail?.trip.stops[0].tasks[0].package?.id).toBe(
    "parcel",
  );
  await h.store.logout();
  expect(h.saved()).toBeNull();
  expect(h.store.snapshot()).toMatchObject({
    authenticated: false,
    list: null,
    detail: null,
    profile: null,
  });
});
test("list loading, empty, failure and recovery", async () => {
  const h = harness("token-a");
  await h.store.restore();
  let resolve: (r: Response) => void = () => {
    throw new Error("not initialized");
  };
  h.fetcher.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const loading = h.store.loadList();
  expect(h.store.snapshot().loadingList).toBe(true);
  resolve(reply({ ...list, data: [], total: 0 }));
  await loading;
  expect(h.store.snapshot().list?.data).toEqual([]);
  h.fetcher.mockRejectedValueOnce(new Error("offline"));
  await h.store.loadList();
  expect(h.store.snapshot().error).toContain("Không kết nối");
  await h.store.loadList();
  expect(h.store.snapshot().list?.total).toBe(1);
});
test.each([401, 403])(
  "request %i has correct session behavior",
  async (status) => {
    const h = harness("token-a");
    await h.store.restore();
    h.fetcher.mockResolvedValueOnce(reply({ message: "Bị từ chối" }, status));
    await h.store.loadList();
    expect(h.store.snapshot().authenticated).toBe(status === 403);
    expect(h.saved()).toBe(status === 403 ? "token-a" : null);
  },
);
test.each(["accept", "reject"] as const)(
  "%s sends versions, trims reason, blocks duplicates and reloads server data",
  async (action) => {
    const h = harness("token-a");
    await h.store.restore();
    await h.store.open("a");
    const status = action === "accept" ? "ACCEPTED" : "REJECTED";
    h.fetcher
      .mockResolvedValueOnce(
        reply({
          id: "a",
          status,
          version: 2,
          tripId: "trip-a",
          tripVersion: 2,
          respondedAt: date,
        }),
      )
      .mockResolvedValueOnce(
        reply({ ...list, data: [{ ...assignment, status, version: 2 }] }),
      )
      .mockResolvedValueOnce(reply({ ...detail, status, version: 2 }));
    await Promise.all([
      h.store.respond(action, "  Lý do  "),
      h.store.respond(action, "Lý do"),
    ]);
    const commands = h.fetcher.mock.calls.filter(([url]) =>
      String(url).endsWith("/" + action),
    );
    expect(commands).toHaveLength(1);
    expect(JSON.parse(String(commands[0][1]?.body))).toEqual({
      expectedVersion: 1,
      expectedTripVersion: 2,
      ...(action === "reject" ? { reason: "Lý do" } : {}),
    });
    expect(h.store.snapshot().detail?.status).toBe(status);
    expect(h.store.snapshot().intent).toBeNull();
  },
);
test("reject requires reason; uncertain retry reuses original key and payload", async () => {
  const h = harness("token-a");
  await h.store.restore();
  await h.store.open("a");
  await h.store.respond("reject", " ");
  expect(h.store.snapshot().error).toContain("lý do");
  h.fetcher.mockRejectedValueOnce(new Error("response lost"));
  await h.store.respond("reject", "Lý do");
  const intent = h.store.snapshot().intent;
  expect(intent).not.toBeNull();
  expect(h.store.snapshot().notice).toBeNull();
  h.fetcher.mockResolvedValueOnce(
    reply({
      id: "a",
      status: "REJECTED",
      version: 2,
      tripId: "trip-a",
      tripVersion: 2,
      respondedAt: date,
    }),
  );
  await h.store.respond("accept");
  const calls = h.fetcher.mock.calls.filter(([url]) =>
    String(url).endsWith("/reject"),
  );
  expect(calls).toHaveLength(2);
  expect(calls[0][1]?.body).toBe(calls[1][1]?.body);
  expect(calls[0][1]?.headers).toEqual(calls[1][1]?.headers);
});
test("409 reloads detail and explains conflict", async () => {
  const h = harness("token-a");
  await h.store.restore();
  await h.store.open("a");
  h.fetcher
    .mockResolvedValueOnce(reply({ code: "VERSION_CONFLICT" }, 409))
    .mockResolvedValueOnce(reply(list))
    .mockResolvedValueOnce(reply({ ...detail, version: 3 }));
  await h.store.respond("accept");
  expect(h.store.snapshot().detail?.version).toBe(3);
  expect(h.store.snapshot().notice).toContain("đã thay đổi");
  expect(h.store.snapshot().intent).toBeNull();
});
test("old account response cannot populate the next account cache", async () => {
  const h = harness("token-a");
  await h.store.restore();
  let resolve: (r: Response) => void = () => {
    throw new Error("not initialized");
  };
  h.fetcher.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const oldRequest = h.store.open("a");
  await h.store.logout();
  h.fetcher
    .mockResolvedValueOnce(reply({ accessToken: "token-b", expiresAt: date }))
    .mockResolvedValueOnce(reply({ ...profile, id: "driver-b" }))
    .mockResolvedValueOnce(reply({ ...list, data: [], total: 0 }));
  await h.store.login("b", "password");
  resolve(reply(detail));
  await oldRequest;
  expect(h.store.snapshot().profile?.id).toBe("driver-b");
  expect(h.store.snapshot().detail).toBeNull();
  expect(h.store.snapshot().list?.data).toEqual([]);
});
test("malformed successful response is rejected at runtime", async () => {
  const api = new Api(
    "http://test",
    jest.fn(async () => reply({ password: "not-profile" })),
  );
  await expect(
    api.call("/driver/me", profileSchema, "token"),
  ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
});
test("secure storage failure never reports successful login", async () => {
  const h = harness();
  h.storage.write = jest.fn(async () => {
    throw new Error("SecureStore unavailable");
  });
  const store = new DriverStore(
    new Api("http://test", h.fetcher),
    h.storage,
    () => "key",
  );
  await store.login("a", "password");
  expect(store.snapshot().authenticated).toBe(false);
  expect(store.snapshot().error).toContain("SecureStore");
});


test('foreground verification clears stale loading state and ignores the old detail request', async () => {
  const h = harness('token-a'); await h.store.restore();
  let resolve: (r: Response) => void = () => { throw new Error('not initialized'); };
  h.fetcher.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const pending = h.store.open('a'); expect(h.store.snapshot().loadingDetail).toBe(true);
  await h.store.restore(); expect(h.store.snapshot().loadingDetail).toBe(false);
  resolve(reply(detail)); await pending;
  expect(h.store.snapshot().detail).toBeNull(); expect(h.store.snapshot().profile?.id).toBe('driver-a');
});
test('non-JSON 401 still clears the session', async () => {
  const h = harness('token-a'); await h.store.restore();
  h.fetcher.mockResolvedValueOnce({ ...reply(null, 401), json: async () => { throw new Error('HTML proxy error'); } });
  await h.store.loadList(); expect(h.saved()).toBeNull(); expect(h.store.snapshot().authenticated).toBe(false);
});
test('failed local logout never claims the token was erased', async () => {
  const h = harness('token-a'); await h.store.restore();
  h.storage.clear = jest.fn(async () => { throw new Error('secure storage unavailable'); });
  h.fetcher.mockRejectedValueOnce(new Error('offline'));
  await h.store.logout(); expect(h.saved()).toBe('token-a');
  expect(h.store.snapshot().error).toContain('Không xóa được');
  expect(h.store.snapshot().notice).not.toContain('Đã xóa');
  expect(h.store.snapshot().list).toBeNull(); expect(h.store.snapshot().profile).toBeNull();
});
test('reportRecipientUnavailable ignores non-ACCEPTED assignments and reuses idempotency key across retries', async () => {
  const h = harness('token-a');
  await h.store.restore();
  await h.store.open('a');
  // Detail currently has status === "ASSIGNED": guard must skip calling delivery-failure.
  await h.store.reportRecipientUnavailable('task-unload');
  expect(
    h.fetcher.mock.calls.some(([url]) => String(url).includes('/delivery-failure')),
  ).toBe(false);

  const acceptedDetail = {
    ...detail,
    status: 'ACCEPTED' as const,
    trip: {
      ...detail.trip,
      stops: [
        detail.trip.stops[0],
        {
          ...detail.trip.stops[0],
          id: 's2',
          sequence: 2,
          stopType: 'DELIVERY',
          tasks: [
            {
              ...detail.trip.stops[0].tasks[0],
              id: 'task-unload',
              action: 'UNLOAD' as const,
            },
          ],
        },
      ],
    },
  };
  const updatedDetail = {
    ...acceptedDetail,
    trip: {
      ...acceptedDetail.trip,
      version: 3,
      stops: [
        acceptedDetail.trip.stops[0],
        {
          ...acceptedDetail.trip.stops[1],
          tasks: [
            {
              ...acceptedDetail.trip.stops[1].tasks[0],
              retainedOnVehicle: true,
            },
          ],
        },
      ],
    },
  };
  h.fetcher.mockResolvedValueOnce(reply(acceptedDetail));
  await h.store.open('a');

  // Transient error retains original idempotency key and payload on retry.
  h.fetcher
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(reply({ attemptId: 'att-1', tripVersion: 3 }))
    .mockResolvedValueOnce(reply(updatedDetail));

  await h.store.reportRecipientUnavailable('task-unload');
  expect(h.store.snapshot().error).toContain('Không kết nối');

  await h.store.reportRecipientUnavailable('task-unload');
  const failureCalls = h.fetcher.mock.calls.filter(([url]) =>
    String(url).endsWith('/tasks/task-unload/delivery-failure'),
  );
  expect(failureCalls).toHaveLength(2);
  expect(failureCalls[0][1]?.body).toBe(failureCalls[1][1]?.body);
  expect(failureCalls[0][1]?.headers).toEqual(failureCalls[1][1]?.headers);
  expect(JSON.parse(String(failureCalls[0][1]?.body))).toEqual({
    expectedVersion: 1,
    expectedTripVersion: 2,
    reason: 'Người nhận không thể nhận hàng',
  });
  expect(h.store.snapshot().notice).toContain('kiện còn trên xe');
  expect(h.store.snapshot().detail?.trip.stops[1].tasks[0].retainedOnVehicle).toBe(true);
});
test('reportRecipientUnavailable reloads server state and clears pending command on 409', async () => {
  const h = harness('token-a');
  await h.store.restore();
  const acceptedDetail = { ...detail, status: 'ACCEPTED' as const, version: 2 };
  h.fetcher
    .mockResolvedValueOnce(reply(acceptedDetail))
    .mockResolvedValueOnce(reply({ code: 'VERSION_CONFLICT' }, 409))
    .mockResolvedValueOnce(reply({ ...acceptedDetail, version: 3 }));
  await h.store.open('a');
  await h.store.reportRecipientUnavailable('task');
  expect(h.store.snapshot().detail?.version).toBe(3);
  expect(h.store.snapshot().error).toBeTruthy();
});
test('refreshOnForeground retains profile and open detail during transient offline wakeups', async () => {
  const h = harness('token-a');
  await h.store.restore();
  const acceptedDetail = { ...detail, status: 'ACCEPTED' as const, version: 2 };
  h.fetcher.mockResolvedValueOnce(reply(acceptedDetail));
  await h.store.open('a');

  h.fetcher.mockRejectedValueOnce(new Error('offline'));
  await h.store.refreshOnForeground();

  expect(h.store.snapshot().profile?.id).toBe('driver-a');
  expect(h.store.snapshot().detail?.id).toBe('a');
  expect(h.store.snapshot().error).toContain('Không kết nối');
});
test('pending task command key is regenerated when trip version advances or after logout', async () => {
  let seq = 0;
  const h = harness('token-a');
  const store = new DriverStore(
    new Api('http://test', h.fetcher),
    h.storage,
    () => `idem-${++seq}`,
  );
  await store.restore();
  const acceptedV2 = {
    ...detail,
    status: 'ACCEPTED' as const,
    version: 2,
    trip: { ...detail.trip, version: 2 },
  };
  const acceptedV3 = {
    ...acceptedV2,
    trip: { ...acceptedV2.trip, version: 3 },
  };
  h.fetcher.mockResolvedValueOnce(reply(acceptedV2));
  await store.open('a');

  // First pickup attempt fails transiently with idem-1 and expectedTripVersion=2
  h.fetcher.mockRejectedValueOnce(new Error('offline'));
  await store.confirmPickup('task');

  // Reloading detail with newer trip version=3 must NOT send stale expectedTripVersion=2
  h.fetcher.mockResolvedValueOnce(reply(acceptedV3));
  await store.open('a');

  h.fetcher
    .mockResolvedValueOnce(
      reply({
        taskId: 'task',
        packageId: 'parcel',
        packageStatus: 'LOADED',
        tripId: 'trip-a',
        tripStatus: 'IN_PROGRESS',
        tripVersion: 4,
        assignmentVersion: 2,
      }),
    )
    .mockResolvedValueOnce(reply(acceptedV3));
  await store.confirmPickup('task');

  const pickupCalls = h.fetcher.mock.calls.filter(([url]) =>
    String(url).endsWith('/tasks/task/pickup-confirm'),
  );
  expect(pickupCalls).toHaveLength(2);
  expect(JSON.parse(String(pickupCalls[0][1]?.body))).toEqual({
    expectedVersion: 2,
    expectedTripVersion: 2,
  });
  expect(JSON.parse(String(pickupCalls[1][1]?.body))).toEqual({
    expectedVersion: 2,
    expectedTripVersion: 3,
  });
  expect(pickupCalls[0][1]?.headers).not.toEqual(pickupCalls[1][1]?.headers);
});

test("detail parses published routeGeometry and 3D loadPlan revision and rejects malformed loadPlan", async () => {
  const h = harness("token-a");
  await h.store.restore();

  const publishedDetail = {
    ...detail,
    trip: {
      ...detail.trip,
      routeGeometry: JSON.stringify({
        type: "LineString",
        coordinates: [
          [105.85, 21.03],
          [105.86, 21.04],
        ],
        waypoint_indices: [0, 1],
      }),
      loadPlan: {
        id: "lp-rev-2",
        revision: 2,
        validatorVersion: "spatial-demo-stacking-v1",
        cargoBay: {
          lengthMm: 4200,
          widthMm: 1850,
          heightMm: 1900,
          doorPosition: "REAR",
        },
        steps: [
          {
            stepNumber: 1,
            operationType: "PICKUP",
            taskIds: ["task"],
            placements: [
              {
                packageId: "parcel",
                xMm: 0,
                yMm: 0,
                zMm: 200,
                orientation: "DEFAULT",
                effectiveLengthMm: 200,
                effectiveWidthMm: 200,
                effectiveHeightMm: 200,
              },
            ],
          },
        ],
      },
    },
  };

  h.fetcher.mockResolvedValueOnce(reply(publishedDetail));
  await h.store.open("a");
  expect(h.store.snapshot().error).toBeNull();
  expect(h.store.snapshot().detail?.trip.loadPlan?.revision).toBe(2);
  expect(
    h.store.snapshot().detail?.trip.loadPlan?.steps[0]?.placements[0]?.zMm,
  ).toBe(200);
  expect(h.store.snapshot().detail?.trip.routeGeometry).toContain("LineString");

  h.fetcher.mockResolvedValueOnce(
    reply({
      ...publishedDetail,
      trip: {
        ...publishedDetail.trip,
        loadPlan: { ...publishedDetail.trip.loadPlan, revision: 0 },
      },
    }),
  );
  await h.store.open("a");
  expect(h.store.snapshot().detail).toBeNull();
  expect(h.store.snapshot().error).toBeTruthy();
});
