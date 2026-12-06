import type { ScheduleDemoStop } from '../types/scheduleDemo';

export const DEMO_DAY_SECONDS = 86_400;
export const DEMO_HOUR_SECONDS = 3_600;

export function clockTime(seconds: number): string {
  const inDay = ((seconds % DEMO_DAY_SECONDS) + DEMO_DAY_SECONDS) % DEMO_DAY_SECONDS;
  const minutes = Math.floor(inDay / 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export function dayNumber(seconds: number): number {
  return 1 + Math.floor(Math.max(0, seconds) / DEMO_DAY_SECONDS);
}

export function endDayNumber(startSec: number, endSec: number): number {
  return dayNumber(Math.max(startSec, endSec - 1));
}

export function formatDayClock(seconds: number): string {
  return `Ngày ${dayNumber(seconds)} · ${clockTime(seconds)}`;
}

export function formatStopWindow(atSec: number, finishedSec: number): string {
  const startDay = dayNumber(atSec);
  const finishDay = finishedSec > atSec ? endDayNumber(atSec, finishedSec) : startDay;
  if (startDay === finishDay) {
    return `${formatDayClock(atSec)} – ${clockTime(finishedSec)}`;
  }
  return `${formatDayClock(atSec)} → ${formatDayClock(finishedSec)}`;
}

export function formatDuration(seconds: number, compact = false): string {
  const totalMinutes = Math.max(0, Math.round(Math.abs(seconds) / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return compact ? `${minutes}p` : `${minutes} phút`;
  }
  if (minutes === 0) {
    return compact ? `${hours}g` : `${hours} giờ`;
  }
  return `${hours}g ${minutes}p`;
}

export function formatVnd(amount: number): string {
  return `${Math.round(amount).toLocaleString('vi-VN')} đ`;
}

export function shortLocation(name: string): string {
  const trimmed = name.trim();
  const dashIndex = trimmed.indexOf(' — ');
  return dashIndex > 0 ? trimmed.slice(0, dashIndex).trim() : trimmed;
}

export function stopActionLabel(
  stop: Pick<ScheduleDemoStop, 'stop_type' | 'transfer_role'>,
  short = false,
): string {
  if (stop.transfer_role === 'HANDOFF_OUT') return 'Giao kho TC';
  if (stop.transfer_role === 'HANDOFF_IN') return 'Nhận kho TC';
  if (short) return stop.stop_type === 'PICKUP' ? 'Lấy' : 'Giao';
  return stop.stop_type === 'PICKUP' ? 'Lấy hàng' : 'Giao hàng';
}

export function stopToneClass(
  stop: Pick<ScheduleDemoStop, 'stop_type' | 'transfer_role'>,
): string {
  if (stop.transfer_role) return 'is-transfer';
  return `is-${stop.stop_type.toLowerCase()}`;
}

export function stopLookupKey(
  stop: Pick<ScheduleDemoStop, 'order_id' | 'stop_type' | 'transfer_role'>,
): string {
  return `${stop.order_id}:${stop.stop_type}:${stop.transfer_role ?? 'DIRECT'}`;
}

export function sortScheduleDemoStops<
  T extends Pick<ScheduleDemoStop, 'at_sec' | 'finished_sec' | 'stop_type'>,
>(stops: readonly T[]): T[] {
  return [...stops].sort(
    (a, b) =>
      a.at_sec - b.at_sec ||
      a.finished_sec - b.finished_sec ||
      (a.stop_type === 'PICKUP' ? -1 : 1),
  );
}
