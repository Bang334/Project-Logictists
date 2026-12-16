export declare const OPTIMIZATION_PROGRESS_STAGES: readonly ["QUEUED", "LOADING_INPUT", "BUILDING_MATRIX", "SEARCHING_SOLUTIONS", "BUILDING_ROUTE_GEOMETRY", "SAVING_RESULTS", "COMPLETED"];
export type OptimizationProgressStage = (typeof OPTIMIZATION_PROGRESS_STAGES)[number];
export type OptimizationProgressDetails = {
    orderCount?: number;
    packageCount?: number;
    physicalVehicleCount?: number;
    driverCount?: number;
    serviceSlotCount?: number;
    candidateCount?: number;
    routingProvider?: 'VALHALLA' | 'MAPBOX';
    searchBudgetSeconds?: number;
    maxSolverSeconds?: number;
};
export type OptimizationProgressUpdate = {
    stage: OptimizationProgressStage;
    details?: OptimizationProgressDetails;
};
export type OptimizationProgressReporter = (update: OptimizationProgressUpdate) => Promise<void>;
