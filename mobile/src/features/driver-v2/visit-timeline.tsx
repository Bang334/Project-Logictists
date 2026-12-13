import { useState } from "react";
import { Text, View } from "react-native";
import { Action, Card, styles } from "../../driver-readonly/ui";
import { groupVisits } from "./visits";
import { displayDay, displayTime, stopStatusLabel, stopTypeLabel } from "../../driver-readonly/model";
import { journeyByDay, journeyDuration, journeyLabels, type PublishedJourney } from "./journey-schedule";
import { taskStyle, type LiveDetail } from "./task-first";
import type { OperationalTask } from "./operational-task";

type Stop = LiveDetail["stops"][number];
type Segment = PublishedJourney["segments"][number];
const clock = new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function StopDetail({ stop, op }: { stop: Stop; op: OperationalTask }) {
  const active = stop.id === op.current?.id;
  const [open, setOpen] = useState<boolean>();
  const times = [stop.plannedArrivalTime, stop.plannedDepartureTime].filter(Boolean).map(t => displayTime(t!));
  return <View style={taskStyle.visit}>
    <Action label={"#" + stop.sequence + " · " + stopTypeLabel(stop.stopType) + " · " + (active ? op.missing : stopStatusLabel(stop.status))}
      primary={active} onPress={() => setOpen(!(open ?? active))} />
    {!!times.length && <Text style={styles.meta}>Dự kiến · {times.join(" → ")}</Text>}
    {(open ?? active) && <>
      <Text style={styles.body}>Thực tế · Đến {stop.arrivedAt ? displayTime(stop.arrivedAt) : "chưa ghi nhận"}
        {stop.stopType !== "DEPOT_END" && (" · Rời " + (stop.departedAt ? displayTime(stop.departedAt) : "chưa ghi nhận"))}</Text>
      {stop.tasks.map(task => <Text key={task.id} selectable style={styles.meta}>
        {task.action === "LOAD" ? "Xếp" : "Dỡ"} · {task.package?.code ?? "Chưa có mã kiện"} · {task.actualQuantity ?? "–"}/{task.plannedQuantity}
        {task.order && " · " + task.order.orderNumber}</Text>)}
    </>}
  </View>;
}
function VisitCard({ visit, op }: { visit: ReturnType<typeof groupVisits>[number]; op: OperationalTask }) {
  const active = visit.stops.some(s => s.id === op.current?.id);
  const [open, setOpen] = useState<boolean>();
  const first = visit.stops[0], last = visit.stops.at(-1)!;
  return <View style={active ? taskStyle.focus : { gap: 6 }}>
    <Action label={(open ?? active ? "− " : "+ ") + (first.address ?? "Kho") + " · #" + first.sequence +
      (last !== first ? "–" + last.sequence : "") + (active ? " · Hiện tại" : "")}
      onPress={() => setOpen(!(open ?? active))} />
    {(open ?? active) && visit.stops.map(s => <StopDetail key={s.id} stop={s} op={op} />)}
  </View>;
}
function Activity({ part }: { part: Segment }) {
  return <View style={taskStyle.visit}>
    <Text style={styles.body}>{journeyLabels[part.type]}{part.stopSequence ? " · #" + part.stopSequence : ""}</Text>
    <Text style={styles.meta}>Dự kiến · {clock.format(part.start)} → {clock.format(part.end)} · {journeyDuration(part.end - part.start)}</Text>
  </View>;
}
export function VisitTimeline({ stops, journey, op }: { stops: Stop[]; journey?: PublishedJourney | null; op: OperationalTask }) {
  const visits = groupVisits(stops);
  const parts = new Map(journeyByDay(journey?.segments ?? []));
  const days = [...new Set([...visits.map(v => v.day), ...parts.keys()])].sort();
  const current = visits.find(v => v.stops.some(s => s.id === op.current?.id))?.day ?? days[0];
  const [expanded, setExpanded] = useState<Record<string,boolean>>({});
  return <>
    <Text style={styles.meta}>{stops.length} điểm · {journey ? journey.segments.length + " hoạt động · Bản " + journey.revision :
      journey === null ? "Chưa có lịch công bố" : "Đang tải lịch…"}</Text>
    {days.map(day => {
      const open = expanded[day] ?? day === current;
      const groups = visits.filter(v => v.day === day);
      const items = parts.get(day) ?? [];
      return <Card key={day}>
        <Action label={(open ? "− " : "+ ") + (day ? displayDay(day) : "Chưa rõ ngày") + " · " + groups.length + " lượt ghé"}
          onPress={() => setExpanded({ ...expanded, [day]: !open })} />
        {open && <>
          {groups.map(visit => <VisitCard key={visit.id} visit={visit} op={op} />)}
          {!!items.length && <Text style={styles.heading}>Lịch đã công bố</Text>}
          {items.map(part => <Activity key={part.sequence} part={part} />)}
        </>}
      </Card>;
    })}
  </>;
}
