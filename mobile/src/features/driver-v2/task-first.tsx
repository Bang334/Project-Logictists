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
  const names = visits.map(s => s.address ?? "Điểm " + s.sequence);
  return (names.length > 3 ? [names[0], "…", names.at(-1)] : names).join(" → ");
}

export function TripFocus({ item, operation: op, route, open, detail }: {
  item: AssignmentCard; operation: OperationalTask; route: string; open(): void; detail(): void;
}) {
  const current = op.current;
  return <Card>
    <Text style={[styles.badge, styles.infoBadge]}>{item.tripStatus === "IN_PROGRESS" ? "Đã khởi hành" :
      op.sessionOpen ? "Đã mở phiên · Chưa khởi hành" : "Đã nhận chuyến"}</Text>
    <Text style={styles.heading}>{route || item.tripNumber}</Text>
    <Text style={styles.meta}>{item.vehicle.plateNumber} · {displayTime(item.plannedStartTime)} → {displayTime(item.plannedEndTime)}</Text>
    <View style={taskStyle.focus}>
      {current && <Text style={styles.heading}>#{current.sequence} · {current.address}</Text>}
      <Text style={styles.body}>{op.missing}</Text>
      {op.earliestDeparture && <Text style={styles.meta}>Rời sớm nhất · {displayTime(op.earliestDeparture)}</Text>}
      {op.next && <Text style={styles.meta}>Tiếp theo · #{op.next.sequence} · {cargoHint(op.next) || op.next.address}</Text>}
    </View>
    <Text style={styles.meta}>{op.completed}/{op.total} điểm đã hoàn tất</Text>
    <View style={taskStyle.track}><View style={{ backgroundColor: driverTheme.colors.primary, height: 6,
      width: `${100 * op.completed / Math.max(1, op.total)}%` }} /></View>
    <Action primary label={op.sessionOpen || op.finishCandidate ? "Tiếp tục thực thi chuyến" : "Xem nhiệm vụ"} onPress={open} />
    <Action label={"Xem " + item.tripNumber} displayLabel="Chi tiết phân công" onPress={detail} />
  </Card>;
}

export function CurrentWork({ op }: { op: OperationalTask }) {
  const { current, phase, actor, earliestDeparture } = op;
  const depart = phase === "DEPART" || phase === "TOO_EARLY";
  const action = depart ? "Chờ kho xác nhận rời điểm " + current?.sequence :
    phase === "ARRIVE" ? "Báo nhân viên kho khi đến điểm" :
    phase === "HANDOVER" ? "Đối chiếu kiện với nhân viên kho" :
    phase === "TRANSIT" ? "Di chuyển đến điểm kế tiếp. Chỉ dùng điện thoại khi đã dừng xe." :
    phase === "NO_SESSION" ? "Kiểm tra phân công trước khi mở phiên" : op.missing;
  return <>
    <Text style={styles.meta}>{op.sessionOpen ? "Đã mở phiên" : "Chưa mở phiên"}{op.sessionOpen && !op.started && " · Chưa khởi hành"} · {op.completed}/{op.total} điểm hoàn tất</Text>
    {current && <View style={taskStyle.focus}>
      <Text style={styles.meta}>Điểm đang xử lý · #{current.sequence}</Text>
      <Text style={styles.heading}>{current.address ?? "Chưa có địa chỉ"}</Text>
      {!!current.tasks.length && <Text style={styles.body}>{cargoHint(current)}{current.pendingTasks.length ? " · Còn " + current.pendingTasks.length + " tác vụ" : ""}</Text>}
    </View>}
    <View style={styles.row}><StitchIcon name="arrow" /><Text style={[styles.heading, {flex: 1}]}>{action}</Text></View>
    <Text style={styles.body}>Phụ trách · {actor === "WAREHOUSE" ? "Nhân viên kho" : actor === "DRIVER" ? "Tài xế" : "Hệ thống"}</Text>
    {action !== op.missing && !depart && <Text style={styles.meta}>{op.missing}</Text>}
    {earliestDeparture && <Text style={styles.meta}>Mốc rời sớm nhất · {displayTime(earliestDeparture)}</Text>}
    {depart && <Text style={taskStyle.note}>Thiếu xác nhận trên hệ thống. Giữ xe tại vị trí theo hướng dẫn của kho.</Text>}
  </>;
}

export const taskStyle = StyleSheet.create({
  focus: { padding: 12, gap: 5, backgroundColor: "#E6F2FF", borderRadius: 12, borderWidth: 1, borderColor: "#AFD4FC" },
  note: { ...driverTheme.type.meta, color: "#273A72", backgroundColor: "#F0F3FF", padding: 10, borderRadius: 10 },
  track: { backgroundColor: "#E4E8F5", borderRadius: 4, overflow: "hidden" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tile: { flexGrow: 1, flexBasis: 135, minWidth: 0 },
  visit: { gap: 8, paddingLeft: 12, borderLeftWidth: 2, borderColor: "#A5B9EC" },
});
