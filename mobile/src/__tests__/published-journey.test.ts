import { journeyByDay, journeyDuration, projectPublishedJourney } from "../features/driver-v2/journey-schedule";

const trip = { id: "trip", version: 5, stops: [{ sequence: 1 }, { sequence: 2 }] };
const time = (minutes: number) => new Date(Date.UTC(2026, 11, 12, 16, 30 + minutes)).toISOString();
const [drive, overnight, secondBreak, service, back] = [
  { type: "DRIVE", legAfterSequence: 0, stopSequence: 1, from: 0, to: 15 },
  { type: "REST_DAILY", legAfterSequence: 0, stopSequence: 1, from: 15, to: 90 },
  { type: "REST_CONTINUOUS", legAfterSequence: 0, stopSequence: 1, from: 90, to: 105 },
  { type: "SERVICE", legAfterSequence: 0, stopSequence: 1, from: 105, to: 110 },
  { type: "DRIVE", legAfterSequence: 1, from: 110, to: 120 },
].map(({ from, to, ...row }, index) => ({
  ...row, sequence: index + 1, startAt: time(from), endAt: time(to), durationSec: (to - from) * 60,
}));
const timeline = [drive, overnight, secondBreak, service, back];
const restBreaks = [
  { ...overnight, reason: "DAILY_LIMIT" },
  { ...secondBreak, reason: "CONTINUOUS_DRIVING" },
];
const schedule = { timelineRevision: 2, timeline, restBreaks };
const payload = (value: unknown = schedule, plan = { id: "plan", revision: 2, sourceTripVersion: 3 }) =>
  ({ tripId: trip.id, plan: { ...plan, schedule: value } });

test("groups time in UTC+7 with leg zero and return, splitting an overnight rest without double-counting", () => {
  const journey = projectPublishedJourney(payload(), trip)!;
  const days = journeyByDay(journey.segments);
  expect(days.map(([day]) => day)).toEqual(["2026-12-12", "2026-12-13"]);
  expect(days[0][1].map(row => row.type)).toEqual(["DRIVE", "REST_DAILY"]);
  expect(days[1][1].map(row => row.type)).toEqual(["REST_DAILY", "REST_CONTINUOUS", "SERVICE", "DRIVE"]);
  expect(days.flatMap(([, rows]) => rows).reduce((sum, row) => sum + row.end - row.start, 0))
    .toBe(120 * 60_000);
  expect(journey.segments.at(-1)).toMatchObject({ legAfterSequence: 1, stopSequence: undefined });
  expect(journeyDuration(120 * 60_000)).toBe("2 giờ");
});

test.each([
  { ...schedule, timelineRevision: 1 },
  { ...schedule, restBreaks: [] },
  { ...schedule, restBreaks: [...restBreaks, restBreaks[0]] },
  { ...schedule, restBreaks: [{ ...restBreaks[0], reason: "CONTINUOUS_DRIVING" }, restBreaks[1]] },
  { ...schedule, timeline: [drive, { ...overnight, startAt: time(14), durationSec: 76 * 60 }, secondBreak, service, back] },
  { ...schedule, timeline: [drive, { ...overnight, durationSec: 1 }, secondBreak, service, back] },
  { ...schedule, timeline: [{ ...drive, stopSequence: 99 }, ...timeline.slice(1)] },
  { ...schedule, timeline: [{ ...drive, sequence: 2 }, ...timeline.slice(1)] },
])("rejects mismatched metadata, duration, overlap or stop scope", value => {
  expect(projectPublishedJourney(payload(value), trip)).toBeNull();
});

test("legacy or mismatched snapshots yield no journey, a new revision replaces identity", () => {
  expect(projectPublishedJourney({ tripId: trip.id, plan: { id: "old", revision: 1, sourceTripVersion: 1 } }, trip)).toBeNull();
  expect(projectPublishedJourney({ ...payload(), tripId: "other" }, trip)).toBeNull();
  expect(projectPublishedJourney(payload(schedule, { id: "future", revision: 3, sourceTripVersion: 5 }), trip)).toBeNull();
  expect(projectPublishedJourney(payload(schedule, { id: "new", revision: 3, sourceTripVersion: 3 }), trip)).toMatchObject({
    id: "new", revision: 3, sourceTripVersion: 3,
  });
});
