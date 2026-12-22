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
  expect(operationalTask(detail)).toMatchObject({ phase: "RESUME_VISIT", actor: "WAREHOUSE", current: { id: "first" },
    completed: 0, scheduledDeparture: undefined, next: { id: "pickup", packageCount: 1 }, finishCandidate: false });
  expect(operationalTask({ ...detail, tracking: null })).toMatchObject({phase: "NO_SESSION", partialVisit: true});
});
test("a separate visit permits early departure once handover is complete", () => {
  const separate = { ...detail, stops: [first, { ...pickup, locationId: "other" }] };
  expect(operationalTask(separate, "2026-12-14T07:59:59+07:00").phase).toBe("DEPART");
  expect(operationalTask(separate, time).phase).toBe("DEPART");
  expect(operationalTask({ ...detail, tracking: null }).phase).toBe("NO_SESSION");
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

test("a subsecond server lead does not invalidate a real receipt or freshen an old measurement", () => {
  const now = Date.parse(time);
  const received = now + 730;
  const measuredAt = new Date(now - 180_000).toISOString();
  const receivedAt = new Date(received).toISOString();
  const view = gpsDisplay("BACKGROUND", undefined, { measuredAt, receivedAt, freshness: "STALE" }, now);
  expect(view.received).toBe(new Date(received).toLocaleString("vi-VN"));
  expect(view.server).toContain("Dữ liệu cũ");
  expect(view.ack).toBe("Chưa xác minh");
  const local = gpsDisplay("OFF", { pending: 0, rejected: 0, received, confirmed: now, measured: now + 1 }, null, now);
  expect(local.received).toContain("Theo biên nhận trên máy");
  expect(local.local).toContain("không hợp lệ");
});

test("receipt validation rejects malformed dates and future values beyond the display allowance", () => {
  const now = Date.parse(time);
  for (const receivedAt of ["bad", new Date(now + 1001).toISOString(), new Date(now + 3_600_000).toISOString()]) {
    expect(gpsDisplay("OFF", undefined, { measuredAt: time, freshness: "FRESH", receivedAt }, now).received)
      .toBe("Giờ nhận không hợp lệ");
  }
});

test.each([
  ["HUB_HANDOFF_PENDING","HANDOVER","WAREHOUSE"],
  ["HUB_TRIP_DEPARTURE_TOO_EARLY","TOO_EARLY","SERVER"],
  ["HUB_GPS_DEPARTURE_REQUIRED","DEPART","SERVER"],
  ["HUB_DRIVER_EXECUTION_FORBIDDEN","INCOMPLETE","SERVER"],
])("blocked visit follows server code %s rather than package count", (reasonCode,phase,actor) => {
  const task = operationalTask({...detail,stops:[first],readiness:{reasonCode,visit:null,action:null,canFinish:false,reason:"blocked"}});
  expect(task).toMatchObject({phase,actor});
  expect(task.readiness?.action).toBeNull();
});

test.each(["arrive","depart"] as const)("direct assignment requires explicit session before %s", action => {
  const current = { ...detail, assignment: {status:"ACCEPTED", respondedAt:null},
    readiness: {action,visit:null,reason:"",canFinish:false} };
  expect(operationalTask({...current, tracking:null}).phase).toBe("NO_SESSION");
  expect(operationalTask({...current, tracking:{}}).phase).toBe(action.toUpperCase());
  expect(operationalTask({...current, assignment:{status:"ASSIGNED"}}).phase).toBe("ASSIGNMENT");
});
