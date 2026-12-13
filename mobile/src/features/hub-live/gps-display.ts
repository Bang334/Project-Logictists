import { evaluateFreshness } from "../driver-v2/gps/lifecycle";
import type { GpsSummary } from "../driver-v2/gps/sqlite";

export type CollectorStatus = "OFF" | "FOREGROUND" | "BACKGROUND";
const labels = { OFF: "Đang tắt thu GPS", FOREGROUND: "Đang thu GPS khi mở chuyến", BACKGROUND: "Đang thu GPS nền" };

export function gpsDisplay(collector: CollectorStatus, snapshot: GpsSummary | undefined,
  position: { measuredAt: string; receivedAt?: string; freshness: string } | null | undefined, now: number) {
  const valid = (ms: number) => Number.isFinite(new Date(ms).getTime()) && ms > 0 && ms <= now;
  const describe = (ms:number, stale = false) => !valid(ms) ? "Giờ đo không hợp lệ" :
    new Date(ms).toLocaleString("vi-VN") + (stale || evaluateFreshness(ms, now) !== "FRESH" ? " · Dữ liệu cũ" : " · Mới");
  const fromServer = !!position?.receivedAt && (snapshot?.received == null || Date.parse(position.receivedAt) >= snapshot.received);
  const received = fromServer ? Date.parse(position.receivedAt!) : snapshot?.received;
  const remote = position && Date.parse(position.measuredAt);
  const ack = snapshot?.confirmed;
  return {
    collector: labels[collector],
    received: received == null ? "Chưa xác minh" : !valid(received) ? "Giờ nhận không hợp lệ" :
      new Date(received).toLocaleString("vi-VN") + (fromServer ? "" : " · Theo biên nhận trên máy"),
    ack: snapshot?.received == null ? "Chưa xác minh" : "Có biên nhận · Chưa xác minh giờ lưu",
    local: !snapshot ? "Chưa đọc được" : snapshot.measured == null ? "Chưa có mẫu" : describe(snapshot.measured),
    server: remote != null && (ack == null || remote >= ack) ? describe(remote, position?.freshness !== "FRESH") :
      ack != null ? describe(ack) + " (biên nhận trên máy)" : position === null ? "Chưa có mẫu" : "Chưa kiểm tra được",
    queue: snapshot ? snapshot.pending + " mẫu GPS chờ gửi · " + snapshot.rejected + " mẫu bị từ chối" : "Chưa rõ hàng đợi GPS",
  };
}
