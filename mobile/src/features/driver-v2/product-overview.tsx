import { VisitTimeline } from "./visit-timeline";
import type { LiveDetail } from "./task-first";
import { taskHint } from "./operational-task";
import { useState, type ReactNode } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from "react-native";
import type { AssignmentDetail } from "../../contracts";
import { assignmentOverview, displayDay, displayTime, groupByVietnamDay, stopStatusLabel, stopTypeLabel } from "../../driver-readonly/model";
import { Action, Card, StatusLabels, styles as ui } from "../../driver-readonly/ui";
import { ScreenMessage } from "../../shared/components/ScreenMessage";
import { compactReference } from "../../shared/format-reference";
import { driverTheme } from "../../shared/theme/driver-theme";
import { DriverActionBar, DriverEntry, DriverHeader, DriverSection } from "./product-ui";
import { StitchIcon, type StitchIconName } from "../../shared/components/StitchIcon";
import { journeyByDay, journeyDuration, journeyLabels, type PublishedJourney } from "./journey-schedule";

const { colors, spacing, radius, type } = driverTheme;
const journeyClock = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const journeyClockPrecise = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const journeyTones: Record<keyof typeof journeyLabels, { icon: StitchIconName; ink: string; surface: string }> = {
  DRIVE: { icon: "truck", ink: colors.info, surface: colors.infoSurface },
  WAIT: { icon: "clock", ink: colors.warning, surface: colors.warningSurface },
  SERVICE: { icon: "hub", ink: colors.success, surface: colors.successSurface },
  REST_CONTINUOUS: { icon: "clock", ink: colors.primary, surface: colors.neutralSurface },
  REST_DAILY: { icon: "clock", ink: colors.text, surface: colors.neutralSurface },
};

export function ProductTripOverview({ detail, loading, error, onBack, onRetry, onExecution, onPlan, onMap, response, journey }: {
  detail: (AssignmentDetail & { liveStops?: LiveDetail["stops"] }) | null; loading: boolean; error?: string | null; onBack: () => void; onRetry: () => void;
  onExecution?: () => void; onPlan: () => void; onMap: () => void; response?: ReactNode;
  journey?: PublishedJourney | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const trip = detail && assignmentOverview(detail);
  const operation = trip?.operation;
  const total = operation?.total ?? trip?.stops.length ?? 0;
  const activeStop = trip?.stops.find(stop => stop.stopId === operation?.current?.id);
  const mayOpenTools = trip?.assignmentStatus !== "REJECTED";
  const executionLabel = trip?.tripStatus === "COMPLETED" ? "Xem thực thi chuyến" : "Mở màn thực thi";

  return <View style={ui.screen}>
    <DriverHeader title="Chi tiết chuyến" reference={trip?.tripNumber} backLabel="Về danh sách" onBack={onBack} />
    <ScrollView style={ui.screen} contentContainerStyle={ui.content} keyboardShouldPersistTaps="handled">
      {loading && <ActivityIndicator accessibilityLabel="Đang tải chi tiết" color={colors.primary} />}
      {error && <ScreenMessage message={error} />}
      {!trip && !loading && <Action label="Thử tải lại" onPress={onRetry} />}
      {trip && <>
        <Card>
          <StatusLabels assignmentStatus={trip.assignmentStatus} tripStatus={trip.tripStatus} />
          <Text style={ui.heading}>{trip.vehicle.plateNumber}</Text>
          <Text style={ui.meta}>{trip.vehicle.model}</Text>
          <Text style={ui.meta}>Dự kiến · {displayTime(trip.plannedStartTime)} → {displayTime(trip.plannedEndTime)}</Text>
          {trip.actualStartTime && <Text style={ui.meta}>Bắt đầu thực tế · {displayTime(trip.actualStartTime)}</Text>}
          {trip.actualEndTime && <Text style={ui.meta}>Kết thúc thực tế · {displayTime(trip.actualEndTime)}</Text>}
          <View style={styles.progressTitle}>
            <Text style={ui.body}>Tiến độ hành trình</Text>
            <Text style={styles.progressValue}>{trip.completedStopCount}/{total} điểm</Text>
          </View>
          {total > 0 && <View accessibilityRole="progressbar"
            accessibilityLabel="Điểm đã hoàn thành" accessibilityValue={{ min: 0, max: total, now: trip.completedStopCount }}
            style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${trip.completedStopCount / total * 100}%` }]} />
          </View>}
          {trip.unknownStopCount > 0 && <Text style={ui.meta}>Có điểm chưa rõ trạng thái.</Text>}
        </Card>
        {response}
        {activeStop && <DriverSection title="Điểm cần xử lý">
          <View style={styles.stop}>
            <Text style={styles.sequence}>{activeStop.sequence}</Text>
            <View style={styles.stopText}>
              <Text style={ui.heading}>{activeStop.address}</Text>
              <Text style={ui.meta}>{stopTypeLabel(activeStop.stopType)} · {operation && taskHint(operation)}</Text>
              {operation?.scheduledDeparture && !operation.readiness ? <Text style={ui.meta}>Dự kiến rời kho {displayTime(operation.scheduledDeparture)}</Text> : !activeStop.actualArrivalTime && activeStop.plannedArrivalTime && <Text style={ui.meta}>Dự kiến {displayTime(activeStop.plannedArrivalTime)}</Text>}
            </View>
          </View>
        </DriverSection>}
        {mayOpenTools && <View style={styles.plan}>
          <View style={styles.planHeading}>
            <StitchIcon name="parcel" size={29} color={colors.infoSurface} />
            <Text style={styles.planTitle}>Sơ đồ xếp hàng 3D</Text>
          </View>
          <Text style={styles.planBody}>Mở phương án xếp hàng đã công bố theo từng điểm dừng.</Text>
          <Action label="Kế hoạch xếp hàng" displayLabel="Mở sơ đồ xếp hàng 3D" onPress={onPlan} />
        </View>}
        <DriverSection title="Hành trình">
          {mayOpenTools && <DriverEntry title="Bản đồ chuyến" detail="Tuyến và vị trí đã xác nhận" icon="map" onPress={onMap} />}
          <DriverEntry title={expanded ? "Thu gọn điểm dừng và mã chuyến" : "Xem điểm dừng và mã chuyến"}
            detail={trip.stops.length + " điểm dừng"} icon="orders" onPress={() => setExpanded(current => !current)} />
          {expanded && <View style={styles.details}>
            <Text selectable style={ui.meta}>Mã chuyến đầy đủ {trip.tripNumber}</Text>
            <Text style={ui.meta}>Chuyến v{trip.tripVersion} · Phân công v{trip.assignmentVersion}</Text>
            {detail?.liveStops && operation && mayOpenTools ? <>
              <VisitTimeline stops={detail.liveStops} journey={journey} op={operation} />
              <Action label="Tải lại hành trình" onPress={onRetry} />
            </> : <>
            {mayOpenTools && <>
              {journey ? <JourneyCard key={journey.id + ":" + journey.revision + ":" + journey.sourceTripVersion} journey={journey} />
                : <Text accessibilityLiveRegion="polite" style={ui.meta}>{journey === undefined
                  ? "Đang tải lịch đã công bố…" : "Chưa có lịch hành trình đã công bố để hiển thị."}</Text>}
              <Action label="Tải lại hành trình" onPress={onRetry} />
            </>}
            <Text accessibilityRole="header" style={ui.heading}>Điểm dừng · Dự kiến và thực tế</Text>
            {groupByVietnamDay(trip.stops, stop => stop.plannedArrivalTime ?? stop.plannedDepartureTime ??
              stop.actualArrivalTime ?? stop.actualDepartureTime).map(([day, stops]) => <View key={day ?? "undated"}>
              <Text accessibilityRole="header" style={ui.heading}>{day ? displayDay(day) : "Điểm chưa có ngày"}</Text>
              {stops.map(stop => <View style={styles.stop} key={stop.stopId}>
              <Text style={styles.sequence}>{stop.sequence}</Text>
              <View style={styles.stopText}>
                <Text style={ui.body}>{stop.address}</Text>
                <Text style={ui.meta}>{stopTypeLabel(stop.stopType)} · {stopStatusLabel(stop.status)}</Text>
                {stop.plannedArrivalTime && <Text style={ui.meta}>Đến dự kiến · {displayTime(stop.plannedArrivalTime)}</Text>}
                {stop.plannedDepartureTime && <Text style={ui.meta}>Rời dự kiến · {displayTime(stop.plannedDepartureTime)}</Text>}
                {stop.actualArrivalTime && <Text style={ui.meta}>Đến thực tế · {displayTime(stop.actualArrivalTime)}</Text>}
                {stop.actualDepartureTime && <Text style={ui.meta}>Rời thực tế · {displayTime(stop.actualDepartureTime)}</Text>}
                {stop.tasks.map(task => <View key={task.taskId}>
                  <Text style={ui.body} accessibilityLabel={task.packageCode ?? undefined}>
                    {task.action === "LOAD" ? "Xếp" : "Dỡ"} · {task.packageCode ? compactReference(task.packageCode) : "Chưa có mã kiện"}
                  </Text>
                  {task.orderNumber && <Text accessibilityLabel={task.orderNumber} style={ui.meta}>Đơn {compactReference(task.orderNumber)}</Text>}
                  <Text style={ui.meta}>Dự kiến {task.plannedQuantity} · Thực tế {task.actualQuantity ?? "Chưa ghi nhận"}</Text>
                </View>)}
              </View>
              </View>)}
            </View>)}
            </>}
          </View>}
        </DriverSection>
      </>}
    </ScrollView>
    {trip && onExecution && <DriverActionBar>
      <Action label={executionLabel} onPress={onExecution} primary />
    </DriverActionBar>}
  </View>;
}

function JourneyCard({ journey }: { journey: PublishedJourney }) {
  const total = journey.segments.reduce((sum, segment) => sum + segment.end - segment.start, 0);
  return <Card>
    <Text accessibilityRole="header" style={ui.heading}>Lịch hành trình dự kiến</Text>
    <Text style={ui.meta}>Bản kế hoạch {journey.revision} · {journeyDuration(total)} · UTC+7</Text>
    {journeyByDay(journey.segments).map(([day, segments], dayIndex) => <View key={day} style={styles.stopText}>
      <Text accessibilityRole="header" style={ui.heading}>Ngày {dayIndex + 1} · {displayDay(day)}</Text>
      {segments.map((segment, index) => {
        const tone = journeyTones[segment.type];
        const clock = segment.start % 60_000 || segment.end % 60_000 ? journeyClockPrecise : journeyClock;
        const endTime = clock.format(segment.end);
        const nextDay = endTime === "00:00" || endTime === "00:00:00";
        return <View key={segment.sequence} style={styles.journeyRow}>
          <View style={styles.journeyRail}>
            {index > 0 && <View style={styles.journeyLineBefore} />}
            {index < segments.length - 1 && <View style={styles.journeyLineAfter} />}
            <View style={[styles.journeyIcon, { backgroundColor: tone.surface }]}>
              <StitchIcon name={tone.icon} size={15} color={tone.ink} />
            </View>
          </View>
          <View style={[styles.journeySegment, { backgroundColor: tone.surface }]}>
            <Text style={[ui.body, { color: tone.ink }]}>{journeyLabels[segment.type]}
              {segment.stopSequence ? " · Điểm " + segment.stopSequence : ""}
            </Text>
            <Text style={ui.meta}>{clock.format(segment.start)} → {endTime}{nextDay ? " (+1 ngày)" : ""}
              {" · "}{journeyDuration(segment.end - segment.start)}
            </Text>
          </View>
        </View>;
      })}
    </View>)}
  </Card>;
}

const styles = StyleSheet.create({
  plan: { backgroundColor: colors.primary, borderRadius: radius.card, padding: spacing.md, gap: spacing.sm },
  planHeading: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  planTitle: { ...type.heading, flex: 1, color: colors.surface },
  planBody: { ...type.meta, color: colors.infoSurface },
  progressTitle: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: spacing.xs },
  progressValue: { ...type.meta, color: colors.primary, fontWeight: "700" },
  progressTrack: { backgroundColor: colors.infoSurface, borderRadius: radius.pill, height: 7 },
  progressFill: { backgroundColor: colors.focus, borderRadius: radius.pill, height: 7 },
  details: { padding: spacing.md, gap: spacing.sm },
  journeyRow: { flexDirection: "row", gap: spacing.xs },
  journeyRail: { width: 27, alignItems: "center", paddingTop: spacing.xs },
  journeyLineBefore: { position: "absolute", top: -spacing.xs, height: 15, width: 2, backgroundColor: colors.border },
  journeyLineAfter: { position: "absolute", top: 18, bottom: -spacing.xs, width: 2, backgroundColor: colors.border },
  journeyIcon: { width: 27, height: 27, borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
  journeySegment: { flex: 1, minWidth: 0, borderRadius: radius.control, padding: spacing.xs, gap: 2 },
  stop: { flexDirection: "row", gap: spacing.sm, padding: spacing.sm },
  stopText: { flex: 1, minWidth: 0, gap: spacing.xs },
  sequence: { ...type.strong, color: colors.primary, backgroundColor: colors.infoSurface,
    borderRadius: radius.control, alignSelf: "flex-start", padding: spacing.xs },
});
