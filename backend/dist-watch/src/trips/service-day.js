"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getPlanningEpoch = getPlanningEpoch;
exports.getNextDayPlanningEpoch = getNextDayPlanningEpoch;
exports.getFullServiceDayPlanningEpoch = getFullServiceDayPlanningEpoch;
exports.availableBeforeBooking = availableBeforeBooking;
exports.buildServiceDayWindows = buildServiceDayWindows;
exports.resolveCurrentDispatchStart = resolveCurrentDispatchStart;
exports.currentDispatchEarliest = currentDispatchEarliest;
const MIN_REMAINING_MINUTES = 15;
function getLocalParts(value, timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
    }).formatToParts(value);
    const values = new Map(parts.map((part) => [part.type, part.value]));
    return {
        year: Number(values.get('year')),
        month: Number(values.get('month')),
        day: Number(values.get('day')),
        hour: Number(values.get('hour')),
        minute: Number(values.get('minute')),
        second: Number(values.get('second')),
    };
}
function zonedDateTimeToUtc(parts, timeZone) {
    const targetUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    let candidate = targetUtc;
    for (let attempt = 0; attempt < 3; attempt++) {
        const represented = getLocalParts(new Date(candidate), timeZone);
        const representedUtc = Date.UTC(represented.year, represented.month - 1, represented.day, represented.hour, represented.minute, represented.second);
        candidate += targetUtc - representedUtc;
    }
    return new Date(candidate);
}
function parseClock(value) {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
    if (!match)
        throw new Error(`Giờ làm việc không hợp lệ: ${value}`);
    return { hour: Number(match[1]), minute: Number(match[2]) };
}
function getPlanningEpoch(referenceDates, timeZone, now = new Date()) {
    const earliestWindowTime = referenceDates.length > 0
        ? Math.min(...referenceDates.map((value) => value.getTime()))
        : now.getTime();
    const reference = new Date(Math.max(earliestWindowTime, now.getTime()));
    const local = getLocalParts(reference, timeZone);
    return zonedDateTimeToUtc({ ...local, hour: 0, minute: 0, second: 0 }, timeZone);
}
function getNextDayPlanningEpoch(referenceDates, timeZone, now = new Date()) {
    const todayEpoch = getPlanningEpoch(referenceDates, timeZone, now);
    const localDate = getLocalParts(todayEpoch, timeZone);
    const nextCalendarDate = new Date(Date.UTC(localDate.year, localDate.month - 1, localDate.day + 1));
    return zonedDateTimeToUtc({
        year: nextCalendarDate.getUTCFullYear(),
        month: nextCalendarDate.getUTCMonth() + 1,
        day: nextCalendarDate.getUTCDate(),
        hour: 0,
        minute: 0,
        second: 0,
    }, timeZone);
}
function getFullServiceDayPlanningEpoch(referenceDates, timeZone, workStartTime, now = new Date()) {
    const planningEpoch = getPlanningEpoch(referenceDates, timeZone, now);
    const localDate = getLocalParts(planningEpoch, timeZone);
    const startClock = parseClock(workStartTime);
    const serviceDayStart = zonedDateTimeToUtc({ ...localDate, ...startClock, second: 0 }, timeZone);
    if (now < serviceDayStart)
        return planningEpoch;
    const nextCalendarDate = new Date(Date.UTC(localDate.year, localDate.month - 1, localDate.day + 1));
    return zonedDateTimeToUtc({
        year: nextCalendarDate.getUTCFullYear(),
        month: nextCalendarDate.getUTCMonth() + 1,
        day: nextCalendarDate.getUTCDate(),
        hour: 0,
        minute: 0,
        second: 0,
    }, timeZone);
}
function availableBeforeBooking(day, bookings, paddingMs = 0, windowEndOverride) {
    const start = day.startsAt.getTime();
    const effectiveWindowEnd = windowEndOverride && windowEndOverride > day.endsAt ? windowEndOverride : day.endsAt;
    const effectiveWindowEndSec = day.endSec + Math.round((effectiveWindowEnd.getTime() - day.endsAt.getTime()) / 1000);
    const end = bookings.reduce((until, booking) => {
        if (booking.endsAt.getTime() + paddingMs <= start)
            return until;
        return Math.min(until, booking.startsAt.getTime() - paddingMs);
    }, effectiveWindowEnd.getTime());
    return effectiveWindowEndSec - Math.ceil((effectiveWindowEnd.getTime() - end) / 1000);
}
function buildServiceDayWindows(planningEpoch, timeZone, workStartTime, workEndTime, dayCount, options) {
    if (!Number.isInteger(dayCount) || dayCount < 1) {
        throw new Error('Số ngày lập kế hoạch phải là số nguyên dương');
    }
    const startClock = parseClock(workStartTime);
    const endClock = parseClock(workEndTime);
    const base = getLocalParts(planningEpoch, timeZone);
    return Array.from({ length: dayCount }, (_, serviceDayIndex) => {
        const calendarDate = new Date(Date.UTC(base.year, base.month - 1, base.day + serviceDayIndex));
        const year = calendarDate.getUTCFullYear();
        const month = calendarDate.getUTCMonth() + 1;
        const day = calendarDate.getUTCDate();
        let startsAt = zonedDateTimeToUtc({ year, month, day, ...startClock, second: 0 }, timeZone);
        const endsAt = zonedDateTimeToUtc({ year, month, day, ...endClock, second: 0 }, timeZone);
        if (endsAt <= startsAt) {
            throw new Error('workEndTime phải sau workStartTime trong cùng ngày');
        }
        if (serviceDayIndex === 0 &&
            options?.effectiveStartTime &&
            (options.scheduleMode === 'CURRENT_TIME' || options.effectiveStartTime > startsAt)) {
            if (!options.allowStartAfterWorkEnd && options.effectiveStartTime > startsAt) {
                if (options.effectiveStartTime >= endsAt) {
                    throw new Error(`Ca làm việc hôm nay đã kết thúc lúc ${workEndTime}. Vui lòng chọn tùy chọn 'Bắt đầu từ ngày tiếp theo'.`);
                }
                const minRemainingMinutes = options.minRemainingMinutes ?? MIN_REMAINING_MINUTES;
                const remainingMinutes = (endsAt.getTime() - options.effectiveStartTime.getTime()) / (60 * 1000);
                if (remainingMinutes < minRemainingMinutes) {
                    throw new Error(`Thời gian còn lại trong ca hôm nay (${Math.round(remainingMinutes)} phút) không đủ tối thiểu ${minRemainingMinutes} phút để sắp xếp chuyến xe. Vui lòng chọn tùy chọn 'Bắt đầu từ ngày tiếp theo'.`);
                }
            }
            if (options.effectiveStartTime > startsAt) {
                startsAt = options.effectiveStartTime;
            }
        }
        return {
            serviceDayIndex,
            startsAt,
            endsAt,
            startSec: Math.round((startsAt.getTime() - planningEpoch.getTime()) / 1000),
            endSec: Math.round((endsAt.getTime() - planningEpoch.getTime()) / 1000),
        };
    });
}
function resolveCurrentDispatchStart(earliest, timeZone, workStartTime, workEndTime, allowAfterWorkEnd = false) {
    let planningEpoch = getPlanningEpoch([], timeZone, earliest);
    let [day] = buildServiceDayWindows(planningEpoch, timeZone, workStartTime, workEndTime, 1);
    const usableStart = Math.max(day.startsAt.getTime(), earliest.getTime());
    if (allowAfterWorkEnd || day.endsAt.getTime() - usableStart >= MIN_REMAINING_MINUTES * 60_000) {
        return { planningEpoch, effectiveStartTime: new Date(usableStart) };
    }
    planningEpoch = getNextDayPlanningEpoch([], timeZone, earliest);
    [day] = buildServiceDayWindows(planningEpoch, timeZone, workStartTime, workEndTime, 1);
    return { planningEpoch, effectiveStartTime: day.startsAt };
}
function currentDispatchEarliest(now, preparationMinutes, estimatedSeconds = 0) {
    return new Date(Math.ceil((now.getTime() + preparationMinutes * 60_000 + estimatedSeconds * 1000) / 1000) * 1000);
}
//# sourceMappingURL=service-day.js.map