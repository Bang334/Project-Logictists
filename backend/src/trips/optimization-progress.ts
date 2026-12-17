export const OPTIMIZATION_PROGRESS_STAGES = [
  'QUEUED',
  'LOADING_INPUT',
  'BUILDING_MATRIX',
  'SEARCHING_SOLUTIONS',
  'BUILDING_ROUTE_GEOMETRY',
  'SAVING_RESULTS',
  'COMPLETED',
] as const;

export type OptimizationProgressStage =
  (typeof OPTIMIZATION_PROGRESS_STAGES)[number];

export type OptimizationConvergencePoint = {
  cycle: number;
  elapsed_sec: number;
  best_score?: number | null;
  operating_cost_vnd?: number | null;
  served_count?: number;
};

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
  stopMode?: 'CONVERGENCE' | 'FIXED_CEILING';
  safetyLimitSeconds?: number;
  phase?: string;
  elapsedSec?: number;
  isSinglePass?: boolean;
  minExploreSec?: number;
  stagnantSec?: number;
  patienceSec?: number;
  safetyLimitSec?: number;
  activeRoutes?: number;
  cycle?: number;
  minCycles?: number;
  stagnantCycles?: number;
  patience?: number;
  restartCount?: number;
  maxRestarts?: number;
  bestScore?: number | null;
  operatingCostBasis?: 'ROUTES';
  bestOperatingCostVnd?: number | null;
  bestCostWithLateness?: {
    totalVnd: number;
    latePenaltyVnd: number;
    operationalLatePenaltyVnd: number;
  } | null;
  initialOperatingCostVnd?: number | null;
  lowestOperatingCostVnd?: number | null;
  servedCount?: number;
  lastImprovedAt?: number | null;
  lastImprovedSecAgo?: number | null;
  hasVerifiedSolution?: boolean;
  lastResetReason?: string | null;
  stopReason?: string | null;
  stopRequested?: boolean;
  scoreHistory?: OptimizationConvergencePoint[];
};

function asCost(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function operatingCostProgress(progress: {
  operating_cost_basis?: unknown;
  best_operating_cost_vnd?: unknown;
  best_cost_with_lateness?: unknown;
  initial_operating_cost_vnd?: unknown;
  lowest_operating_cost_vnd?: unknown;
}) {
  const breakdown = progress.best_cost_with_lateness as {
    total_vnd?: unknown;
    late_penalty_vnd?: unknown;
    operational_late_penalty_vnd?: unknown;
  } | null | undefined;
  const totalVnd = asCost(breakdown?.total_vnd);
  const latePenaltyVnd = asCost(breakdown?.late_penalty_vnd);
  const operationalLatePenaltyVnd = asCost(breakdown?.operational_late_penalty_vnd);
  const routeCostVnd = asCost(progress.best_operating_cost_vnd);
  return {
    operatingCostBasis: progress.operating_cost_basis === 'ROUTES' ? 'ROUTES' as const : undefined,
    bestOperatingCostVnd: routeCostVnd,
    bestCostWithLateness: totalVnd !== null && latePenaltyVnd !== null && operationalLatePenaltyVnd !== null
      && routeCostVnd !== null && routeCostVnd + operationalLatePenaltyVnd === totalVnd
      && operationalLatePenaltyVnd <= latePenaltyVnd && latePenaltyVnd <= totalVnd
      ? { totalVnd, latePenaltyVnd, operationalLatePenaltyVnd }
      : null,
    initialOperatingCostVnd: asCost(progress.initial_operating_cost_vnd),
    lowestOperatingCostVnd: asCost(progress.lowest_operating_cost_vnd),
  };
}

export type OptimizationProgressUpdate = {
  stage: OptimizationProgressStage;
  details?: OptimizationProgressDetails;
};

export type OptimizationProgressReporter = (
  update: OptimizationProgressUpdate,
) => Promise<void>;
