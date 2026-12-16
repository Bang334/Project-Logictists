declare const DEMO_ORDER_IDS: readonly ["MOI-01", "MOI-02", "MOI-03", "MOI-04", "MOI-05"];
export declare class ReplanDriverScheduleDemoDto {
    day: number;
    previousSnapshotId: string;
    addedOrderIds: (typeof DEMO_ORDER_IDS)[number][];
}
export declare class StartDriverScheduleDemoDto {
    requestId: string;
}
export declare class ApplyDriverScheduleDemoDto {
    candidateNumber: number;
}
export {};
