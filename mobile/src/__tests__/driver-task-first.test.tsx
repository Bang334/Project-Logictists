import { fireEvent, render, screen } from "@testing-library/react-native";
import { CurrentWork, type LiveDetail } from "../features/driver-v2/task-first";
import { timelineDays, VisitTimeline } from "../features/driver-v2/visit-timeline";
import { groupVisits } from "../features/driver-v2/visits";
import { operationalTask } from "../features/driver-v2/operational-task";
import { evidenceTargets, evidenceChoices } from "../features/driver-v2/evidence-choices";
import { journeyByDay, type PublishedJourney } from "../features/driver-v2/journey-schedule";

const time = "2026-12-14T16:50:00Z";
const stops = ["A","A","B","A","A"].map((locationId,i) => ({
  id: "stop" + i, locationId, address: "Kho " + locationId, sequence: i+1,
  stopType: i === 0 ? "DEPOT_START" : i === 4 ? "DEPOT_END" : "PICKUP",
  plannedArrivalTime: time, arrivedAt: i ? null : time, departedAt: null, status: i ? "PENDING" : "COMPLETED",
  tasks: i === 0 || i === 4 ? [] : [{ id: "task" + i, action: i === 1 ? "LOAD" : "UNLOAD",
    package: { id: "p", code: "CODE-01" }, allocation: {id: "allocation" + i, packageId: i === 3 ? "wrong" : "p"},
    plannedQuantity: 1, actualQuantity: null }],
})) as unknown as LiveDetail["stops"];
const op = operationalTask({ stops, assignment: {status:"ACCEPTED"}, tracking: {},
  trip: { status: "DISPATCHED", plannedStartTime: time, actualStartTime: null } });

test("a session does not imply departure, the first warehouse owns the missing confirmation", () => {
  render(<CurrentWork op={op} />);
  expect(screen.getByText(/Đã mở phiên · Chưa khởi hành/)).toBeTruthy();
  expect(screen.getByText("Chờ kho tiếp tục lượt ghé cho điểm 2")).toBeTruthy();
  expect(screen.queryByText(/Chờ kho xác nhận rời/)).toBeNull();
  expect(screen.getByText(/Nhân viên kho/)).toBeTruthy();
  expect(screen.queryByText(/Mốc rời sớm nhất/)).toBeNull();
  expect(op.next?.sequence).toBe(2);
});
test("visits keep return legs separate and keep task ids", () => {
  const grouped = groupVisits([...stops].reverse());
  expect(grouped.map(g => g.stops.map(s => s.sequence))).toEqual([[1,2],[3],[4],[5]]);
  expect(grouped[0].stops[1].tasks[0].id).toBe("task1");
  expect(groupVisits([...stops.slice(0,1), {...stops[1], plannedArrivalTime:"2026-12-14T17:01:00Z"}])).toHaveLength(2);
});
test("timeline expands the current stop and splits rest at local midnight only once", () => {
  const start = Date.parse(time);
  const journey: PublishedJourney = { id: "j", revision: 3, sourceTripVersion: 1,
    segments: [{ sequence: 1, legAfterSequence: 2, type: "REST_DAILY", start, end: start + 1200000 }] };
  const parts = journeyByDay(journey.segments);
  expect(parts).toHaveLength(2);
  expect(parts.flatMap(([,items]) => items).reduce((sum,p) => sum+p.end-p.start,0)).toBe(1200000);
  render(<VisitTimeline stops={stops} op={op} journey={journey} />);
  expect(screen.getByText(/Thực tế · Đến/)).toBeTruthy();
  expect(screen.getAllByText("Nghỉ theo giới hạn ngày")).toHaveLength(1);
  fireEvent.press(screen.getByText(/15\/12\/2026 · 0 lượt/));
  expect(screen.getAllByText("Nghỉ theo giới hạn ngày")).toHaveLength(2);
});
test("evidence search prioritizes current stop and never substitutes another allocation", () => {
  const targets = evidenceTargets({ stops } as LiveDetail);
  expect(evidenceChoices(targets,"stop2","","","code").map(t=>t.taskId)).toEqual(["task2","task1"]);
  expect(evidenceChoices(targets,"stop2","A","LOAD","01")).toMatchObject([{taskId:"task1",allocationId:"allocation1",packageId:"p"}]);
  expect(evidenceChoices(targets,"stop2","A","UNLOAD","")).toEqual([]);
});

test("published services, both breaks and the return remain in order in the unified journey", () => {
  const start=Date.parse(time);
  const types=["SERVICE","DRIVE","REST_CONTINUOUS","DRIVE","SERVICE","DRIVE","REST_CONTINUOUS","DRIVE"] as const;
  const segments=types.map((type,i)=>({type, sequence:i+1, start:start+i*60000, end:start+(i+1)*60000,
    stopSequence:i===0?2:i===4?3:undefined,legAfterSequence:i===0?1:i<=4?2:3}));
  const [{blocks}]=timelineDays(stops,{id:"j",revision:1,sourceTripVersion:1,segments});
  expect(blocks.flatMap(b=>b.kind==="visit"?b.parts:[b.part])).toEqual(segments);
  expect(blocks.flatMap(b=>b.kind==="visit"?b.stops:[])).toEqual(stops);
  expect(blocks.filter(b=>b.kind==="leg"&&b.part.type==="REST_CONTINUOUS")).toHaveLength(2);
});
