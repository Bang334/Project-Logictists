import { Prisma } from '@prisma/client';
import type { OptimizedRouteResult } from './optimizer-contract';
import { assertOptimizationProposal } from './optimization-proposal';

function validCost(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

function estimateOptimizerTrip(cost: OptimizedRouteResult['cost'] | undefined) {
  if (!cost) return undefined;
  if (cost.toll_cost_vnd === undefined || cost.overnight_allowance_vnd === undefined) return undefined;
  // Compare operating expenses with the actual ledger. Holding and solver penalties
  // stay in the optimization result and are not payable trip expenses.
  const amounts = {
    FUEL: cost.fuel_cost_vnd,
    VEHICLE: cost.vehicle_fixed_cost_vnd,
    DRIVER: cost.driver_fixed_salary_allocation_vnd + cost.driver_trip_pay_vnd,
    TOLL: cost.toll_cost_vnd,
    OVERNIGHT: cost.overnight_allowance_vnd,
    ...(cost.transfer_fee_vnd === undefined ? {} : { TRANSFER: cost.transfer_fee_vnd }),
    ...(cost.split_fee_vnd ? { WAREHOUSE: cost.split_fee_vnd } : {}),
  };
  if (Object.values(amounts).some(value => !validCost(value))) {
    return undefined;
  }
  const amount = Object.values(amounts).reduce((sum, value) => sum + value, 0);
  if (!Number.isSafeInteger(amount)) return undefined;
  const fuelMatchesTotal = validCost(cost.base_fuel_cost_vnd) && validCost(cost.load_fuel_surcharge_vnd) &&
    cost.base_fuel_cost_vnd + cost.load_fuel_surcharge_vnd === amounts.FUEL;
  const driverMatchesTotal = validCost(cost.driver_fixed_salary_allocation_vnd) && validCost(cost.driver_trip_pay_vnd);
  return {
    amountVnd: String(amount),
    breakdown: {
      operating: amounts,
      components: {
        FUEL_BASE: fuelMatchesTotal ? cost.base_fuel_cost_vnd : null,
        FUEL_LOAD_SURCHARGE: fuelMatchesTotal ? cost.load_fuel_surcharge_vnd : null,
        DRIVER_FIXED_SALARY: driverMatchesTotal ? cost.driver_fixed_salary_allocation_vnd : null,
        DRIVER_TRIP_PAY: driverMatchesTotal ? cost.driver_trip_pay_vnd : null,
      },
      modelAdjustments: {
        CARGO_HOLDING: validCost(cost.cargo_holding_cost_vnd) ? cost.cargo_holding_cost_vnd : null,
        LATE_DELIVERY: validCost(cost.late_delivery_penalty_vnd) ? cost.late_delivery_penalty_vnd : null,
        WEIGHT_BALANCE: validCost(cost.weight_balance_penalty_vnd) ? cost.weight_balance_penalty_vnd : null,
      },
    },
  };
}

export function presentCostBreakdown(value: Prisma.JsonValue) {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'operating' in value) {
    return {
      breakdown: value.operating,
      costDetails: { components: value.components ?? {}, modelAdjustments: value.modelAdjustments ?? {} },
    };
  }
  return { breakdown: value, costDetails: null };
}

const sourcePattern = /^Sinh từ optimization job ([0-9a-f-]{36}), phương án #([1-9]\d*)$/i;

export async function findTripCostDraft(tx: Prisma.TransactionClient, trip: {
  id: string; version: number; approvedPlanVersion: number | null; notes: string | null;
  managingBranchId: string | null; vehicleId: string; plannedStartTime: Date; totalDistanceKm: number;
  assignments: readonly { driverId: string }[];
}) {
  const key = { tripId: trip.id, planVersion: trip.version };
  const draft = await tx.tripCostEstimate.findUnique({ where: { tripId_planVersion: key } });
  if (draft || trip.approvedPlanVersion === trip.version || trip.version !== 1) return draft;
  const source = trip.notes?.match(sourcePattern);
  if (!source) return null;
  const [, jobId, candidate] = source;
  const job = await tx.optimizationJob.findUnique({
    where: { id: jobId },
    select: { status: true, branchId: true, result: true },
  });
  if (job?.status !== 'APPLIED') return null;
  const stored = await tx.optimizationResult.findUnique({
    where: { optimizationJobId_candidateNumber: { optimizationJobId: jobId, candidateNumber: Number(candidate) } },
    select: { id: true, resultSnapshot: true },
  });
  const snapshot = stored?.resultSnapshot ?? (candidate === '1' ? job.result : null);
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const proposal = snapshot.proposal;
  try { assertOptimizationProposal(proposal); }
  catch { return null; }
  if (proposal.branchId !== job.branchId || (!proposal.companyWide && proposal.branchId !== trip.managingBranchId)) return null;
  const matches = proposal.result.routes.filter(route => route.vehicle_id === trip.vehicleId &&
    trip.assignments.length === 1 && route.driver_id === trip.assignments[0].driverId &&
    Date.parse(proposal.planningEpochIso) + route.start_time_sec * 1000 === trip.plannedStartTime.getTime() &&
    route.total_distance_km === trip.totalDistanceKm);
  const estimate = matches.length === 1 ? estimateOptimizerTrip(matches[0].cost) : undefined;
  return estimate ? {
    ...key, ...estimate, amountVnd: new Prisma.Decimal(estimate.amountVnd), revision: stored?.id ?? jobId,
    source: 'OPTIMIZER', sourceReference: `${jobId} #${candidate}`, approvedAt: null,
  } : null;
}
