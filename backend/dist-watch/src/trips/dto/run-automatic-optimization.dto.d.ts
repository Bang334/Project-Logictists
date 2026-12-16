export declare enum AutomaticDispatchScheduleMode {
    CURRENT_TIME = "CURRENT_TIME",
    NEXT_DAY = "NEXT_DAY"
}
export declare class RunAutomaticOptimizationDto {
    idempotencyKey: string;
    branchId?: string;
    companyWide?: boolean;
    rollingDispatch?: boolean;
    reoptimizeRemaining?: boolean;
    scheduleMode?: AutomaticDispatchScheduleMode;
    customStartTime?: string;
    searchBudgetSeconds?: number;
}
