import { prioritizeEquivalentHubPlans, prioritizeHubVehiclesAtWarehouse, type HubVehicleQueue } from './hub-vehicle-priority';
import type { FleetOptimizationCandidateResult } from './optimizer-contract';

function candidate(vehicleIds: string | string[], rank: number, cost = 100): FleetOptimizationCandidateResult {
  const ids = typeof vehicleIds === 'string' ? [vehicleIds] : vehicleIds;
  return {
    rank, search_strategy: ids.join(','), solver_objective: cost, is_best_found: rank === 1,
    result: {
      job_id: 'test', status: 'SUCCESS', unassigned_orders: [], diagnostics: [],
      total_distance_km: 10, total_duration_minutes: 20, total_cost_vnd: cost,
      planning_objective: {
        planning_span_days: 1, operating_cost_vnd: cost, driver_active_salary_allocation_vnd: 0,
        driver_calendar_salary_vnd: 0, driver_idle_salary_allocation_vnd: 0, operational_late_penalty_vnd: 0,
        selection_score_vnd: cost, extra_order_trips: 0, active_route_count: ids.length, physical_vehicle_count: ids.length,
      },
      routes: ids.map(vehicleId => ({
        route_id: vehicleId, vehicle_id: vehicleId, service_day_index: 0, start_time_sec: 0, end_time_sec: 1200,
        plate_number: vehicleId, vehicle_length_cm: 500, vehicle_width_cm: 230,
        total_distance_km: 10, total_duration_minutes: 20, stops: [],
        spatial_validation: { is_valid: true, max_weight_kg: 100, max_area_cm2: 1000, step_states: [] },
        cost: {
          base_fuel_cost_vnd: cost, load_fuel_surcharge_vnd: 0, fuel_cost_vnd: cost,
          cargo_holding_cost_vnd: 0, late_delivery_penalty_vnd: 0, cargo_distance_ton_km: 0, cargo_time_ton_hours: 0,
          vehicle_fixed_cost_vnd: 0, driver_fixed_salary_allocation_vnd: 0, driver_trip_pay_vnd: 0, total_cost_vnd: cost,
        },
      })),
    },
  };
}

describe('warehouse check-in priority for equivalent plans', () => {
  const queue: HubVehicleQueue = new Map([
    ['early', { locationId: 'warehouse-a', presentSinceMs: 7 }],
    ['later', { locationId: 'warehouse-a', presentSinceMs: 9 }],
    ['other-early', { locationId: 'warehouse-b', presentSinceMs: 6 }],
    ['other-later', { locationId: 'warehouse-b', presentSinceMs: 8 }],
  ]);

  it('uses the earlier check-in when candidate service and planning cost tie', () => {
    const ordered = prioritizeEquivalentHubPlans([candidate('later', 1), candidate('early', 2)], queue);
    expect(ordered.map(row => [row.search_strategy, row.rank, row.is_best_found])).toEqual([
      ['early', 1, true], ['later', 2, false],
    ]);
  });

  it('preserves the better plan when the earlier vehicle costs more', () => {
    const ordered = prioritizeEquivalentHubPlans([candidate('later', 1), candidate('early', 2, 150)], queue);
    expect(ordered[0].search_strategy).toBe('later');
  });

  it('keeps solver rank for otherwise equivalent plans departing from different warehouses', () => {
    const plans = [candidate('later', 1), candidate('other-early', 2)];
    expect(prioritizeEquivalentHubPlans(plans, queue).map(row => row.search_strategy)).toEqual(['later', 'other-early']);
  });

  it('prefers an earlier vehicle when the other warehouse uses the same vehicle', () => {
    const plans = [candidate(['later', 'other-early'], 1), candidate(['early', 'other-early'], 2)];
    expect(prioritizeEquivalentHubPlans(plans, queue)[0].search_strategy).toBe('early,other-early');
  });

  it('preserves solver rank when the queues favor different multi-warehouse plans', () => {
    const plans = [candidate(['later', 'other-early'], 1), candidate(['early', 'other-later'], 2)];
    expect(prioritizeEquivalentHubPlans(plans, queue)[0].search_strategy).toBe('later,other-early');
  });

  it('preserves solver rank when equivalent plans use different vehicle counts at each warehouse', () => {
    const plans = [candidate(['later', 'other-later'], 1), candidate(['other-early', 'other-later'], 2)];
    expect(prioritizeEquivalentHubPlans(plans, queue)[0].search_strategy).toBe('later,other-later');
  });

  it('sorts solver inputs only within each warehouse’s original positions', () => {
    const vehicles = ['later', 'other-later', 'early', 'other-early'].map(id => ({ id }));
    expect(prioritizeHubVehiclesAtWarehouse(vehicles, queue).map(vehicle => vehicle.id))
      .toEqual(['early', 'other-early', 'later', 'other-later']);
  });
});
