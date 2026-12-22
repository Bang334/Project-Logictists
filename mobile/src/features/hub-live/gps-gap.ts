import type { Permission } from "../driver-v2/gps/lifecycle";
import type { GpsSummary } from "../driver-v2/gps/sqlite";

type Stop = { sequence: number; locationId: string | null; status: string; arrivedAt: string | null; departedAt: string | null };
export function betweenHubs(stops: Stop[], respondedAt: string | null, offeredAt?: string) {
  const acceptedAt = respondedAt ?? offeredAt;
  const route = stops.filter(s => s.status !== "SKIPPED").sort((a,b) => a.sequence-b.sequence);
  const i = route.findIndex(s => !s.departedAt);
  const prev = route[i-1], next = route[i];
  if (!acceptedAt || !prev?.locationId || !prev.departedAt || !prev.arrivedAt || !next?.locationId ||
      prev.locationId === next.locationId || route.slice(i).some(s => s.arrivedAt || s.departedAt)) return;
  const departed = Date.parse(prev.departedAt);
  const start = Math.max(departed, Date.parse(acceptedAt));
  if (Date.parse(prev.arrivedAt) <= departed && Number.isFinite(start)) return start;
}

export function readGpsHealth(raw: unknown) {
  if (!raw || typeof raw !== "object") return;
  const {level, ageSec, asOf, lastMeasuredAt, alertId, version} = raw as Record<string, unknown>;
  if (typeof asOf !== "string" || !Number.isFinite(Date.parse(asOf))) return;
  if (level === "INACTIVE" || level === "UNKNOWN") return { disabled: true };
  if (level === "OK" || level === "WATCH") return { disabled: false };
  if ((level !== "WARNING" && level !== "HIGH") || typeof ageSec !== "number" ||
      !Number.isSafeInteger(ageSec) || ageSec < 0 ||
      (ageSec < (level === "HIGH" ? 600 : 300) && !(typeof alertId === "string" && alertId.trim() &&
        typeof version === "number" && Number.isSafeInteger(version) && version > 0)) ||
      (lastMeasuredAt !== null && (typeof lastMeasuredAt !== "string" || !(Date.parse(lastMeasuredAt) <= Date.parse(asOf))))) return;
  const subject = lastMeasuredAt === null ? "Chưa có vị trí trong chặng" : "Chưa có vị trí mới";
  return { disabled: false, high: level === "HIGH", message: subject + " · " + Math.floor(ageSec/60) + " phút theo máy chủ" };
}

export function deviceGap(start: number | undefined, now: number, s?: GpsSummary, remote?: string | null) {
  if (!start || !s || start > now) return;
  const times = [s.confirmed, remote ? Date.parse(remote) : null].filter((v): v is number => v != null);
  if (times.some(t => !Number.isFinite(t) || t > now)) return;
  const minutes = Math.floor((now - Math.max(start,...times))/60000);
  if (minutes >= 5) return "Trên máy · " + minutes + " phút chưa thấy mẫu mới được xác nhận";
}

export function guidance(expired: boolean, permission: Permission | undefined, pending: number, running: boolean) {
  if (expired) return "Kiểm tra phiên thực hiện đã hết hạn.";
  if (permission === "SERVICES_DISABLED") return "Bật dịch vụ vị trí của điện thoại.";
  if (permission && permission !== "FOREGROUND" && permission !== "BACKGROUND") return "Kiểm tra quyền vị trí của Driver.";
  if (pending) return "Có mẫu chờ gửi. Kiểm tra kết nối mạng.";
  if (!running) return "Kiểm tra chế độ thu GPS và quyền chạy nền.";
  return "Xe đứng yên có thể chưa phát sinh mẫu mới. Kiểm tra tín hiệu và kết nối.";
}
