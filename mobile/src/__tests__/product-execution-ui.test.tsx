import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { renderRouter } from "expo-router/testing-library";
import { DatabaseSync } from "node:sqlite";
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

function workspace(status: "DISPATCHED" | "IN_PROGRESS", permissions = ["driver.trips.execute"]) {
  const session = authResponse({ accessToken: "test-token", expiresAt: "2099-12-08T07:12:18.638Z", user: {
    id: "driver-user", role: "DRIVER", grants: [{ scopeType: "COMPANY", role: "DRIVER", branchId: null, permissions }],
  } });
  const detail: Detail = { trip: { id: "trip", tripNumber: "QA-TRIP", status, version: 17,
    plannedStartTime: time, plannedEndTime: time, actualStartTime: status === "IN_PROGRESS" ? time : null, actualEndTime: null },
    assignment: { id: "assignment", driverId: "driver", status: "ACCEPTED", version: 2, offeredAt: time, respondedAt: time,
      actualEndTime: null, completionEventId: null, startTime: undefined, endTime: undefined, rejectionReason: null },
    stops: [], tracking: null, publishedPlan: null };
  const read = jest.fn().mockResolvedValue({ detail, session });
  const explicitStart = jest.fn();
  const finish = jest.fn();
  const adapter = { explicitStart, finish } as unknown as Adapter;
  const openJournal = makeJournal();
  renderRouter({ index: () => <ProductTripExecution tripId="trip" read={read} adapter={adapter} authority="http://127.0.0.1:4000"
    isCurrent={candidate => candidate === session} onError={() => {}} onBack={() => {}} openJournal={openJournal} /> });
  return { read, detail, session, explicitStart, finish };
}

test("session conflict preserves the dispatched status and never starts another lease automatically", async () => {
  const app = workspace("DISPATCHED");
  app.explicitStart.mockRejectedValue(new HubHttpError(409, "EXECUTION_ALREADY_ACTIVE"));
  fireEvent.press(await screen.findByRole("button", { name: "Bắt đầu phiên thực hiện" }));
  await screen.findByText("Phiên thực hiện trước vẫn còn hiệu lực. Chờ phiên đó hết hạn rồi thử lại.");
  expect(app.explicitStart).toHaveBeenCalledWith(app.session, "trip", "assignment", 17, 2, expect.any(String));
  expect(app.explicitStart).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Đã điều phối")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Hoàn thành chuyến" })).toBeNull();
});

test("assigned reader without execute permission has no start or finish action", async () => {
  workspace("IN_PROGRESS", []);
  await screen.findByText("QA-TRIP");
  expect(screen.queryByRole("button", { name: "Bắt đầu phiên thực hiện" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Hoàn thành chuyến" })).toBeNull();
});

test("finish shows completion only after the assignment event and timestamps agree on readback", async () => {
  const app = workspace("IN_PROGRESS");
  app.finish.mockResolvedValue(undefined);
  fireEvent.press(await screen.findByRole("button", { name: "Hoàn thành chuyến" }));
  await screen.findByText("Có thao tác cần đối soát");
  fireEvent.press(screen.getByRole("button", { name: "Đồng bộ chuyến" }));
  const retry = await screen.findByRole("button", { name: "Đối soát yêu cầu hoàn thành" });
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
