export declare class RunDemoOptimizationDto {
    branchId?: string;
    demoStackingEnabled?: boolean;
    demoStackingOwnerMode?: 'SAME_CUSTOMER' | 'ANY_CUSTOMER';
    caseId?: string;
    timeBudgetSeconds?: number;
    customRequest?: Record<string, unknown>;
}
