import { operationalTask } from "../features/driver-v2/operational-task";
import { gpsDisplay } from "../features/hub-live/gps-display";

const time = "2026-12-14T08:00:00+07:00";
const first = { id: "first", sequence: 1, locationId: "origin", stopType: "DEPOT_START",
  status: "COMPLETED", arrivedAt: time, departedAt: null, tasks: [] };
const pickup = { ...first, id: "pickup", sequence: 2, stopType: "PICKUP", status: "PENDING", arrivedAt: null,
  tasks: [{ id: "load", action: "LOAD", package: { id: "p" }, actualQuantity: null, plannedQuantity: 1 }] };
const detail = { assignment: { status: "ACCEPTED" }, trip: { status: "DISPATCHED", actualStartTime: null, plannedStartTime: time },
  tracking: {}, stops: [pickup, first] };
const departed = { ...first, departedAt: time };
const end = { ...first, id: "end", stopType: "DEPOT_END", sequence: 3, locationId: "depot" };

test("DM890901: completed origin remains current before departure even with a pending pickup", () => {
  expect(operationalTask(detail)).toMatchObject({ phase: "DEPART", actor: "WAREHOUSE", current: { id: "first" },
    completed: 0, earliestDeparture: time, next: { id: "pickup", packageCount: 1 }, finishCandidate: false });
  expect(operationalTask(detail, "2026-12-14T07:59:59+07:00").phase).toBe("TOO_EARLY");
  expect(operationalTask(detail, time).phase).toBe("DEPART");
  expect(operationalTask({ ...detail, tracking: null }).phase).toBe("NO_SESSION");
});
test("the QA API policy hides the scheduled departure gate while warehouse confirmation is still required", () => {
  expect(operationalTask({ ...detail, qaEarlyDeparture: true }, "2026-12-14T07:59:59+07:00"))
    .toMatchObject({ phase: "DEPART", actor: "WAREHOUSE", earliestDeparture: undefined, started: false });
});
test("same depot waits for arrival; other location is transit; pending tasks require warehouse", () => {
  expect(operationalTask({ ...detail, stops: [departed, pickup] }).phase).toBe("ARRIVE");
  expect(operationalTask({ ...detail, stops: [departed, { ...pickup, locationId: "elsewhere" }] }).phase).toBe("TRANSIT");
  expect(operationalTask({ ...detail, stops: [departed, { ...pickup, arrivedAt: time, status: "ARRIVED" }] }))
    .toMatchObject({ phase: "HANDOVER", actor: "WAREHOUSE", current: { pendingTasks: [{ id: "load" }] } });
});
test("finish candidate requires arrived final depot and all preceding departures except cancelled empty stops", () => {
  const trip = { ...detail.trip, status: "IN_PROGRESS", actualStartTime: time };
  const skipped = { ...pickup, status: "SKIPPED", tasks: [] };
  const select = (stops: Parameters<typeof operationalTask>[0]["stops"]) => operationalTask({ ...detail, trip, stops });
  expect(select([departed, skipped, end]).phase).toBe("FINISH_CHECK");
  expect(select([first, end]).finishCandidate).toBe(false);
  expect(select([departed, { ...skipped, tasks: pickup.tasks }, end]).finishCandidate).toBe(false);
  expect(select([departed, { ...end, locationId: null }]).finishCandidate).toBe(false);
  expect(select([departed, { ...end, arrivedAt: null }]).finishCandidate).toBe(false);
  expect(select([departed]).finishCandidate).toBe(false);
});
test("a warehouse visit waits for handover and departure only at its last completed stop", () => {
  const arrived = { ...pickup, arrivedAt: time, status: "ARRIVED" };
  expect(operationalTask({ ...detail, stops: [first, arrived] }))
    .toMatchObject({ phase: "HANDOVER", current: { id: "pickup" } });
  const loaded = { ...arrived, status: "COMPLETED", tasks: arrived.tasks.map(task => ({ ...task, actualQuantity: 1 })) };
  expect(operationalTask({ ...detail, stops: [first, loaded] }))
    .toMatchObject({ phase: "DEPART", current: { id: "pickup" } });
  const unload = { ...end, id: "unload", stopType: "DELIVERY" };
  expect(operationalTask({ ...detail, trip: { ...detail.trip, status: "IN_PROGRESS", actualStartTime: time },
    stops: [departed, { ...unload, sequence: 2 }, end] }).phase).toBe("FINISH_CHECK");
});
test("collector, measured sample, server ACK and queue are independent", () => {
  const now = Date.parse(time);
  const result = gpsDisplay("OFF", { measured: now, confirmed: now - 900000, received: now - 890000,
    pending: 2, rejected: 1 }, null, now);
  expect(result.collector).toContain("tắt");
  expect(result.local).toContain("Mới");
  expect(result.server).toContain("cũ");
  expect(result.queue).toContain("2 mẫu GPS chờ gửi");
  const unknown = gpsDisplay("FOREGROUND", undefined, { measuredAt: time, freshness: "STALE" }, now);
  expect(unknown.server).toContain("cũ");
  expect(unknown.queue).toContain("Chưa rõ");
});

test("measurement never supplies receipt or local ACK time",()=>{
  const now=Date.parse(time);
  expect(gpsDisplay("OFF",undefined,{measuredAt:time,freshness:"FRESH"},now)).toMatchObject({received:"Chưa xác minh",ack:"Chưa xác minh"});
  const info=gpsDisplay("OFF",undefined,{measuredAt:"bad",receivedAt:time,freshness:"STALE"},now);
  expect(info.server).toMatch(/không hợp lệ/);
  expect(info.received).toBe(new Date(now).toLocaleString("vi-VN"));
  expect(info.ack).toBe("Chưa xác minh");
});
