import { driverDay } from "../../driver-readonly/model";
import { choices, ensure, integer, list, object, text, time } from "../hub-live/checks";

export const journeyLabels = {
  DRIVE: "Lái xe", WAIT: "Chờ", SERVICE: "Phục vụ tại điểm",
  REST_CONTINUOUS: "Nghỉ giữa chặng", REST_DAILY: "Nghỉ theo giới hạn ngày",
} as const;
const kinds = ["DRIVE", "WAIT", "SERVICE", "REST_CONTINUOUS", "REST_DAILY"] as const;
const dayMs = 86_400_000;
const offsetMs = 7 * 3_600_000;

type Segment = {
  sequence: number;
  type: typeof kinds[number];
  legAfterSequence: number;
  stopSequence?: number;
  start: number;
  end: number;
};

export function projectPublishedJourney(value: unknown, trip: { id: string; version: number; stops: readonly { sequence: number }[] }) {
  try {
    const envelope = object(value);
    ensure(envelope.tripId === trip.id, "WRONG_JOURNEY_SCOPE");
    if (envelope.plan == null) return null;
    const plan = object(envelope.plan);
    const id = text(plan.id), revision = integer(plan.revision, 1);
    const source = integer(plan.sourceTripVersion, 1);
    ensure(source < trip.version, "WRONG_JOURNEY_VERSION");
    if (plan.schedule == null) return null;
    const raw = object(plan.schedule);
    ensure(raw.timelineRevision === 2, "UNSUPPORTED_JOURNEY_VERSION");
    const stops = new Set(trip.stops.map(stop => stop.sequence));
    const readInterval = (row: Record<string, unknown>) => {
      const start = Date.parse(time(row.startAt)), end = Date.parse(time(row.endAt));
      ensure(end - start === integer(row.durationSec, 1) * 1000, "INVALID_JOURNEY_DURATION");
      const legAfterSequence = integer(row.legAfterSequence);
      ensure(legAfterSequence === 0 || stops.has(legAfterSequence), "INVALID_JOURNEY_LEG");
      return { start, end, legAfterSequence };
    };
    let previousEnd: number | undefined;
    const rests = new Set<string>();
    const segments: Segment[] = list(raw.timeline, entry => {
      const row = object(entry), interval = readInterval(row);
      const sequence = integer(row.sequence, 1);
      const type = choices(row.type, kinds);
      const stopSequence = row.stopSequence === undefined ? undefined : integer(row.stopSequence, 1);
      ensure(stopSequence === undefined || (stops.has(stopSequence) && stopSequence > interval.legAfterSequence), "INVALID_JOURNEY_STOP");
      ensure(previousEnd === undefined || previousEnd === interval.start, "INVALID_JOURNEY_ORDER");
      previousEnd = interval.end;
      if (type === "REST_CONTINUOUS" || type === "REST_DAILY") {
        rests.add(restKey(interval, type));
      }
      return { sequence, type, stopSequence, ...interval };
    });
    ensure(segments.length > 0 && segments.every((row, index) => row.sequence === index + 1), "INVALID_JOURNEY_SEQUENCE");
    list(raw.restBreaks, entry => {
      const row = object(entry);
      const reason = choices(row.reason, ["CONTINUOUS_DRIVING", "DAILY_LIMIT"]);
      ensure(rests.delete(restKey(readInterval(row), reason === "DAILY_LIMIT" ? "REST_DAILY" : "REST_CONTINUOUS")),
        "UNMATCHED_JOURNEY_REST");
    });
    ensure(rests.size === 0, "UNMATCHED_JOURNEY_REST");
    return { id, revision, sourceTripVersion: source, segments };
  } catch {
    return null;
  }
}

function restKey(interval: Pick<Segment, "legAfterSequence" | "start" | "end">, type: Segment["type"]) {
  return JSON.stringify([interval.legAfterSequence, interval.start, interval.end, type]);
}

export type PublishedJourney = NonNullable<ReturnType<typeof projectPublishedJourney>>;

export function journeyByDay(segments: readonly Segment[]) {
  const days = new Map<string, Segment[]>();
  for (const segment of segments) {
    for (let start = segment.start; start < segment.end;) {
      const nextMidnight = (Math.floor((start + offsetMs) / dayMs) + 1) * dayMs - offsetMs;
      const end = Math.min(segment.end, nextMidnight);
      const day = driverDay(new Date(start));
      const parts = days.get(day) ?? [];
      parts.push({ ...segment, start, end });
      days.set(day, parts);
      start = end;
    }
  }
  return [...days];
}

export function journeyDuration(ms: number) {
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60;
  return [hours ? hours + " giờ" : "", minutes ? minutes + " phút" : "", seconds % 60 ? seconds % 60 + " giây" : ""]
    .filter(Boolean).join(" ") || "0 phút";
}
