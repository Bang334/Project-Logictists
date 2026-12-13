import { evaluateFreshness } from "../driver-v2/gps/lifecycle";
import type { GpsSummary } from "../driver-v2/gps/sqlite";

export type CollectorStatus = "OFF" | "FOREGROUND" | "BACKGROUND";
const labels = { OFF: "Đang tắt thu GPS", FOREGROUND: "Đang thu GPS khi mở chuyến", BACKGROUND: "Đang thu GPS nền" };

export function gpsDisplay(collector: CollectorStatus, snapshot: GpsSummary | undefined,
  position: { measuredAt: string; freshness: string } | null | undefined, now: number) {
  const describe = (time: number, stale = false) => new Date(time).toLocaleString("vi-VN") +
    (stale || evaluateFreshness(time, now) !== "FRESH" ? " · Dữ liệu cũ hoặc giờ đo không hợp lệ" : " · Mới");
  const remote = position && Date.parse(position.measuredAt);
  const ack = snapshot?.confirmed;
  return {
    collector: labels[collector],
    local: !snapshot ? "Chưa đọc được" : snapshot.measured == null ? "Chưa có mẫu" : describe(snapshot.measured),
    server: remote != null && (ack == null || remote >= ack) ? describe(remote, position?.freshness !== "FRESH") :
      ack != null ? describe(ack) + " (biên nhận trên máy)" : position === null ? "Chưa có mẫu" : "Chưa kiểm tra được",
    queue: snapshot ? snapshot.pending + " mẫu GPS chờ gửi · " + snapshot.rejected + " mẫu bị từ chối" : "Chưa rõ hàng đợi GPS",
  };
}
