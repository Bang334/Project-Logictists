import type { AssignmentDetail, AssignmentList } from "../contracts";

export const driverTimeZone = "Asia/Ho_Chi_Minh";
const assignmentLabels = new Map([
  ["ASSIGNED", "Chưa có hiệu lực"],
  ["ACCEPTED", "Đã phân công"],
  ["COMPLETED", "Đã hoàn thành"],
  ["REJECTED", "Đã từ chối"],
]);
const tripLabels = new Map([
  ["DISPATCHED", "Đã điều phối"],
  ["IN_PROGRESS", "Đang thực hiện"],
  ["COMPLETED", "Đã hoàn thành"],
]);
const stopTypeLabels = new Map([
  ["PICKUP", "Nhận hàng"],
  ["DELIVERY", "Giao hàng"],
  ["DEPOT_START", "Kho xuất phát"],
  ["DEPOT_END", "Kho kết thúc"],
]);
const stopStatusLabels = new Map([
  ["PENDING", "Chờ thực hiện"],
  ["ARRIVED", "Đã đến điểm"],
  ["COMPLETED", "Hoàn thành"],
  ["SKIPPED", "Đã bỏ qua"],
]);

export function assignmentStatusLabel(status: string) {
  return assignmentLabels.get(status) ?? "Chưa rõ trạng thái phân công";
}

export function tripStatusLabel(status: string) {
  return tripLabels.get(status) ?? "Chưa rõ trạng thái chuyến";
}

export function stopTypeLabel(type: string) {
  return stopTypeLabels.get(type) ?? "Điểm dừng";
}

export function stopStatusLabel(status?: string) {
  return stopStatusLabels.get(status ?? "") ?? "Chưa rõ trạng thái";
}

type Assignment = AssignmentList["data"][number];

export function assignmentCard(item: Assignment) {
  return {
    assignmentId: item.id,
    assignmentStatus: item.status,
    startTime: item.startTime,
    endTime: item.endTime,
    tripId: item.trip.id,
    tripStatus: item.trip.status,
    tripNumber: item.trip.tripNumber,
    plannedStartTime: item.trip.plannedStartTime,
    plannedEndTime: item.trip.plannedEndTime,
    vehicle: item.trip.vehicle,
    start: item.trip.start,
    end: item.trip.end,
  };
}
export type AssignmentCard = ReturnType<typeof assignmentCard>;

export function assignmentOverview(detail: AssignmentDetail & { operation?: import("../features/driver-v2/operational-task").OperationalTask }) {
  const { trip } = detail;
  const stops = trip.stops.map(({ id, tasks, ...stop }) => ({
    ...stop,
    stopId: id,
    tasks: tasks.map(({ id: taskId, package: parcel, order, ...task }) => ({
      ...task,
      taskId,
      packageId: parcel?.id ?? null,
      packageCode: parcel?.packageCode ?? null,
      packageStatus: parcel?.status,
      orderId: order?.id ?? null,
      orderNumber: order?.orderNumber ?? null,
    })),
  })).sort((left, right) => left.sequence - right.sequence);
  return {
    assignmentId: detail.id,
    assignmentStatus: detail.status,
    assignmentVersion: detail.version,
    tripId: trip.id,
    tripStatus: trip.status,
    tripVersion: trip.version,
    tripNumber: trip.tripNumber,
    vehicle: trip.vehicle,
    plannedStartTime: trip.plannedStartTime,
    plannedEndTime: trip.plannedEndTime,
    actualStartTime: trip.actualStartTime,
    actualEndTime: trip.actualEndTime,
    stops,
    operation: detail.operation,
    completedStopCount: detail.operation?.completed ?? stops.filter((stop) => stop.status === "COMPLETED").length,
    unknownStopCount: stops.filter((stop) => !stop.status).length,
  };
}

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: driverTimeZone, year: "numeric", month: "2-digit", day: "2-digit",
});
const dateTimeFormat = new Intl.DateTimeFormat("vi-VN", {
  timeZone: driverTimeZone, dateStyle: "short", timeStyle: "short",
});

export function driverDay(date: Date) {
  const parts = dayFormat.formatToParts(date);
  return ["year", "month", "day"].map((part) => parts.find(({ type }) => type === part)?.value).join("-");
}

export function groupByVietnamDay<T>(items: readonly T[], timestamp: (item: T) => string | null | undefined) {
  const groups = new Map<string | null, T[]>();
  for (const item of items) {
    const at = timestamp(item);
    const time = at ? Date.parse(at) : NaN;
    const day = Number.isFinite(time) ? driverDay(new Date(time)) : null;
    const group = groups.get(day);
    if (group) group.push(item);
    else groups.set(day, [item]);
  }
  return [...groups];
}

export function shiftDriverDay(day: string, days: number) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function assignmentOnDay(item: AssignmentCard, day: string) {
  const start = Date.parse(item.startTime);
  const end = Date.parse(item.endTime);
  const from = Date.parse(day + "T00:00:00+07:00");
  const to = Date.parse(shiftDriverDay(day, 1) + "T00:00:00+07:00");
  return start < to && end >= start && (end > from || (end === start && start >= from));
}

export function driverHighlights(items: readonly AssignmentCard[], now: number) {
  const active = items.filter(item => item.tripStatus === "IN_PROGRESS" && item.assignmentStatus === "ACCEPTED");
  const upcoming = items.filter(item => item.tripStatus === "DISPATCHED" && item.assignmentStatus !== "REJECTED" &&
    Date.parse(item.plannedStartTime) >= now)
    .sort((a, b) => Date.parse(a.plannedStartTime) - Date.parse(b.plannedStartTime) ||
      a.tripId.localeCompare(b.tripId))[0];
  return { active, upcoming };
}

export function displayDay(day: string) {
  const [year, month, date] = day.split("-");
  return date + "/" + month + "/" + year;
}

export function displayTime(value: string) {
  return dateTimeFormat.format(new Date(value));
}
