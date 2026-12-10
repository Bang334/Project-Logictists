import { open, type Entry, type Fingerprint } from "./envelope";

const labels = {
  PENDING: "Chờ gửi", RETRY_WAIT: "Chờ gửi lại", CONFIRMED: "Đã xác nhận",
  AUTH_PAUSED: "Phiên hoặc quyền cần đối chiếu", CONFLICT: "Cần xử lý xung đột",
  QUARANTINED: "Không còn quyền hoặc dữ liệu không hợp lệ", REJECTED: "Lệnh bị từ chối",
} as const;

export async function queueProjection(entries: readonly Entry[], digest: Fingerprint) {
  const ordered = entries.slice().sort((a, b) => a.sequence - b.sequence);
  const items = await Promise.all(ordered.map(async entry => {
    try {
      const command = await open(entry.command, digest);
      const uncertain = !["CONFIRMED", "CONFLICT", "REJECTED"].includes(entry.status) && entry.transmission === "SENT_UNCERTAIN";
      return {
        sequence: entry.sequence, label: labels[entry.status], uncertain,
        type: command.type, stopId: command.stopId,
        taskId: "taskId" in command ? command.taskId : undefined,
        packageId: "packageId" in command ? command.packageId : undefined,
        status: entry.status, issue: entry.issue,
        retryAt: entry.retryAt, confirmedAt: entry.confirmedAt,
      };
    } catch {
      return { sequence: entry.sequence, label: "Dữ liệu cục bộ không hợp lệ",
        status: "QUARANTINED" as const, uncertain: entry.transmission === "SENT_UNCERTAIN" };
    }
  }));
  return {
    items,
    pending: items.filter(item => item.status === "PENDING" || item.status === "RETRY_WAIT").length,
    uncertain: items.filter(item => item.uncertain).length,
    conflicts: items.filter(item => item.status === "CONFLICT").length,
    lastConfirmedAt: entries.reduce<number | undefined>((latest, entry) => entry.status === "CONFIRMED" &&
      entry.confirmedAt !== undefined && (latest === undefined || entry.confirmedAt > latest) ? entry.confirmedAt : latest, undefined),
  };
}
