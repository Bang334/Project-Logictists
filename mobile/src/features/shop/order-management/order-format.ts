import { validDate } from "../read-model";
import type { Timing } from "../read-model";

export const orderNumber = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 3 });
const date = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh", dateStyle: "short", timeStyle: "short",
});
export function formatOrderTime(value?: string) {
  return validDate(value) ? date.format(new Date(value)) : undefined;
}

export function orderTimingLabel(timing?: Timing) {
  if (!timing) return undefined;
  const at = formatOrderTime(timing.source === "ACTUAL" ? timing.event.at : timing.at);
  if (!at) return undefined;
  switch (timing.source) {
    case "PLANNED": return "ETA theo kế hoạch · " + at;
    case "PREDICTED": return "ETA dự báo · " + at + (timing.freshness.state === "STALE" ? " · Dữ liệu cũ" : "");
    case "ACTUAL": return "Mốc thực tế · " + at;
    case "DEADLINE": return "Hạn cam kết · " + at;
  }
}
