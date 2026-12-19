import axios from 'axios';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  ApplyDriverScheduleDemoDayDto,
  ApplyDriverScheduleDemoDto,
  ReplanDriverScheduleDemoDto,
  StartDriverScheduleDemoDto,
} from '../../src/trips/dto/replan-driver-schedule-demo.dto';
import { buildCompanySeedCreateData } from '../../src/settings/settings.helpers';
import { SettingsService } from '../../src/settings/settings.service';
import { COMPANY_SETTING_DEFAULTS } from '../../src/settings/settings.types';
import { TripsService } from '../../src/trips/trips.service';

jest.mock('axios');

describe('TripsService driver schedule demo settings', () => {
  afterEach(() => jest.clearAllMocks());

  it('accepts ten demo addition codes and rejects duplicates', () => {
    const addedOrderIds = Array.from({ length: 10 }, (_, index) => `DEMO-${String(index + 1).padStart(2, '0')}`);
    const body = { day: 2, previousSnapshotId: 'dc488db1-eabe-483b-ad00-d5cb8af6594f', addedOrderIds };
    expect(validateSync(plainToInstance(ReplanDriverScheduleDemoDto, body))).toHaveLength(0);
    expect(validateSync(plainToInstance(ReplanDriverScheduleDemoDto, {
      ...body, addedOrderIds: [...addedOrderIds, addedOrderIds[0]],
    }))).toEqual(expect.arrayContaining([expect.objectContaining({ property: 'addedOrderIds' })]));
  });

  it('forwards CONVERGENCE solver settings when earlyStopPatience is unset (legacy row migration)', async () => {
    const prisma = {
      systemSetting: {
        findFirst: jest.fn().mockResolvedValue({
          ...buildCompanySeedCreateData(),
          defaultSearchBudgetSeconds: 0,
          maxOptimizationTimeSeconds: 120,
          hybridSeedCount: 3,
          earlyStopPatience: null,
        }),
      },
    };
    const settingsService = new SettingsService(prisma as never);
    const resolveEffectiveSettings = jest.spyOn(settingsService, 'resolveEffectiveSettings');
    const service = new TripsService(
      prisma as never, {} as never, {} as never, {} as never, settingsService,
    );
    (axios.get as jest.Mock).mockResolvedValue({ data: { order_count: 267, search_budget_sec: 132 } });
    (axios.post as jest.Mock).mockResolvedValue({ data: {} });
    const solverSettings = {
      stop_mode: 'CONVERGENCE',
      search_time_seconds: null,
      max_time_seconds: 3600,
      safety_limit_seconds: 3600,
      hybrid_seed_count: 3,
      early_stop_patience: 3,
      convergence_patience: 3,
      planning_mode: 'ECONOMY',
    };

    await expect(service.requestDriverScheduleDemo()).resolves.toEqual({
      order_count: 267,
      stop_mode: 'CONVERGENCE',
      search_budget_sec: 0,
      max_time_sec: 3600,
    });
    await service.requestDriverScheduleDemo('/jobs', { owner_id: 'user' });
    expect(axios.post).toHaveBeenLastCalledWith(expect.stringContaining('/driver-schedule/jobs'),
      { owner_id: 'user', solver_settings: solverSettings }, { timeout: 90_000 });
    for (const day of [2, 3, 4, 5]) {
      await service.requestDriverScheduleDemo('/replan/jobs', { owner_id: 'user', day });
      expect(axios.post).toHaveBeenLastCalledWith(expect.stringContaining('/driver-schedule/replan/jobs'),
        { owner_id: 'user', day, solver_settings: solverSettings }, { timeout: 25_000 });
    }
    expect(resolveEffectiveSettings).toHaveBeenCalledTimes(6);
    expect(resolveEffectiveSettings.mock.calls.every(([branchId]) => branchId === null)).toBe(true);
  });

  it('derives driver schedule demo search budget from company maxTimeSeconds ceiling when FIXED_CEILING mode is active (earlyStopPatience=0)', async () => {
    const prisma = {
      systemSetting: {
        findFirst: jest.fn().mockResolvedValue({
          ...buildCompanySeedCreateData(),
          defaultSearchBudgetSeconds: 76,
          maxOptimizationTimeSeconds: 120,
          hybridSeedCount: 3,
          earlyStopPatience: 0,
        }),
      },
    };
    const settingsService = new SettingsService(prisma as never);
    const service = new TripsService(
      prisma as never, {} as never, {} as never, {} as never, settingsService,
    );
    (axios.get as jest.Mock).mockResolvedValue({ data: { order_count: 267, search_budget_sec: 132 } });
    (axios.post as jest.Mock).mockResolvedValue({ data: {} });

    await expect(service.requestDriverScheduleDemo()).resolves.toEqual({
      order_count: 267,
      stop_mode: 'FIXED_CEILING',
      search_budget_sec: 76,
      max_time_sec: 120,
    });
    await service.requestDriverScheduleDemo('/jobs', { owner_id: 'user' });
    expect(axios.post).toHaveBeenLastCalledWith(
      expect.stringContaining('/driver-schedule/jobs'),
      {
        owner_id: 'user',
        solver_settings: {
          stop_mode: 'FIXED_CEILING',
          search_time_seconds: 76,
          max_time_seconds: 120,
          safety_limit_seconds: 120,
          hybrid_seed_count: 3,
          early_stop_patience: 0,
          planning_mode: 'ECONOMY',
        },
      },
      { timeout: 90_000 },
    );
  });

  it('forwards dataset_id query parameter when requesting driver schedule demo metadata', async () => {
    const resolveEffectiveSettings = jest.fn().mockResolvedValue({
      optimization: { ...COMPANY_SETTING_DEFAULTS.optimization, maxTimeSeconds: 120 },
    });
    const service = new TripsService(
      {} as never, {} as never, {} as never, {} as never, { resolveEffectiveSettings } as never,
    );
    (axios.get as jest.Mock).mockResolvedValue({ data: { dataset_id: '200', order_count: 200, search_budget_sec: 76 } });
    await expect(service.requestDriverScheduleDemo('', undefined, { dataset_id: '200' })).resolves.toMatchObject({
      dataset_id: '200',
      order_count: 200,
    });
    expect(axios.get).toHaveBeenCalledWith(expect.stringContaining('/driver-schedule'), {
      params: { dataset_id: '200' },
      timeout: 25_000,
    });
  });
});

describe('TripsService.runDemoOptimization road geometry', () => {
  const originalToken = process.env.MAPBOX_ACCESS_TOKEN;

  afterEach(() => {
    jest.clearAllMocks();
    if (originalToken === undefined) {
      delete process.env.MAPBOX_ACCESS_TOKEN;
    } else {
      process.env.MAPBOX_ACCESS_TOKEN = originalToken;
    }
  });

  it.each([
    ['demo_3d_danang_complex', true],
    ['transfer_workshop_60', false],
  ])('builds road geometry for demo %s and reuses matching waypoints', async (caseId, hasToken) => {
    if (hasToken) process.env.MAPBOX_ACCESS_TOKEN = 'test-mapbox-token';
    else delete process.env.MAPBOX_ACCESS_TOKEN;

    const stops = Array.from({ length: 26 }, (_, idx) => {
      const orderNum = Math.floor(idx / 2) + 1;
      const orderId = `DH${orderNum}`;
      return {
        sequence: idx + 1,
        location_id: `stop-${idx + 1}`,
        location_name: `Điểm ${idx + 1}`,
        stop_type: idx % 2 === 0 ? 'PICKUP' : 'DELIVERY',
        order_id: orderId,
        allocation_id: orderId,
        order_stop_id: `os-${idx + 1}`,
        latitude: 16.05 + idx * 0.002,
        longitude: 108.15 + idx * 0.002,
        arrival_time_sec: 300 * (idx + 1),
        departure_time_sec: 300 * (idx + 1) + 60,
        items_loaded: idx % 2 === 0 ? [`K${idx + 1}`] : [],
        items_unloaded: idx % 2 === 1 ? [`K${idx}`] : [],
        current_weight_kg: 100,
      };
    });

    const buildRoute = () => ({
      route_id: 'truck-3d-01',
      vehicle_id: 'truck-3d-01',
      service_day_index: 0,
      start_time_sec: 0,
      end_time_sec: 10000,
      plate_number: '43C-889.3D',
      vehicle_length_cm: 600,
      vehicle_width_cm: 240,
      vehicle_height_cm: 200,
      driver_id: 'driver-3d-01',
      driver_name: 'Nguyễn Văn Minh',
      total_distance_km: 120,
      total_duration_minutes: 300,
      depot: { id: 'depot', name: 'Kho Hòa Khánh', latitude: 16.0738, longitude: 108.1496 },
      stops,
      spatial_validation: { is_valid: true, step_states: [] },
      cost: {
        base_fuel_cost_vnd: 500000,
        load_fuel_surcharge_vnd: 50000,
        fuel_cost_vnd: 550000,
        cargo_holding_cost_vnd: 0,
        late_delivery_penalty_vnd: 0,
        cargo_distance_ton_km: 100,
        cargo_time_ton_hours: 10,
        vehicle_fixed_cost_vnd: 450000,
        driver_fixed_salary_allocation_vnd: 500000,
        driver_trip_pay_vnd: 500000,
        total_cost_vnd: 2000000,
      },
    });

    const [pickup, delivery] = stops;
    const transferComparison = caseId === 'transfer_workshop_60' ? {
      direct_cost_vnd: 2000000, selected_cost_vnd: 1800000,
      handoff_count: 1, transferred_package_count: 1,
      schedule: {
        plan: {
          job_id: caseId, package_contract_version: '1', status: 'SUCCESS',
          total_distance_km: 100, total_duration_minutes: 300, total_cost_vnd: 1800000,
          unassigned_orders: [], diagnostics: [],
          routes: [
            { ...buildRoute(), stops: [
              { ...pickup, allocation_id: 'in' },
              { ...delivery, allocation_id: 'in', location_id: 'hub' },
            ] },
            { ...buildRoute(), route_id: 'onward', vehicle_id: 'onward', stops: [
              { ...pickup, allocation_id: 'out', location_id: 'hub', arrival_time_sec: 900, departure_time_sec: 960 },
              { ...delivery, allocation_id: 'out', arrival_time_sec: 1200, departure_time_sec: 1260 },
            ] },
          ],
        },
        handoffs: [{
          order_id: pickup.order_id, package_ids: ['K1'], warehouse_id: 'hub',
          inbound_allocation_id: 'in', outbound_allocation_id: 'out',
          received_sec: delivery.departure_time_sec, ready_sec: 800, outbound_pickup_sec: 900,
        }],
      },
    } : undefined;

    (axios.post as jest.Mock).mockResolvedValue({
      data: {
        job_id: 'demo_3d_danang_complex',
        solver_run_count: 1,
        fully_served_candidate_count: 1,
        transfer_comparison: transferComparison,
        candidates: [
          {
            rank: 1,
            search_strategy: 'Hybrid',
            solver_objective: 100,
            is_best_found: true,
            result: {
              job_id: 'demo_3d_danang_complex',
              package_contract_version: '1',
              status: 'SUCCESS',
              routes: [buildRoute()],
              unassigned_orders: [],
              total_distance_km: 120,
              total_duration_minutes: 300,
              total_cost_vnd: 2000000,
              diagnostics: [],
            },
          },
          {
            rank: 2,
            search_strategy: 'Alt',
            solver_objective: 120,
            is_best_found: false,
            result: {
              job_id: 'demo_3d_danang_complex',
              package_contract_version: '1',
              status: 'SUCCESS',
              routes: [buildRoute()],
              unassigned_orders: [],
              total_distance_km: 120,
              total_duration_minutes: 300,
              total_cost_vnd: 2100000,
              diagnostics: [],
            },
          },
        ],
      },
    });

    const realRoadGeometry = {
      type: 'LineString',
      coordinates: [
        [108.1496, 16.0738],
        [108.1512, 16.0745],
        [108.201, 16.101],
        [108.1496, 16.0738],
      ],
      waypoint_indices: [0, 1, 2, 3],
    };
    const mockMapbox = {
      getRoute: jest.fn().mockResolvedValue({
        distanceKm: 120,
        durationMinutes: 300,
        geometry: realRoadGeometry,
        waypoints: [],
      }),
    };

    const tripsService = new TripsService(
      {} as never,
      mockMapbox as never,
      {} as never,
      {} as never,
    );

    const response = await tripsService.runDemoOptimization({
      caseId,
      demoStackingEnabled: true,
    });

    expect(mockMapbox.getRoute).toHaveBeenCalledTimes(1);
    expect(mockMapbox.getRoute.mock.calls[0][0]).toHaveLength(28);
    expect(response.result.routes[0].route_geometry).toEqual(realRoadGeometry);
    expect(response.candidateResults[2].routes[0].route_geometry).toEqual(realRoadGeometry);
    if (transferComparison) {
      expect(response.transferComparison?.schedule).toEqual(transferComparison.schedule);
      expect(response.result.routes).toHaveLength(1);

      transferComparison.schedule.handoffs[0].warehouse_id = 'wrong-warehouse';
      await expect(tripsService.runDemoOptimization({ caseId })).rejects.toThrow('Lịch xe không khớp');
    }
  });

  it('forwards full effectiveSettings (budget, stacking, policy) like production dispatch when demo overrides are omitted', async () => {
    (axios.post as jest.Mock).mockResolvedValue({
      data: {
        job_id: 'demo_3d_danang_complex',
        solver_run_count: 1,
        fully_served_candidate_count: 1,
        candidates: [
          {
            rank: 1,
            search_strategy: 'Hybrid',
            solver_objective: 100,
            is_best_found: true,
            result: {
              job_id: 'demo_3d_danang_complex',
              package_contract_version: '1',
              status: 'SUCCESS',
              routes: [],
              unassigned_orders: [],
              total_distance_km: 0,
              total_duration_minutes: 0,
              total_cost_vnd: 0,
              diagnostics: [],
            },
          },
        ],
      },
    });

    const mockSettingsService = {
      resolveEffectiveSettings: jest.fn().mockResolvedValue({
        scopeType: 'COMPANY',
        branchId: null,
        stacking: {
          enabled: true,
          ownerMode: 'ANY_CUSTOMER',
          maxTiers: 4,
          liftClearanceMm: 65,
          maxTopLoadPercent: 40,
        },
        optimization: {
          stopMode: 'FIXED_CEILING',
          earlyStopPatience: 0,
          defaultSearchBudgetSeconds: 60,
          maxTimeSeconds: 240,
          hybridSeedCount: 2,
          dispatchPreparationMinutes: 20,
        },
        costPenalty: {
          fuelPricePerLiter: 24_500,
          monthlyWorkingMinutes: 10_560,
          workStartTime: '08:00',
          workEndTime: '17:00',
          deliveryGraceDays: 3,
          lateDeliveryPenaltyValue: 100_000,
        },
      }),
    };

    const tripsService = new TripsService(
      {} as never,
      { getRoute: jest.fn() } as never,
      {} as never,
      {} as never,
      mockSettingsService as never,
    );

    const response = await tripsService.runDemoOptimization({
      caseId: 'demo_3d_danang_complex',
    });

    expect(mockSettingsService.resolveEffectiveSettings).toHaveBeenCalledWith(null);
    const [, sentPayload] = (axios.post as jest.Mock).mock.calls[0];
    expect(sentPayload).toMatchObject({
      case_id: 'demo_3d_danang_complex',
      demo_stacking_enabled: true,
      demo_stacking_owner_mode: 'ANY_CUSTOMER',
      demo_stacking_max_tiers: 4,
      demo_stacking_lift_clearance_cm: 6.5,
      demo_stacking_max_top_load_percent: 40,
      time_budget_seconds: 151,
      max_time_seconds: 240,
      hybrid_seed_count: 2,
      policy_overrides: {
        fuel_price_per_liter_vnd: 24_500,
        monthly_working_minutes: 10_560,
        cargo_detour_fixed_vnd_per_km: 500,
        cargo_detour_value_rate_per_km: 0.00001,
        unassigned_order_penalty_vnd: 1_000_000_000,
        delivery_grace_days: 3,
        late_delivery_penalty_mode: 'FIXED_PER_DAY',
        late_delivery_penalty_value: 100_000,
      },
    });
    expect(sentPayload.policy_overrides.cargo_holding_cost_vnd_per_ton_hour).toBeUndefined();
    expect(response.searchBudgetSeconds).toBe(151);
  });

  it('forwards CONVERGENCE stop_mode without a fixed time_budget_seconds ceiling when using default CONVERGENCE settings', async () => {
    (axios.post as jest.Mock).mockResolvedValue({
      data: {
        job_id: 'demo_3d_danang_complex',
        solver_run_count: 1,
        fully_served_candidate_count: 1,
        stop_mode: 'CONVERGENCE',
        stop_reason: 'CONVERGED',
        candidates: [
          {
            rank: 1,
            search_strategy: 'Hybrid',
            solver_objective: 100,
            is_best_found: true,
            result: {
              job_id: 'demo_3d_danang_complex',
              package_contract_version: '1',
              status: 'SUCCESS',
              routes: [],
              unassigned_orders: [],
              total_distance_km: 120,
              total_duration_minutes: 300,
              total_cost_vnd: 2000000,
              diagnostics: [],
            },
          },
        ],
      },
    });

    const mockSettingsService = {
      resolveEffectiveSettings: jest.fn().mockResolvedValue({
        stacking: {
          enabled: true,
          ownerMode: 'ANY_CUSTOMER',
          maxTiers: 3,
          liftClearanceCm: 5.0,
          maxTopLoadPercent: 30,
        },
        optimization: {
          stopMode: 'CONVERGENCE',
          earlyStopPatience: 3,
          defaultSearchBudgetSeconds: 0,
          maxTimeSeconds: 3600,
          hybridSeedCount: 0,
          dispatchPreparationMinutes: 20,
          planningMode: 'ECONOMY',
        },
        costPenalty: {
          fuelPricePerLiter: 24_500,
          monthlyWorkingMinutes: 10_560,
          workStartTime: '08:00',
          workEndTime: '17:00',
          deliveryGraceDays: 3,
          lateDeliveryPenaltyValue: 100_000,
        },
      }),
    };

    const tripsService = new TripsService(
      {} as never,
      { getRoute: jest.fn() } as never,
      {} as never,
      {} as never,
      mockSettingsService as never,
    );

    const response = await tripsService.runDemoOptimization({
      caseId: 'demo_3d_danang_complex',
    });

    const [, sentPayload] = (axios.post as jest.Mock).mock.calls[0];
    expect(sentPayload).toMatchObject({
      case_id: 'demo_3d_danang_complex',
      stop_mode: 'CONVERGENCE',
      convergence_patience: 3,
      safety_limit_seconds: 3600,
      max_time_seconds: 3600,
    });
    expect(sentPayload.convergence_patience_seconds).toBeUndefined();
    expect(sentPayload.time_budget_seconds).toBeUndefined();
    expect(response.searchBudgetSeconds).toBeNull();
  });

  it('forwards explicit convergencePatienceSeconds in demo, schedule demo, and database schedule endpoints', async () => {
    (axios.post as jest.Mock).mockResolvedValue({
      data: {
        job_id: 'demo_3d_danang_complex',
        solver_run_count: 1,
        fully_served_candidate_count: 1,
        stop_mode: 'CONVERGENCE',
        candidates: [
          {
            rank: 1,
            search_strategy: 'Hybrid',
            solver_objective: 100,
            is_best_found: true,
            result: {
              job_id: 'demo_3d_danang_complex',
              package_contract_version: '1',
              status: 'SUCCESS',
              routes: [],
              unassigned_orders: [],
              total_distance_km: 120,
              total_duration_minutes: 300,
              total_cost_vnd: 2000000,
              diagnostics: [],
            },
          },
        ],
      },
    });

    const dbOrders = Array.from({ length: 100 }, (_, i) => ({
      payload: {
        id: `ord-db-${i}`,
        order_number: `DB-${i}`,
        items: [{ id: `pkg-db-${i}-1` }, { id: `pkg-db-${i}-2` }],
      },
    }));
    const mockPrisma = {
      scheduleDemoOrder: {
        findMany: jest.fn().mockResolvedValue(dbOrders),
      },
    };
    const mockSettingsService = {
      resolveEffectiveSettings: jest.fn().mockResolvedValue({
        stacking: { enabled: true, ownerMode: 'ANY_CUSTOMER', maxTiers: 10, liftClearanceMm: 50, maxTopLoadPercent: 30 },
        optimization: {
          stopMode: 'CONVERGENCE',
          earlyStopPatience: 3,
          convergencePatienceSeconds: 40,
          defaultSearchBudgetSeconds: 0,
          maxTimeSeconds: 3600,
          hybridSeedCount: 3,
          dispatchPreparationMinutes: 20,
          planningMode: 'ECONOMY',
        },
        costPenalty: {
          fuelPricePerLiter: 23_500,
          monthlyWorkingMinutes: 10_560,
          workStartTime: '06:00',
          workEndTime: '22:00',
          deliveryGraceDays: 3,
          lateDeliveryPenaltyValue: 200_000,
        },
      }),
    };

    const tripsService = new TripsService(
      mockPrisma as never,
      { getRoute: jest.fn() } as never,
      {} as never,
      {} as never,
      mockSettingsService as never,
    );

    const dbMeta = await tripsService.requestDatabaseScheduleDemo();
    expect(dbMeta).toMatchObject({
      dataset_name: 'Bộ 100 đơn · 10 kho trên Database',
      order_count: 100,
      package_count: 200,
      stop_mode: 'CONVERGENCE',
      search_budget_sec: 0,
      max_time_sec: 3600,
    });

    await tripsService.requestDatabaseScheduleDemo({ owner_id: 'u1', request_id: 'req-1' });
    expect((axios.post as jest.Mock).mock.calls.at(-1)?.[1]).toMatchObject({
      owner_id: 'u1',
      request_id: 'req-1',
      database_orders: expect.arrayContaining([expect.objectContaining({ id: 'ord-db-0' })]),
      solver_settings: expect.objectContaining({
        stop_mode: 'CONVERGENCE',
        convergence_patience_seconds: 40,
      }),
    });

    await tripsService.runDemoOptimization({ caseId: 'demo_3d_danang_complex' });
    expect((axios.post as jest.Mock).mock.calls.at(-1)?.[1]).toMatchObject({
      case_id: 'demo_3d_danang_complex',
      stop_mode: 'CONVERGENCE',
      convergence_patience_seconds: 40,
    });
  });

  it('allows rolling_100_10_8 in DB replan and apply DTOs while keeping catalog datasetIds bounded', () => {
    const validUuid = '11111111-1111-4111-8111-111111111111';
    expect(
      validateSync(
        plainToInstance(ReplanDriverScheduleDemoDto, {
          day: 2,
          previousSnapshotId: validUuid,
          addedOrderIds: [],
          datasetId: 'rolling_100_10_8',
        }),
      ),
    ).toHaveLength(0);
    expect(
      validateSync(
        plainToInstance(ApplyDriverScheduleDemoDto, {
          candidateNumber: 1,
          datasetId: 'rolling_100_10_8',
        }),
      ),
    ).toHaveLength(0);
    expect(
      validateSync(
        plainToInstance(ApplyDriverScheduleDemoDayDto, {
          datasetId: 'rolling_100_10_8',
        }),
      ),
    ).toHaveLength(0);
    expect(
      validateSync(
        plainToInstance(StartDriverScheduleDemoDto, {
          requestId: validUuid,
          datasetId: 'rolling_100_10_8',
        }),
      ),
    ).not.toHaveLength(0);
  });
});
