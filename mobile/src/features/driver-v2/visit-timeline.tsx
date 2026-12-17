import { useState } from "react";
import { Text, View } from "react-native";
import { displayDay, driverDay, stopStatusLabel, stopTypeLabel } from "../../driver-readonly/model";
import { journeyByDay, journeyDuration, journeyLabels, type PublishedJourney } from "./journey-schedule";
import type { OperationalTask } from "./operational-task";
import type { LiveDetail } from "./task-first";
import { clock, Fold, Row, shortHub, ux } from "./compact";
import { groupVisits } from "./visits";

type Stop = LiveDetail["stops"][number];
type Segment = PublishedJourney["segments"][number];
type Visit = { kind:"visit"; key:string; stops:Stop[]; parts:Segment[] };
type Event = { kind:"leg"; key:string; part:Segment };
type Block = Visit | Event;
const when = (s: Stop) => s.plannedArrivalTime ?? s.plannedDepartureTime ?? s.arrivedAt ?? s.departedAt;
const timeRange = (a?: string | number | null,b?: string | number | null) =>
  [a,b].filter((x): x is string|number => x != null).map(clock).filter((v,i,all)=> !i || v!==all[0]).join(" → ");
const stamp = (day:string, value:string) => (driverDay(new Date(value)) === day ? "" : displayDay(driverDay(new Date(value))) + " ") + clock(value);

// Use published sequence for ordering. Only attach a service slice to its own stop on the matching day.
export function timelineDays(stops:Stop[], journey?:PublishedJourney|null) {
  const visits = groupVisits(stops);
  const parts = new Map(journeyByDay(journey?.segments ?? []));
  const days = [...new Set([...visits.map(v => v.day), ...parts.keys()])].sort();
  return days.map(day => {
    const rows = visits.filter(v=>v.day===day).flatMap(v=>v.stops.map(stop=>({stop,visit:v.id})));
    const activities = parts.get(day) ?? [];
    const blocks:Block[] = [];
    let cursor = 0;
    const addStops = (through:number) => {
      while (cursor<rows.length && rows[cursor].stop.sequence<=through) {
        const {stop,visit}=rows[cursor++];
        const last=blocks.at(-1);
        if (last?.kind==="visit" && last.key===visit) last.stops.push(stop);
        else blocks.push({ kind:"visit",key:visit,stops:[stop],parts:[] });
      }
    };
    for (const part of activities) {
      const service = part.type==="SERVICE" && part.stopSequence !== undefined;
      addStops(service ? part.stopSequence! : part.legAfterSequence);
      const last=blocks.at(-1);
      if (service && last?.kind==="visit" && last.stops.at(-1)?.sequence===part.stopSequence) last.parts.push(part);
      else blocks.push({kind:"leg",key:"segment-"+part.sequence,part});
    }
    addStops(Infinity);
    return {day,blocks,activities,visits:visits.filter(v=>v.day===day).length};
  });
}

function StopRow({stop,op,day,parts}:{stop:Stop;op:OperationalTask;day:string;parts:Segment[]}) {
  const active=op.current?.id===stop.id;
  const [expanded,setExpanded]=useState<boolean>();
  const open=expanded??active;
  const planned=timeRange(stop.plannedArrivalTime,stop.plannedDepartureTime);
  return <View>
    <Row selected={open} title={"#"+stop.sequence+" · "+stopTypeLabel(stop.stopType)+(stop.tasks.length?" · "+stop.tasks.length+" tác vụ":"")}
      hint={active ? op.missing : stopStatusLabel(stop.status)} press={()=>setExpanded(!open)} />
    {open && <View style={ux.group}>
      {parts.map(p=><Text key={p.sequence} style={ux.meta}>{journeyLabels[p.type]} dự kiến · {timeRange(p.start,p.end)} · {journeyDuration(p.end-p.start)}</Text>)}
      {!parts.length && !!planned && <Text style={ux.meta}>Dự kiến · {planned}</Text>}
      {(stop.arrivedAt || stop.departedAt) && <Text style={ux.body}>Thực tế · {[
        stop.arrivedAt && "Đến "+stamp(day,stop.arrivedAt),stop.departedAt && "Rời "+stamp(day,stop.departedAt),
        stop.arrivedAt && !stop.departedAt && stop.stopType!=="DEPOT_END" && "Chưa ghi nhận rời"
      ].filter(Boolean).join(" · ")}</Text>}
      {stop.tasks.map((task,i) => {
        const code = task.package?.code;
        const compact = code && code.length > 12 ? "…" + code.slice(-8) : code;
        return <Text key={task.id} style={ux.meta}>{i+1}. {task.action==="LOAD"?"Xếp":"Dỡ"} · {compact ?? "Chưa có mã"} · {task.actualQuantity??"–"}/{task.plannedQuantity}</Text>;
      })}
      {!!stop.tasks.length && <Fold title="Mã đầy đủ và đơn hàng">
        {stop.tasks.map((task,i) => <Text key={task.id} selectable style={ux.meta}>{i+1}. {task.package?.code ?? "Chưa có mã"}{task.order && " · "+task.order.orderNumber}</Text>)}
      </Fold>}
    </View>}
  </View>;
}

function VisitRow({block,op,day}:{block:Visit;op:OperationalTask;day:string}) {
  const [expanded,setExpanded]=useState(false);
  const first=block.stops[0],last=block.stops.at(-1)!;
  const current=block.stops.find(s=>s.id===op.current?.id);
  const role=first.stopType==="DEPOT_START"?" · Xuất phát":last.stopType==="DEPOT_END"?" · Kết thúc":"";
  const span=timeRange(first.plannedArrivalTime??first.plannedDepartureTime,last.plannedDepartureTime??last.plannedArrivalTime);
  return <View style={[ux.surface,current && {borderColor:"#0284C7",borderWidth:1}]}>
    <Row title={shortHub(first.address)+role} press={()=>setExpanded(!expanded)} selected={expanded}
      hint={"#"+first.sequence+(first===last?"":"–"+last.sequence)+(span?" · Dự kiến "+span:"")+(current?" · Hiện tại":"")} />
    {expanded && <Text style={ux.meta}>{first.address}</Text>}
    {(expanded?block.stops:current?[current]:[]).map(stop=><StopRow key={stop.id} stop={stop} op={op} day={day}
      parts={block.parts.filter(p=>p.stopSequence===stop.sequence)} />)}
    {!expanded && current && block.stops.length>1 && <Row title={"Xem thêm "+(block.stops.length-1)+" điểm"} press={()=>setExpanded(true)} />}
  </View>;
}

export function VisitTimeline({stops,journey,op}:{stops:Stop[];journey?:PublishedJourney|null;op:OperationalTask}) {
  const days=timelineDays(stops,journey);
  const [expanded,setExpanded]=useState<Record<string,boolean>>({});
  const at=op.current && stops.find(s=>s.id===op.current?.id);
  const today=at && when(at) ? driverDay(new Date(when(at)!)) : days[0]?.day;
  return <>
    <Text style={ux.meta}>{stops.length} điểm · {groupVisits(stops).length} lượt ghé · {journey ? journey.segments.length+" hoạt động · Bản "+journey.revision :
      journey===null?"Chưa có lịch công bố":"Đang tải lịch…"}</Text>
    {days.map(({day,blocks,activities,visits})=>{
      const open=expanded[day]??day===today;
      return <View key={day} style={{gap:4}}>
        <Row title={(day?displayDay(day):"Chưa rõ ngày")+" · "+visits+" lượt ghé"} selected={open}
          hint={activities.length?"Dự kiến "+timeRange(activities[0].start,activities.at(-1)?.end):undefined}
          press={()=>setExpanded({...expanded,[day]:!open})}/>
        {open && <View style={{paddingLeft:8,borderLeftWidth:2,borderColor:"#0284C7",gap:4}}>
          {blocks.map(b=>b.kind==="visit" ? <VisitRow key={b.stops[0].id} block={b} op={op} day={day}/> :
            <View key={b.key} style={[ux.group,{flexDirection:"row", flexWrap:"wrap",justifyContent:"space-between",paddingVertical:8,backgroundColor:b.part.type.startsWith("REST")?"#E0F2FE":"#F5F7FA"}]}>
              <Text style={ux.bold}>{journeyLabels[b.part.type]}</Text>
              <Text style={ux.meta}>{timeRange(b.part.start,b.part.end)} · {journeyDuration(b.part.end-b.part.start)}</Text>
            </View>)}
        </View>}
      </View>;
    })}
  </>;
}
