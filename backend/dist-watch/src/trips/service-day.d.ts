export type ServiceDayWindow = {
    serviceDayIndex: number;
    startsAt: Date;
    endsAt: Date;
    startSec: number;
    endSec: number;
};
export declare function getPlanningEpoch(referenceDates: Date[], timeZone: string, now?: Date): Date;
export declare function getNextDayPlanningEpoch(referenceDates: Date[], timeZone: string, now?: Date): Date;
export declare function getFullServiceDayPlanningEpoch(referenceDates: Date[], timeZone: string, workStartTime: string, now?: Date): Date;
export type BuildServiceDayWindowsOptions = {
    scheduleMode?: 'CURRENT_TIME' | 'NEXT_DAY' | string;
    effectiveStartTime?: Date;
    minRemainingMinutes?: number;
    allowStartAfterWorkEnd?: boolean;
};
export declare function availableBeforeBooking(day: ServiceDayWindow, bookings: ReadonlyArray<{
    startsAt: Date;
    endsAt: Date;
}>, paddingMs?: number, windowEndOverride?: Date): number;
export declare function buildServiceDayWindows(planningEpoch: Date, timeZone: string, workStartTime: string, workEndTime: string, dayCount: number, options?: BuildServiceDayWindowsOptions): ServiceDayWindow[];
export declare function resolveCurrentDispatchStart(earliest: Date, timeZone: string, workStartTime: string, workEndTime: string, allowAfterWorkEnd?: boolean): {
    planningEpoch: Date;
    effectiveStartTime: Date;
};
export declare function currentDispatchEarliest(now: Date, preparationMinutes: number, estimatedSeconds?: number): Date;
