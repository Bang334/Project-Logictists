import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { renderRouter } from "expo-router/testing-library";
import { DatabaseSync } from "node:sqlite";
import { AppState } from "react-native";
import { ProductTripExecution } from "../features/driver-v2/product-execution";
import { authResponse } from "../features/hub-live/auth";
import { openLiveCommandStore, type CommandJournalKind } from "../features/hub-live/command-journal";
import type { createDriverHubAdapter } from "../features/hub-live/driver-adapter";
import { HubHttpError } from "../features/hub-live/transport";

jest.mock("expo-crypto", () => ({
  randomUUID: () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async (_: string, value: string) => jest.requireActual<typeof import("node:crypto")>("node:crypto").createHash("sha256").update(value).digest("hex"),
}));
function makeJournal() {
  const connection = new DatabaseSync(":memory:");
  type Args = (string | number | null)[];
  const port = {
    async all<T>(sql: string, ...args: Args) { return connection.prepare(sql).all(...args) as T[]; },
    async run(sql: string, ...args: Args) { return { changes: Number(connection.prepare(sql).run(...args).changes) }; },
    async exec(sql: string) { connection.exec(sql); },
  };
  return (kind: CommandJournalKind) => openLiveCommandStore({ ...port, transaction: work => work(port) }, kind);
}

type Adapter = ReturnType<typeof createDriverHubAdapter>;
type Detail = Awaited<ReturnType<Adapter["detail"]>>;

const time = "2026-12-08T07:12:18.638Z";

const finalStop: Detail["stops"][number] = {
  id: "final", sequence: 2, stopType: "DEPOT_END", status: "COMPLETED", locationId: "final-warehouse",
  address: undefined, latitude: undefined, longitude: undefined, arrivedAt: time, departedAt: null,
  plannedArrivalTime: time, plannedDepartureTime: null, tasks: [], warehouseReceipts: [],
};

const allowed = { visit:{stopId:"final",stopIds:["final"],locationId:"final-warehouse",isFinal:true},
  action:null, canFinish:true, reason:"" };
function workspace(status: "DISPATCHED" | "IN_PROGRESS", permissions = ["driver.trips.execute"],
  stops: Detail["stops"] = [finalStop]) {
  const session = authResponse({ accessToken: "test-token", expiresAt: "2099-12-08T07:12:18.638Z", user: {
    id: "driver-user", role: "DRIVER", grants: [{ scopeType: "COMPANY", role: "DRIVER", branchId: null, permissions }],
  } });
  const detail: Detail = { trip: { id: "trip", tripNumber: "QA-TRIP", status, version: 17,
    plannedStartTime: time, plannedEndTime: time, actualStartTime: status === "IN_PROGRESS" ? time : null, actualEndTime: null },
    assignment: { id: "assignment", driverId: "driver", status: "ACCEPTED", version: 2, offeredAt: time, respondedAt: time,
      actualEndTime: null, completionEventId: null, startTime: undefined, endTime: undefined, rejectionReason: null },
    readiness: stops.at(-1)?.arrivedAt && status === "IN_PROGRESS" ? allowed : undefined,
    stops, tracking: null, publishedPlan: null };
  const read = jest.fn().mockResolvedValue({ detail, session });
  const explicitStart = jest.fn();
  const finish = jest.fn();
  const visit = jest.fn();
  const adapter = { explicitStart, finish, visit } as unknown as Adapter;
  const openJournal = makeJournal();
  renderRouter({ index: () => <ProductTripExecution tripId="trip" read={read} adapter={adapter} authority="http://127.0.0.1:4000"
    isCurrent={candidate => candidate === session} onError={() => {}} onBack={() => {}} openJournal={openJournal} /> });
  return { read, detail, session, explicitStart, finish, visit };
}

test("session conflict preserves the dispatched status and never starts another lease automatically", async () => {
  const app = workspace("DISPATCHED");
  app.explicitStart.mockRejectedValue(new HubHttpError(409, "EXECUTION_ALREADY_ACTIVE"));
  fireEvent.press(await screen.findByRole("button", { name: "Mở phiên thực hiện mới" }));
  await screen.findByText("Phiên thực hiện trước vẫn còn hiệu lực. Chờ phiên đó hết hạn rồi thử lại.");
  expect(app.explicitStart).toHaveBeenCalledWith(app.session, "trip", "assignment", 17, 2, expect.any(String));
  expect(app.explicitStart).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Đã điều phối")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Hoàn thành chuyến" })).toBeNull();
});

test("assigned reader without execute permission has no start or finish action", async () => {
  workspace("IN_PROGRESS", []);
  await screen.findByText("QA-TRIP");
  expect(screen.queryByRole("button", { name: "Mở phiên thực hiện mới" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Hoàn thành chuyến" })).toBeNull();
});

test("finish becomes available after the final warehouse arrival is confirmed and reloaded", async () => {
  const pickup = { ...finalStop, id: "pickup", sequence: 1, stopType: "PICKUP", departedAt: time };
  const app = workspace("IN_PROGRESS", undefined, [pickup, { ...finalStop, status: "PENDING", arrivedAt: null }]);
  await screen.findByRole("button", { name: "Mở phiên thực hiện mới" });
  expect(screen.queryByRole("button", { name: "Hoàn thành chuyến" })).toBeNull();
  expect(app.finish).not.toHaveBeenCalled();

  app.read.mockResolvedValue({ session: app.session, detail: { ...app.detail, readiness:allowed, stops: [pickup, finalStop] } });
  fireEvent.press(screen.getByRole("button", { name: "Tải lại trạng thái chuyến" }));
  await screen.findByRole("button", { name: "Hoàn thành chuyến" });
  expect(app.finish).not.toHaveBeenCalled();
});

test("an open trip picks up warehouse confirmation automatically while the app is active", async () => {
  jest.useFakeTimers();
  const previousState = AppState.currentState;
  AppState.currentState = "active";
  try {
    const app = workspace("IN_PROGRESS", undefined, [{ ...finalStop, status: "PENDING", arrivedAt: null }]);
    await screen.findByRole("button", { name: "Mở phiên thực hiện mới" });
    expect(screen.queryByRole("button", { name: "Hoàn thành chuyến" })).toBeNull();
    app.read.mockResolvedValue({ session: app.session, detail: { ...app.detail, readiness:allowed, stops: [finalStop] } });

    AppState.currentState = "background";
    await act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
    expect(app.read).toHaveBeenCalledTimes(1);
    AppState.currentState = "active";
    await act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
    await screen.findByRole("button", { name: "Hoàn thành chuyến" });
    expect(app.read).toHaveBeenCalledTimes(2);
    expect(app.finish).not.toHaveBeenCalled();
  } finally {
    AppState.currentState = previousState;
    jest.useRealTimers();
  }
});

test("finish shows completion only after the assignment event and timestamps agree on readback", async () => {
  const app = workspace("IN_PROGRESS");
  app.finish.mockResolvedValue(undefined);
  fireEvent.press(await screen.findByRole("button", { name: "Hoàn thành chuyến" }));
  await screen.findByText("Có thao tác cần kiểm tra lại");
  fireEvent.press(screen.getByRole("button", { name: "Đồng bộ chuyến" }));
  const retry = await screen.findByRole("button", { name: "Kiểm tra kết quả hoàn thành" });
  expect(screen.queryByText("Máy chủ đã xác nhận hoàn thành chuyến.")).toBeNull();
  app.read.mockResolvedValue({ session: app.session, detail: { ...app.detail,
    trip: { ...app.detail.trip, status: "COMPLETED", version: 18, actualEndTime: time },
    assignment: { ...app.detail.assignment, actualEndTime: time, completionEventId: "event" },
  } });
  fireEvent.press(retry);
  await screen.findByText("Máy chủ đã xác nhận hoàn thành chuyến.");
  await waitFor(() => expect(app.finish).toHaveBeenCalledTimes(2));
  expect(app.finish.mock.calls[0]).toEqual(app.finish.mock.calls[1]);
});

test("live final arrival uses server anchor, reconciles 409, no final depart or inferred finish",async()=>{
  const saved = AppState.currentState;
  AppState.currentState = "active";
  try {
    const app = workspace("IN_PROGRESS",undefined,[{...finalStop,arrivedAt:null,status:"PENDING"}]);
    await screen.findByRole("button",{name:"Mở phiên thực hiện mới"});
    expect(screen.queryByRole("button",{name:"Hoàn thành chuyến"})).toBeNull();
    const gate = {...allowed,action:"arrive" as const,canFinish:false};
    app.read.mockResolvedValue({session:app.session,detail:{...app.detail,readiness:gate}});
    fireEvent.press(screen.getByRole("button",{name:"Tải lại trạng thái chuyến"}));
    const arrive = await screen.findByRole("button",{name:"Xác nhận đã đến điểm kết thúc"});
    app.visit.mockRejectedValue(new HubHttpError(409,"VERSION_CONFLICT"));
    act(()=>{fireEvent.press(arrive);fireEvent.press(arrive);});
    await screen.findByText(/Chuyến đã thay đổi/);
    expect(app.visit).toHaveBeenCalledTimes(1);
    expect(app.visit).toHaveBeenCalledWith(app.session,"trip",17,gate,expect.stringMatching(/^[a-f0-9]{64}$/));
    expect(screen.queryByRole("button",{name:"Rời kho"})).toBeNull();
    expect(app.explicitStart).not.toHaveBeenCalled();
    expect(app.finish).not.toHaveBeenCalled();
  } finally {AppState.currentState=saved;}
});

test("a server GPS gap opens diagnostics without starting a session", async () => {
  const app = workspace("IN_PROGRESS", undefined, [
    { ...finalStop, id:"source", locationId:"source", sequence:1, stopType:"PICKUP", departedAt:time },
    { ...finalStop, status:"PENDING", arrivedAt:null },
  ]);
  app.detail.gpsHealth = { disabled:false, high:true, message:"Chưa có vị trí mới · 10 phút theo máy chủ" };
  await screen.findByText(/10 phút theo máy chủ/);
  fireEvent.press(screen.getByRole("button", { name:"Kiểm tra GPS và đồng bộ" }));
  await screen.findByText("Chưa có phiên GPS khả dụng");
  expect(app.explicitStart).not.toHaveBeenCalled();
  expect(app.finish).not.toHaveBeenCalled();
});
