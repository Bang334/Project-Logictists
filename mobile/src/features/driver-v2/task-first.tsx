import { Row, clock, shortHub, ux } from "./compact";
import { StyleSheet, Text, View } from "react-native";
import { Action, Card, styles } from "../../driver-readonly/ui";
import { displayTime, type AssignmentCard } from "../../driver-readonly/model";
import { StitchIcon } from "../../shared/components/StitchIcon";
import { driverTheme } from "../../shared/theme/driver-theme";
import { cargoHint, operationalRoute, type OperationalTask } from "./operational-task";
import type { createDriverHubAdapter } from "../hub-live/driver-adapter";

export type LiveDetail = Awaited<ReturnType<ReturnType<typeof createDriverHubAdapter>["detail"]>>;
type Stop = LiveDetail["stops"][number];
export function routeTitle(stops: Stop[]) {
  const visits = operationalRoute(stops).filter((s,i,route) => !s.locationId || s.locationId !== route[i-1]?.locationId);
  const names = visits.map(s => s.address ? shortHub(s.address) : "Điểm " + s.sequence);
  return (names.length > 3 ? [names[0], "…", names.at(-1)] : names).join(" → ");
}

export function TripFocus({ item, operation: op, route, open, detail }: {
  item: AssignmentCard; operation: OperationalTask; route: string; open(): void; detail(): void;
}) {
  const current = op.current;
  return <Card>
    <View style={ux.row}>
      <Text style={[styles.badge, styles.infoBadge]}>{op.actor === "WAREHOUSE" ? "Chờ kho xử lý" :
        item.tripStatus === "IN_PROGRESS" ? "Đã khởi hành" : op.sessionOpen ? "Đã mở phiên · Chưa khởi hành" : "Đã phân công"}</Text>
      <Text style={ux.bold}>{item.vehicle.plateNumber}</Text>
    </View>
    <Text numberOfLines={2} style={styles.heading}>{route || item.tripNumber}</Text>
    <Text style={styles.meta}>{op.completed}/{op.total} điểm đã hoàn tất</Text>
    <View style={taskStyle.track}><View style={{ backgroundColor: driverTheme.colors.primary, height: 6,
      width: `${100 * op.completed / Math.max(1, op.total)}%` }} /></View>
    <View style={taskStyle.focus}>
      {current && <View style={ux.row}><StitchIcon name="hub"/><View style={ux.flex}>
        <Text style={styles.meta}>Điểm hiện tại</Text><Text style={styles.heading}>#{current.sequence} · {shortHub(current.address)}</Text></View></View>}
      {current && !!current.tasks.length && <View style={ux.row}><StitchIcon name="parcel"/><View style={ux.flex}>
        <Text style={styles.meta}>Nhiệm vụ tại điểm</Text><Text style={ux.bold}>
        {current.status === "COMPLETED" && !current.pendingTasks.length
          ? "Đã xong " + current.tasks.length + " tác vụ" : cargoHint(current)}
      </Text></View></View>}
      <Text style={op.actor === "WAREHOUSE" ? taskStyle.wait : styles.body}>{op.phase === "NO_SESSION" ? "Cần kiểm tra phiên thực hiện" : op.missing}</Text>
      {op.scheduledDeparture && !op.readiness && <Text style={styles.meta}>Dự kiến rời kho · {clock(op.scheduledDeparture)}</Text>}
    </View>
    <Action primary label={op.sessionOpen || op.finishCandidate ? "Tiếp tục thực thi chuyến" : "Xem nhiệm vụ"} onPress={open} />
    <Row title="Chi tiết phân công" hint={displayTime(item.plannedStartTime)+" → "+clock(item.plannedEndTime)} label={"Xem " + item.tripNumber} press={detail} />
  </Card>;
}

export function CurrentWork({ op }: { op: OperationalTask }) {
  const { current, phase, actor, scheduledDeparture } = op;
  const depart = phase === "DEPART" || phase === "TOO_EARLY";
  const action = op.phase === "NO_SESSION" || op.phase === "ASSIGNMENT" ? op.missing : op.readiness?.action === "depart" ? "Đã đủ điều kiện xác nhận xe rời kho" :
    op.readiness?.action === "arrive" ? "Chỉ xác nhận khi xe đã đến đúng điểm và dừng an toàn" :
    op.readiness ? op.missing : depart && !op.gpsDeparture ? "Chờ kho xác nhận rời điểm " + current?.sequence :
    phase === "ARRIVE" ? "Báo nhân viên kho khi đến" :
    phase === "TRANSIT" ? "Di chuyển đến điểm kế tiếp" :
    phase === "NO_SESSION" ? "Kiểm tra phân công trước khi mở phiên" : op.missing;
  return <>
    <View style={ux.row}>
      <Text style={ux.flag}>{op.sessionOpen ? "Đã mở phiên" : "Chưa có phiên hoạt động"}{op.sessionOpen && !op.started && " · Chưa khởi hành"}</Text>
      <Text style={ux.meta}>{op.completed}/{op.total} điểm</Text>
    </View>
    {current && <View style={ux.row}>
      <StitchIcon name="hub" /><View style={ux.flex}>
        <Text style={ux.meta}>Điểm #{current.sequence}{current.arrivedAt ? " · Đã đến lúc " + clock(current.arrivedAt) : ""}</Text>
        <Text style={ux.bold}>{shortHub(current.address)}{current.tasks.length ? " · " + (current.status === "COMPLETED" && !current.pendingTasks.length
          ? "Đã xong " + current.tasks.length + " tác vụ" : cargoHint(current)) : ""}</Text>
      </View>
    </View>}
    <View style={[ux.line,ux.blue]}><StitchIcon name="clock" /><View style={ux.flex}>
      <Text style={ux.bold}>{action}</Text>
      {scheduledDeparture && !op.readiness && <Text style={ux.body}>Dự kiến rời kho · {displayTime(scheduledDeparture)}</Text>}
      {phase === "INCOMPLETE" ? <Text style={ux.meta}>Làm mới chuyến. Nếu vẫn bị chặn, liên hệ điều phối.</Text> :
        <Text style={ux.meta}>Phụ trách · {actor === "WAREHOUSE" ? "Nhân viên kho" : actor === "DRIVER" ? "Tài xế" : "Hệ thống"}</Text>}
    </View></View>
    {phase === "NO_SESSION" && op.partialVisit && <Text style={ux.body}>Chờ kho tiếp tục lượt ghé cho điểm {op.next?.sequence}.</Text>}
    {phase === "NO_SESSION" && !op.partialVisit && !op.gpsDeparture && current?.arrivedAt && !current.departedAt && current.status === "COMPLETED" && current.stopType !== "DEPOT_END" &&
      <Text style={ux.body}>Kho chưa xác nhận rời điểm {current.sequence}.</Text>}
    {phase === "TOO_EARLY" && <Text style={ux.meta}>Chờ đến giờ được phép rời kho.</Text>}
    {phase === "TRANSIT" && <Text style={ux.meta}>Chỉ thao tác khi đã dừng xe.</Text>}
  </>;
}

export const taskStyle = StyleSheet.create({
  wait: { ...driverTheme.type.meta, backgroundColor: "#FEF3C7", color: "#854D0E", padding: 8, borderRadius: 8 },
  focus: { paddingTop: 12, gap: 12, borderTopWidth: 1, borderColor: "#DBE5F0" },
  note: { ...driverTheme.type.meta, color: "#273A72", backgroundColor: "#F0F3FF", padding: 10, borderRadius: 10 },
  track: { backgroundColor: "#E4E8F5", borderRadius: 4, overflow: "hidden" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tile: { flexGrow: 1, flexBasis: 135, minWidth: 0 },
  visit: { gap: 8, paddingLeft: 12, borderLeftWidth: 2, borderColor: "#A5B9EC" },
});
