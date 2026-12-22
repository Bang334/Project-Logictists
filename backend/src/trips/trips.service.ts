import { automaticHubOrderScope, hubOrderModeSelect, hubOrderWhere, isHubOrder } from '../orders/hub-order-mode';
import { configuredAutomaticDemoOrders, hubDemoCohort, withOperationalOrders } from '../orders/hub-demo-cohort';
import { hubDispatchRouteFilters } from '../hub/hub-service-routes';
import { licenseValidUntilExclusive, minimumLicenseDate } from '../fleet/availability';
import { calendarSnapshot } from '../fleet/calendar-snapshot';
import { buildTripScheduleTimeline, type PublishedTripScheduleTimeline } from './trip-timeline';
import { findTripCostDraft } from './trip-cost-estimate';
import { assertPlanningCalendar, checkPublishedCalendars } from './planning-calendar';
import { assertReplacementDriverSchedule, formerPrimaryRole, occupyingAssignment } from './replacement-driver-schedule';
import { recordWarehouseDepartureReady } from '../hub/warehouse-departure';
import { releaseDriverReservation } from '../hub-driver/driver-reservation';
import { ReplaceTripDriverDto } from './dto/replace-trip-driver.dto';
import { hubExecutionTripFilter } from '../hub/hub-access';
import { driverArrivalEvidence, assertArrivalShift, assertDriverArrivalCurrent, parseDriverArrivalEvidence, requireHubDriverAccount } from './driver-readiness';
import { assertDispatchableOrder, newDispatchOrderWhere, withoutOutstandingPackageTasks } from '../orders/order-contract';
import { driverWithHubAccount, planningOrderScope } from '../auth/access';
import { excludedSourcePackages } from '../hub/source-intake-damage';
import { assertLoadedHubPlanningOrders, assertHubPlanningOrders, assertHubVehicleAtDepot, bindHubVehicleUse, blockingHubTrip, confirmedVehiclePresence, hasHubDoorMeasurements, hubPlanningVehicleWhere, hubReleaseHistory, canReuseHubVehicle, planningDeparture, planningHistory, planningDriverWhere, canPlanDriver, driverReturnDetails, hubVehicleGeometry, hubVehiclePresenceSelect, matchingHubVehicleApproval, requireHubVehicleUse, vehicleWithoutReleasedHubTrip } from '../hub/hub-planning';
import { prioritizeEquivalentHubPlans, prioritizeHubVehiclesAtWarehouse } from './hub-vehicle-priority';
import { recoveryOrdersReady, recoveryPackageReady, relayEndpoint, relayOrdersReady, relayPackageReady } from '../hub/hub-relay';
import { isFloorRotationLocked } from '../orders/package-orientations';
import { Principal, TRIP_SCHEDULE_PUBLISH, tripFilter, requireBranch, assertCompanyPermission, assertPermission, hasCompanyPermission, hasPermission } from '../auth/access';
import { ResourceAccess } from '../auth/resource-access.service';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import axios from 'axios';
import { createHash, randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { MapboxService, RoadMatrixResult } from '../mapbox/mapbox.service';
import {
  isOptimizationAbortError,
  OptimizationCancelledError,
  OptimizationJobControlService,
  InvalidOptimizerResultException,
  OptimizerExecutionFailedException,
  OptimizerTrackingLostException,
  OptimizerCompatibilityException,
  throwIfOptimizationAborted,
} from './optimization-job-control.service';
import { CreateTripDto } from './dto/create-trip.dto';
import { TripsValidator } from './trips.validator';
import {
  DriverStatus,
  Driver as DriverRecord,
  LoadValidationStatus,
  LocationType,
  OrderStatus,
  OrderStop as OrderStopRecord,
  PackageStatus,
  Prisma,
  ReservationStatus,
  StopType,
  TaskAction,
  TripStatus,
  VehicleStatus,
  Vehicle as VehicleRecord,
  VehicleType,
} from "@prisma/client";
import { OptimizeTripDto } from "./dto/optimize-trip.dto";
import { packagesToCargoUnits, splitOversizedOrdersAcrossFleet, type OptimizerFleetVehicle } from "./optimizer-payload";
import { findReplaceableTripPlans, retainCompleteTripReplacements } from './remaining-trip-plans';
import {
  ACTIVE_DRIVER_ASSIGNMENT_STATUSES,
  DRIVER_VISIBLE_TRIP_STATUSES,
  findActiveTripStop,
} from './active-trip-stop';
import { approveActiveTripSuffix, prepareActiveTripSuffixes } from './active-trip-suffix';
import { assertDemoStackSupports, matchesDemoStackingPolicy, readDemoStackingPolicy } from './demo-stacking';
import { SettingsService } from '../settings/settings.service';
import {
  COMPANY_SETTING_DEFAULTS,
  DEFAULT_CARGO_DETOUR_FIXED_VND_PER_KM,
  DEFAULT_CARGO_DETOUR_VALUE_RATE_PER_KM,
  DEFAULT_CONVERGENCE_PATIENCE,
  DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS,
  DEFAULT_UNASSIGNED_ORDER_PENALTY_VND,
  deriveSearchBudgetSeconds,
  resolveLatePenaltyModeFromVnd,
} from '../settings/settings.types';
import { extractFixedLatePenaltyVnd, toResolvedStackingPolicy } from '../settings/settings.helpers';
import { resolveAutomaticOptimizationBudget } from './optimization-budget';
import {
  assertFleetOptimizationBatchResult,
  extractCandidateCostBreakdown,
  type FleetOptimizationCandidateResult,
  type FleetOptimizationResult,
  OptimizedRouteResult,
} from "./optimizer-contract";
import { resolveBranchScope } from "../auth/branch-scope";
import { ApplyAutomaticOptimizationDto } from "./dto/apply-automatic-optimization.dto";
import {
  assertOptimizationProposal,
  optimizationProposalExpiry,
  OptimizationProposal,
  signOptimizationProposal,
  verifyOptimizationProposalSignature,
} from './optimization-proposal';
import {
  AutomaticDispatchScheduleMode,
  RunAutomaticOptimizationDto,
} from './dto/run-automatic-optimization.dto';
import { RunDemoOptimizationDto } from './dto/run-demo-optimization.dto';
import {
  buildServiceDayWindows,
  availableBeforeBooking,
  currentDispatchEarliest,
  getFullServiceDayPlanningEpoch,
  getNextDayPlanningEpoch,
  getPlanningEpoch,
  resolveCurrentDispatchStart,
  ServiceDayWindow,
} from './service-day';
import { EnqueueOutboxEventParams, OutboxService } from '../common/services/outbox.service';
import { PublishTripDto } from './dto/publish-trip.dto';
import { UpdateTripPlanDto } from './dto/update-trip-plan.dto';
import {
  resolveVehiclePlanningStart,
  VEHICLE_HOME_DEPOT_SELECT,
  warehousePlanningStart,
} from './vehicle-planning-start';

import {
  canDriverDriveVehicle,
  expectedWarehouseStopServiceSec,
  extractLocationConstraintFields,
  findMatchingWarehouseLocation,
  isDriverCompatibleWithVehicleSlot,
  LocationConstraintSource,
  resolveVietnamDrivingRestPolicy,
  startOfWeekInTimeZone,
  estimateAssignmentDrivingSeconds,
  assignmentDrivingIntervals,
  maximumCalendarDrivingSeconds,
  calendarWeekMs,
  type DrivingInterval,
  WorkPolicyRow,
} from './interprovincial-policy';
import {
  estimateMaxRollingCandidateCeiling,
  MAX_VALHALLA_ROLLING_MATRIX_POINTS,
  rollingCoordinateKey,
  rollingPatience,
  type RollingSearchProfile,
  sizeRollingDispatch,
} from './rolling-dispatch';
import { operatingCostProgress, OptimizationProgressDetails, OptimizationProgressReporter } from './optimization-progress';
import {
  flattenVehicleType,
  vehicleCapabilities,
  vehicleTypeAllowsHazmat,
} from '../vehicles/vehicle-capabilities';

const HUB_PLANNING_WAREHOUSE_SELECT = { ...VEHICLE_HOME_DEPOT_SELECT, ...hubVehiclePresenceSelect };

const ROLLING_ORDER_INCLUDE = {
  stops: { orderBy: { sequence: 'asc' }, include: { location: true } },
  items: {
    include: {
      packages: {
        include: {
          custodyLocation: {
            select: {
              id: true,
              code: true,
              name: true,
              address: true,
              latitude: true,
              longitude: true,
            },
          },
        },
      },
    },
  },
  packages: true,
} as const;
const ROLLING_WAREHOUSE_SELECT = {
  id: true,
  type: true,
  name: true,
  address: true,
  latitude: true,
  longitude: true,
  provinceCode: true,
  provinceName: true,
  warehouseRole: true,
  dockingTimeSec: true,
  maxVehiclePayloadKg: true,
  maxVehicleLengthCm: true,
  hasForklift: true,
  operatingWindows: true,
  handlingSecPerTon: true,
  handlingSecPerPackage: true,
  capabilities: true,
  transferReceivingProfile: true,
} as const;
type LiveOrderScope = { createdAfter: Date; planningEpoch: Date; branchId: string; companyWide: boolean };

const ACTIVE_TRIP_STATUSES = [
  TripStatus.PLANNED,
  TripStatus.DISPATCHED,
  TripStatus.IN_PROGRESS,
];
const DEMO_JOB_RETENTION_MS = 30 * 60 * 1000;
const INITIAL_PLANNING_DAYS = 7;
const LOCK_NAMESPACE_VEHICLE = 4101;
const LOCK_NAMESPACE_DRIVER = 4102;
const LOCK_NAMESPACE_ORDER = 4103;
const LOCK_NAMESPACE_TRIP_COMMAND = 4105;

type StopLocationRecord = OrderStopRecord & {
  location?: LocationConstraintSource | null;
};

type CustodyLocationSummary = {
  id: string;
  code: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
};

type BaseOrderWithStopsAndItems = Omit<
  Prisma.OrderGetPayload<{
    include: { stops: true; items: { include: { packages: true } } };
  }>,
  'stops'
> & {
  stops: StopLocationRecord[];
};

type OrderWithStopsAndItems = Omit<BaseOrderWithStopsAndItems, 'items'> & {
  packages?: any[];
  items: Array<
    Omit<BaseOrderWithStopsAndItems['items'][number], 'packages'> & {
      packages: Array<
        BaseOrderWithStopsAndItems['items'][number]['packages'][number] & {
          custodyLocation?: CustodyLocationSummary | null;
        }
      >;
    }
  >;
};

type DispatchStopWithItems = {
  orderStop: OrderWithStopsAndItems['stops'][number];
  order: OrderWithStopsAndItems;
};

type TripPlanningSnapshot = {
  driverArrival?: Awaited<ReturnType<typeof driverArrivalEvidence>>;
  companyWide?: boolean;
  orders: Array<{ id: string; version: number }>;
  vehicle: { id: string; updatedAt: string; vehicleTypeUpdatedAt: string };
  driver: { id: string; updatedAt: string };
} & Partial<PublishedTripScheduleTimeline>;

type VehicleRecordWithType = VehicleRecord & { vehicleTypeRecord: VehicleType };

type PlannedAutomaticTrip = {
  hubDepot?: { id: string; name: string; latitude: number; longitude: number };
  vehicleId: string;
  driverId: string;
  plannedStartTime: Date;
  plannedEndTime: Date;
  totalDistanceKm: number;
  totalDurationMinutes: number;
  routeGeometry: string | null;
  spatialValidation: OptimizedRouteResult['spatial_validation'];
  orderIds: string[];
  cargoUnitIds: string[];
  legByCargoUnitId?: Record<string, number>;
  planningSnapshot: TripPlanningSnapshot;
  stops: Array<{
    optimizerStopId: string;
    orderId: string;
    orderStopId: string | null;
    cargoUnitIds: string[];
    sequence: number;
    stopType: StopType;
    address: string;
    latitude: number;
    longitude: number;
    contactName: string;
    contactPhone: string;
    hubLocationId?: string | null;
    plannedArrivalTime: Date;
    plannedDepartureTime: Date;
  }>;
};

// Only for newly created trips inside the transaction which locked their inputs.
class AutomaticTripWrites {
  readonly trips: Prisma.TripCreateManyInput[] = [];
  readonly approvals = new Map<string, string>();
  readonly stops: Prisma.TripStopCreateManyInput[] = [];
  readonly allocations: Prisma.AllocationCreateManyInput[] = [];
  readonly tasks: Prisma.StopTaskCreateManyInput[] = [];
  readonly plans: Prisma.LoadPlanCreateManyInput[] = [];
  readonly steps: Prisma.LoadPlanStepCreateManyInput[] = [];
  readonly placements: Prisma.LoadPlacementCreateManyInput[] = [];
  readonly links: Prisma.Sql[] = [];
  readonly assignments: Prisma.DriverAssignmentCreateManyInput[] = [];
  readonly reservations: Prisma.ResourceReservationCreateManyInput[] = [];
  readonly events: EnqueueOutboxEventParams[] = [];

  constructor(
    readonly orders: OrderWithStopsAndItems[],
    readonly vehicles: Map<string, VehicleRecordWithType>,
    readonly depots: Map<string, { id: string; address: string; latitude: number; longitude: number }>,
    readonly stacking: ReturnType<typeof readDemoStackingPolicy>,
  ) {}

  async save(tx: Prisma.TransactionClient) {
    await tx.trip.createMany({ data: this.trips });
    for (const [tripId, approvalId] of this.approvals) await bindHubVehicleUse(tx, approvalId, tripId);
    await tx.tripStop.createMany({ data: this.stops });
    await tx.allocation.createMany({ data: this.allocations });
    await tx.stopTask.createMany({ data: this.tasks });
    await tx.loadPlan.createMany({ data: this.plans });
    await tx.loadPlanStep.createMany({ data: this.steps });
    for (let i = 0; i < this.links.length; i += 5000) {
      await tx.$executeRaw(Prisma.sql`INSERT INTO "_LoadPlanStepTasks" ("A", "B") VALUES ${Prisma.join(this.links.slice(i, i + 5000))}`);
    }
    this.placements.sort((a, b) => (a.zMm ?? 0) - (b.zMm ?? 0));
    if (this.placements.length) await tx.loadPlacement.createMany({ data: this.placements });
    await tx.driverAssignment.createMany({ data: this.assignments });
    await tx.resourceReservation.createMany({ data: this.reservations });
  }
}

export type StoredOptimizationCandidate = {
  proposal: OptimizationProposal;
  signature: string;
  rank: number;
  searchStrategy: string;
  improvementSequence?: number;
  solverObjective: number;
  isBestFound: boolean;
  comparisonRole?: 'ECONOMY' | 'BALANCED' | null;
  peakDrivingSec?: number | null;
  p90DrivingSec?: number | null;
  deliveredP90Sec?: number | null;
};

export type StoredOptimizationCandidateBatch = {
  best: StoredOptimizationCandidate;
  candidates: StoredOptimizationCandidate[];
};

@Injectable()
export class TripsService {
  private readonly logger = new Logger(TripsService.name);
  private readonly demoRunJobs = new Map<
    string,
    {
      ownerId: string;
      dto: RunDemoOptimizationDto;
      hasExplicitDemoBudget: boolean;
      timeBudgetSeconds: number;
      maxTimeSeconds: number;
      createdAtMs: number;
      lastProgress: Record<string, any> | null;
      finalizedResult?: Record<string, any>;
      finalizeError?: string;
      finalizingPromise?: Promise<void>;
    }
  >();

  constructor(
    private prisma: PrismaService,
    private mapboxService: MapboxService,
    private outbox: OutboxService,
    private access: ResourceAccess,
    @Optional() private settingsService?: SettingsService,
    @Optional() private jobControl?: OptimizationJobControlService,
  ) {}

  private assertDriverCanOperateVehicle(
    driver: { fullName?: string | null; licenseClass?: string | null },
    vehicle: {
      plateNumber?: string | null;
      payloadCapacityKg?: unknown;
      vehicleTypeRecord?: {
        payloadCapacityKg?: unknown;
        name?: string | null;
        requiredLicenseCategory?: string | null;
      } | null;
    },
  ): void {
    const licenseClass = driver.licenseClass ?? 'C';
    const payloadKg = Number(
      vehicle.vehicleTypeRecord?.payloadCapacityKg ??
        vehicle.payloadCapacityKg ??
        0,
    );
    const vehicleTypeName = vehicle.vehicleTypeRecord?.name ?? '';
    if (!canDriverDriveVehicle(licenseClass, payloadKg, vehicleTypeName, vehicle.vehicleTypeRecord?.requiredLicenseCategory)) {
      throw new BadRequestException(
        `Tài xế ${driver.fullName ?? ''} (hạng ${licenseClass}) không đủ điều kiện điều khiển xe ${vehicle.plateNumber ?? ''}!`,
      );
    }
  }

  private async resolveBranchStackingPolicy(
    branchId?: string | null,
    db?: Prisma.TransactionClient,
  ) {
    if (this.settingsService) {
      return this.settingsService.resolveStackingPolicy(branchId, db ?? this.prisma);
    }
    const policy = readDemoStackingPolicy(process.env);
    return {
      enabled: Boolean(policy),
      policy,
      ownerMode: (policy?.owner_mode ?? 'SAME_CUSTOMER') as 'SAME_CUSTOMER' | 'ANY_CUSTOMER',
      maxTiers: policy?.max_tiers ?? 2,
      liftClearanceMm: Math.round((policy?.lift_clearance_cm ?? 5) * 10),
      maxTopLoadPercent: policy?.max_top_load_percent ?? 30,
      policyVersion: 'env:fallback',
    };
  }

  async findAll(user: Principal, status?: TripStatus, branchId?: string) {
    const trips = await this.prisma.trip.findMany({
      where: {
        ...(status ? { status } : {}),
        ...tripFilter(user, 'trips.read', branchId),
      },
      include: {
        vehicle: {
          include: { homeBranch: true, vehicleTypeRecord: true },
        },
        assignments: {
          include: { driver: true },
        },
        stops: {
          orderBy: { sequence: "asc" },
          include: {
            hubLocation: {
              select: {
                id: true,
                code: true,
                name: true,
                address: true,
                latitude: true,
                longitude: true,
              },
            },
            tasks: true,
            deliveryAttempts: {
              where: { results: { some: { result: 'RETAINED_ON_VEHICLE', package: { status: 'LOADED' } } } },
              select: {
                id: true,
                occurredAt: true,
                failureReason: true,
                failureCategory: true,
                requestedRedeliveryAt: true,
              },
              orderBy: { occurredAt: 'desc' },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });
    return trips.map((trip) => ({
      ...trip,
      vehicle: flattenVehicleType(trip.vehicle),
    }));
  }

  async findOne(id: string, user: Principal) {
    const trip = await this.prisma.trip.findFirst({
      where: { id, ...tripFilter(user) },
      include: {
        vehicle: { include: { homeBranch: true, vehicleTypeRecord: true } },
        assignments: { include: { driver: true } },
        stops: {
          orderBy: { sequence: "asc" },
          include: {
            hubLocation: {
              select: {
                id: true,
                code: true,
                name: true,
                address: true,
                latitude: true,
                longitude: true,
              },
            },
            deliveryAttempts: {
              orderBy: { occurredAt: 'desc' },
              select: {
                id: true,
                attemptNumber: true,
                occurredAt: true,
                result: true,
                failureReason: true,
                failureCategory: true,
                requestedRedeliveryAt: true,
              },
            },
            tasks: {
              where: { cancelledAt: null },
              include: {
                deliveryResults: {
                  select: { id: true, result: true, packageId: true },
                },
                allocation: {
                  include: { package: true, orderItem: { include: { order: true } } },
                },
                order: { include: { items: { include: { packages: true } }, customer: true } },
                package: true,
              },
            },
          },
        },
      },
    });

    if (!trip) {
      throw new NotFoundException(`Không tìm thấy chuyến đi [${id}]`);
    }

    return { ...trip, vehicle: flattenVehicleType(trip.vehicle), stops: trip.stops.map(stop => ({ ...stop, tasks: stop.tasks.map(task => ({ ...task, allocation: task.allocation ? { ...task.allocation, package: task.allocation.package ? { ...task.allocation.package, weightG: task.allocation.package.weightG.toString() } : null } : null })) })) };
  }

  async findOneAuthorized(
    id: string,
    user: Principal,
  ) {
    const trip = await this.findOne(id, user);
    this.assertTripAccess(trip, user);
    return trip;
  }

  async getLoadPlan(
    tripId: string,
    user: Principal,
  ) {
    const canReadBranchTrips = hasPermission(user, 'trips.read');
    if (!canReadBranchTrips && !hasPermission(user, 'driver.assignments.read')) {
      assertPermission(user, 'trips.read');
    }

    const executeRead = async (db: Prisma.TransactionClient | PrismaService) => {
      let tripNumber: string;
      if (canReadBranchTrips) {
        const trip = await this.findOneAuthorized(tripId, user);
        tripNumber = trip.tripNumber;
      } else {
        const driver = await db.driver.findUnique({
          where: { userId: user.id },
          select: { id: true, homeBranchId: true },
        });
        if (!driver) {
          throw new ForbiddenException({
            code: 'DRIVER_NOT_LINKED',
            message: 'Tài khoản chưa liên kết hồ sơ tài xế',
          });
        }
        assertPermission(user, 'driver.assignments.read', driver.homeBranchId);
        const [trip, assigned] = await Promise.all([
          db.trip.findUnique({
            where: { id: tripId },
            select: { id: true, tripNumber: true, status: true },
          }),
          db.driverAssignment.findFirst({
            where: {
              tripId,
              driverId: driver.id,
              role: 'PRIMARY',
              status: { in: [...ACTIVE_DRIVER_ASSIGNMENT_STATUSES] },
            },
            select: { id: true },
          }),
        ]);
        if (!trip) {
          throw new NotFoundException(`Không tìm thấy chuyến đi [${tripId}]`);
        }
        if (!assigned) {
          throw new ForbiddenException('Bạn không được phân công vào chuyến này');
        }
        if (!DRIVER_VISIBLE_TRIP_STATUSES.includes(trip.status)) {
          throw new ForbiddenException(
            'Chuyến đi chưa được phát hành nên tài xế chưa thể xem Load Plan',
          );
        }
        tripNumber = trip.tripNumber;
      }

      const loadPlan = await db.loadPlan.findFirst({
        where: {
          tripId,
          ...(!canReadBranchTrips
            ? { validationStatus: LoadValidationStatus.VALID }
            : {}),
        },
        orderBy: { revision: 'desc' },
        include: {
          steps: {
            orderBy: { stepNumber: 'asc' },
            include: {
              tasks: {
                select: {
                  id: true,
                  orderId: true,
                  packageId: true,
                  orderStopId: true,
                  action: true,
                },
              },
              placements: {
                include: { package: true },
                orderBy: { packageId: 'asc' },
              },
            },
          },
        },
      });
      if (!loadPlan) {
        throw new NotFoundException(`Chuyến ${tripNumber} chưa có Load Plan`);
      }
      return loadPlan;
    };

    if (!canReadBranchTrips && typeof this.prisma.$transaction === 'function') {
      return this.prisma.$transaction((tx) => executeRead(tx), {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      });
    }
    return executeRead(this.prisma);
  }

  /**
   * Tạo chuyến đi mới (Lập kế hoạch Trip)
   */
  async create(dto: CreateTripDto, user: Principal) {
    const branchId = requireBranch(user, 'trips.plan', dto.branchId);
    if (!dto.orderIds.length || new Set(dto.orderIds).size !== dto.orderIds.length) throw new BadRequestException('Chọn ít nhất một đơn và không lặp mã đơn.');
    const commandHash = createHash('sha256')
      .update(JSON.stringify(dto))
      .digest('hex');
    const existingCommand = await this.prisma.processedCommand.findUnique({
      where: {
        actorUserId_commandType_idempotencyKey: {
          actorUserId: user.id,
          commandType: 'CREATE_TRIP',
          idempotencyKey: dto.idempotencyKey,
        },
      },
    });
    if (existingCommand) {
      if (existingCommand.requestHash !== commandHash) {
        throw new ConflictException(
          'Idempotency key đã được dùng với nội dung tạo chuyến khác',
        );
      }
      const result = existingCommand.result as { tripId?: unknown } | null;
      if (existingCommand.status === 'COMPLETED' && typeof result?.tripId === 'string') {
        return this.findOne(result.tripId, user);
      }
      throw new ConflictException('Lệnh tạo chuyến với idempotency key này đang xử lý');
    }
    await this.access.tripInputs(user, branchId, dto);
    const plannedStart = new Date(dto.plannedStartTime);
    const plannedEnd = new Date(dto.plannedEndTime);

    if (plannedStart >= plannedEnd) {
      throw new BadRequestException(
        "Thời gian bắt đầu chuyến đi phải trước thời gian kết thúc",
      );
    }

    // 1. Kiểm tra Xe và kiểm tra trùng lịch (BR06)
    const vehicle = await this.prisma.vehicle.findFirst({
      where: { id: dto.vehicleId, status: VehicleStatus.AVAILABLE },
      include: {
        homeBranch: true,
        homeDepotLocation: { select: VEHICLE_HOME_DEPOT_SELECT },
        warehousePresenceLocation: { select: HUB_PLANNING_WAREHOUSE_SELECT },
        vehicleTypeRecord: true,
      },
    });
    if (!vehicle) {
      throw new NotFoundException(`Không tìm thấy xe [${dto.vehicleId}]`);
    }
    if (!vehicle.homeDepotLocation && !vehicle.warehousePresenceLocation) resolveVehiclePlanningStart(vehicle);

    const vehicleOverlap = await this.prisma.trip.findFirst({
      where: {
        vehicleId: dto.vehicleId,
        status: {
          in: [
            TripStatus.PLANNED,
            TripStatus.DISPATCHED,
            TripStatus.IN_PROGRESS,
          ],
        },
        OR: [
          {
            plannedStartTime: { lt: plannedEnd },
            plannedEndTime: { gt: plannedStart },
          },
        ],
      },
    });
    if (vehicleOverlap) {
      throw new ConflictException(
        `Xe ${vehicle.plateNumber} đã được phân công cho chuyến ${vehicleOverlap.tripNumber} trong khung giờ này! (BR06)`,
      );
    }

    // 2. Kiểm tra Tài xế và kiểm tra trùng lịch (BR06)
    const driver = await this.prisma.driver.findFirst({
      where: {
        id: dto.driverId,
        homeBranchId: branchId,
        status: DriverStatus.AVAILABLE,
      },
    });
    if (!driver) {
      throw new NotFoundException(`Không tìm thấy tài xế [${dto.driverId}]`);
    }
    if (licenseValidUntilExclusive(driver.licenseExpiry) <= new Date()) {
      throw new BadRequestException(
        `Bằng lái của tài xế ${driver.fullName} đã hết hạn!`,
      );
    }
    if (licenseValidUntilExclusive(driver.licenseExpiry) < plannedEnd) {
      throw new BadRequestException(
        `Bằng lái của tài xế ${driver.fullName} hết hạn trước khi kết thúc chuyến!`,
      );
    }
    this.assertDriverCanOperateVehicle(driver, vehicle);

    const driverOverlap = await this.prisma.driverAssignment.findFirst({
      where: {
        driverId: dto.driverId,
        ...occupyingAssignment,
        trip: {
          status: {
            in: [
              TripStatus.PLANNED,
              TripStatus.DISPATCHED,
              TripStatus.IN_PROGRESS,
            ],
          },
        },
        startTime: { lt: plannedEnd },
        endTime: { gt: plannedStart },
      },
      include: { trip: true },
    });
    if (driverOverlap) {
      throw new ConflictException(
        `Tài xế ${driver.fullName} đã có lịch chạy chuyến ${driverOverlap.trip.tripNumber} trong khoảng thời gian này! (BR06)`,
      );
    }

    // 3. Tải danh sách đơn hàng được chọn
    const outbound = dto.hubRelayLeg === 'OUTBOUND';
    const recovery = dto.hubPartialRecovery === true;
    if ((outbound || recovery) && (dto.orderIds.length !== 1 || (outbound && recovery))) throw new BadRequestException('Mỗi chuyến đi tiếp hoặc lập lại cần xác định đúng một đơn.');
    const subset = outbound || recovery;
    const selection = outbound ? relayOrdersReady(branchId) : recovery ? recoveryOrdersReady(branchId) : newDispatchOrderWhere;
    const demoScope = withOperationalOrders(await hubDemoCohort(this.prisma));
    const records = await this.prisma.order.findMany({
      where: {
        id: { in: dto.orderIds },
        AND: [planningOrderScope(branchId), demoScope],
        ...selection,
      },
      include: {
        hubRelayLocation: true,
        stops: { orderBy: { sequence: 'asc' } },
        items: {
          include: {
            packages: {
              ...(subset ? { where: recovery ? recoveryPackageReady : relayPackageReady } : {}),
              include: {
                custodyLocation: {
                  select: {
                    id: true,
                    code: true,
                    name: true,
                    address: true,
                    latitude: true,
                    longitude: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    const leg = outbound ? 'OUTBOUND' : records.some(order => order.hubRelayLocationId) ? 'INBOUND' : undefined;
    if (leg && (records.length !== 1 || dto.orderIds.length !== 1 || !records[0]?.hubRelayLocation)) {
      throw new ConflictException('Lập chuyến riêng cho từng chặng trung chuyển của một đơn.');
    }
    const orders = records.map(order => {
      const relay = order.hubRelayLocation;
      if (!leg && !recovery) return order;
      const stockLocationId = outbound ? relay?.id : order.stops.find(stop => stop.type === 'PICKUP')?.locationId;
      return { ...order, status: subset ? OrderStatus.CONFIRMED : order.status,
        stops: order.stops.map(stop => relay && stop.type === (outbound ? 'PICKUP' : 'DELIVERY') ? relayEndpoint(stop, relay) : stop),
        items: subset ? order.items.flatMap(item => {
          const packages = item.packages.filter(pkg => pkg.currentLocationId === stockLocationId);
          return packages.length ? [{ ...item, quantity: packages.length, packages }] : [];
        }) : order.items,
      };
    });

    if (orders.length !== dto.orderIds.length) {
      throw new BadRequestException(
        "Một số đơn hàng không tồn tại trong hệ thống",
      );
    }

    const usesHubOrders = orders.some(isHubOrder);
    if (usesHubOrders) await requireHubDriverAccount(this.prisma, driver.id, branchId);
    const departure = usesHubOrders ? await requireHubVehicleUse(this.prisma, vehicle, branchId) : null;
    const planningStart = departure ? warehousePlanningStart(departure.location, 'CONFIRMED_WAREHOUSE') : resolveVehiclePlanningStart(vehicle);
    const planningTimezone = departure?.location.managingBranch?.timezone ?? vehicle.homeBranch?.timezone ?? 'Asia/Ho_Chi_Minh';
    if (usesHubOrders) {
      await assertHubPlanningOrders(this.prisma, dto.orderIds, 'READY', undefined, leg, branchId, recovery);
      await this.assertHubEndpoints(dto.startLocation, dto.endLocation, planningStart.locationId);
    }
    const driverArrival = await driverArrivalEvidence(this.prisma, this.mapboxService, driver.id, plannedStart, planningStart, usesHubOrders);

    for (const order of orders) {
      assertDispatchableOrder(order);
      if (order.status !== 'CONFIRMED') throw new ConflictException('Chỉ điều phối đơn đã xác nhận');
    }
    if (dto.orderedStopIds && (new Set(dto.orderedStopIds).size !== orders.length * 2 || dto.orderedStopIds.length !== orders.length * 2)) throw new BadRequestException('Phải chọn đủ mỗi điểm lấy/giao đúng một lần');
    // 4. Sắp xếp thứ tự các điểm dừng (Ordered Stops)
    const hubLocationIdByOrderStopId = new Map<string, string>();
    const projectManualStop = (
      stop: OrderWithStopsAndItems['stops'][number],
      order: OrderWithStopsAndItems,
    ): DispatchStopWithItems => {
      if (stop.type === StopType.PICKUP) {
        const readyIds = order.items.flatMap((i) =>
          i.packages
            .filter((p) => p.status === PackageStatus.READY)
            .map((p) => p.id),
        );
        const hub = this.resolveOrderCustodyHubForCargo(order, readyIds);
        if (hub) {
          hubLocationIdByOrderStopId.set(stop.id, hub.id);
          return {
            orderStop: {
              ...stop,
              address: `${hub.name} — ${hub.address}`,
              latitude: hub.latitude,
              longitude: hub.longitude,
            },
            order,
          };
        }
      }
      return { orderStop: stop, order };
    };

    const stopWithItemsList: Array<{ orderStop: OrderWithStopsAndItems['stops'][number]; order: OrderWithStopsAndItems }> = [];

    if (dto.orderedStopIds && dto.orderedStopIds.length > 0) {
      const requiredStopIds = orders.flatMap((order) =>
        order.stops.map((stop) => stop.id),
      );
      if (
        dto.orderedStopIds.length !== requiredStopIds.length ||
        new Set(dto.orderedStopIds).size !== dto.orderedStopIds.length ||
        dto.orderedStopIds.some((id) => !requiredStopIds.includes(id))
      ) {
        throw new BadRequestException(
          'orderedStopIds phải chứa đúng mỗi pickup/delivery một lần',
        );
      }
      // Điều phối viên chủ động sắp xếp thứ tự các stop
      for (const stopId of dto.orderedStopIds) {
        for (const order of orders) {
          const match = order.stops.find((s) => s.id === stopId);
          if (match) {
            stopWithItemsList.push(projectManualStop(match, order));
            break;
          }
        }
      }
    } else {
      // Mặc định: gom tất cả các điểm PICKUP lên trước, sau đó là các điểm DELIVERY
      const pickups: typeof stopWithItemsList = [];
      const deliveries: typeof stopWithItemsList = [];

      for (const order of orders) {
        for (const stop of order.stops) {
          if (stop.type === StopType.PICKUP) {
            pickups.push(projectManualStop(stop, order));
          } else {
            deliveries.push(projectManualStop(stop, order));
          }
        }
      }
      stopWithItemsList.push(...pickups, ...deliveries);
    }

    // 5. Kiểm tra các bất biến cốt lõi (Invariants BR03 & BR04)
    TripsValidator.validatePickupBeforeDelivery(stopWithItemsList);
    TripsValidator.calculateAndValidateLoad(vehicle, stopWithItemsList);

    // 6. Tính cự ly, thời gian và hình tuyến theo mạng đường
    // Điểm bắt đầu là kho đỗ của xe (quyết định lập lịch theo kho)
    const routeCoords: [number, number][] = [
      [planningStart.longitude, planningStart.latitude],
      [dto.startLocation.longitude, dto.startLocation.latitude],
      ...stopWithItemsList.map(
        (s) =>
          [s.orderStop.longitude, s.orderStop.latitude] as [number, number],
      ),
      [dto.endLocation.longitude, dto.endLocation.latitude],
    ];

    const [routeResult, roadMatrix] = await Promise.all([
      this.mapboxService.getRoute(routeCoords), this.mapboxService.getRoadMatrix(routeCoords),
    ]);
    const schedule = await this.manualServiceSchedule(
      stopWithItemsList, roadMatrix.durationsSeconds, plannedStart, plannedEnd, dto.driverId, planningTimezone,
    );

    const spatialValidation = await this.validateSpatialPlan(
      vehicle,
      stopWithItemsList,
      schedule,
      branchId,
      planningTimezone,
    );
    const requiredDurationMinutes =
      routeResult.durationMinutes +
      stopWithItemsList.reduce(
        (sum, item) => sum + item.orderStop.serviceDurationMinutes,
        0,
      );
    if (
      plannedStart.getTime() + requiredDurationMinutes * 60_000 >
      plannedEnd.getTime()
    ) {
      throw new BadRequestException(
        'Khung giờ chuyến không đủ cho thời gian chạy đường bộ và phục vụ tại các điểm dừng',
      );
    }

    // 7. Tạo mã chuyến đi tự động: TRIP-YYYYMMDD-XXXX
    // 8. Thực thi Transaction lưu toàn bộ vào PostgreSQL
    const createdTripId = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_NAMESPACE_TRIP_COMMAND}::int4, hashtext(${`${user.id}:CREATE_TRIP:${dto.idempotencyKey}`})::int4)`;
      const command = await tx.processedCommand.findUnique({
        where: {
          actorUserId_commandType_idempotencyKey: {
            actorUserId: user.id,
            commandType: 'CREATE_TRIP',
            idempotencyKey: dto.idempotencyKey,
          },
        },
      });
      if (command) {
        if (command.requestHash !== commandHash) {
          throw new ConflictException(
            'Idempotency key đã được dùng với nội dung tạo chuyến khác',
          );
        }
        const result = command.result as { tripId?: unknown } | null;
        if (command.status === 'COMPLETED' && typeof result?.tripId === 'string') {
          return result.tripId;
        }
        throw new ConflictException('Lệnh tạo chuyến trước đang xử lý');
      }

      await this.acquireApplicationLocks(
        tx,
        [dto.vehicleId],
        [dto.driverId],
        dto.orderIds,
      );
      await tx.$queryRaw(Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(dto.orderIds)}) ORDER BY id FOR UPDATE`);
      await this.access.tripInputs(user, branchId, dto, tx);
      if (!subset) await this.assertOrdersNotOnActiveTrip(tx, dto.orderIds);
      await assertHubPlanningOrders(tx, dto.orderIds, 'READY', undefined, leg, branchId, recovery);
      if (usesHubOrders) await this.assertHubEndpoints(dto.startLocation, dto.endLocation, planningStart.locationId, tx);
      await assertPlanningCalendar(tx, dto.vehicleId, dto.driverId, plannedStart, plannedEnd);
      if (usesHubOrders) await requireHubDriverAccount(tx, dto.driverId, branchId);
      await assertDriverArrivalCurrent(tx, driverArrival);
      const [
        currentVehicle,
        currentDriver,
        currentOrders,
        lockedVehicleOverlap,
        lockedDriverOverlap,
      ] =
        await Promise.all([
          tx.vehicle.findFirst({
            where: {
              id: dto.vehicleId,
              homeBranchId: vehicle.homeBranchId,
              status: VehicleStatus.AVAILABLE,
              ...(usesHubOrders ? vehicleWithoutReleasedHubTrip : {}),
            },
            include: { vehicleTypeRecord: true, warehousePresenceLocation: { select: HUB_PLANNING_WAREHOUSE_SELECT } },
          }),
          tx.driver.findFirst({
            where: {
              id: dto.driverId,
              homeBranchId: branchId,
              status: DriverStatus.AVAILABLE,
              licenseExpiry: { gte: minimumLicenseDate(new Date(plannedEnd.getTime() - 1)) },
            },
          }),
          tx.order.findMany({
            where: {
              id: { in: dto.orderIds },
              AND: [planningOrderScope(branchId)],
              ...selection,
            },
            select: { id: true, version: true },
          }),
          tx.trip.findFirst({
            where: {
              vehicleId: dto.vehicleId,
              status: { in: ACTIVE_TRIP_STATUSES },
              plannedStartTime: { lt: plannedEnd },
              plannedEndTime: { gt: plannedStart },
            },
            select: { tripNumber: true },
          }),
          tx.driverAssignment.findFirst({
            where: {
              driverId: dto.driverId,
              ...occupyingAssignment,
              trip: { status: { in: ACTIVE_TRIP_STATUSES } },
              startTime: { lt: plannedEnd },
              endTime: { gt: plannedStart },
            },
            include: { trip: { select: { tripNumber: true } } },
          }),
        ]);
      if (!currentVehicle || !currentDriver || currentOrders.length !== dto.orderIds.length) {
        throw new ConflictException(
          'Xe hoặc tài xế không còn khả dụng trong chi nhánh',
        );
      }
      if (
        currentVehicle.updatedAt.getTime() !== vehicle.updatedAt.getTime() ||
        currentVehicle.vehicleTypeRecord.updatedAt.getTime() !==
          vehicle.vehicleTypeRecord.updatedAt.getTime()
      ) {
        throw new ConflictException(
          'Xe hoặc cấu hình loại xe đã thay đổi sau khi kiểm tra tuyến; hãy lập lại phương án',
        );
      }
      const originalOrderVersions = new Map(
        orders.map((order) => [order.id, order.version]),
      );
      if (
        currentOrders.some(
          (order) => originalOrderVersions.get(order.id) !== order.version,
        )
      ) {
        throw new ConflictException(
          'Một số đơn đã thay đổi sau khi kiểm tra tuyến; hãy lập lại phương án',
        );
      }
      if (lockedVehicleOverlap || lockedDriverOverlap) {
        throw new ConflictException(
          `Lịch xe/tài xế đã thay đổi trong lúc tạo chuyến`,
        );
      }
      const approvalId = usesHubOrders ? (await requireHubVehicleUse(tx, currentVehicle, branchId)).approvalId : null;
      if (usesHubOrders) assertHubVehicleAtDepot(currentVehicle, planningStart);
      const [tripNumber] = await this.allocateTripNumbers(tx, 1);
      const trip = await tx.trip.create({
        data: {
          tripNumber,
          managingBranchId: branchId,
          hubRelayLeg: leg,
          vehicleId: dto.vehicleId,

          status: TripStatus.PLANNED,
          plannedStartTime: plannedStart,
          plannedEndTime: plannedEnd,
          totalDistanceKm: routeResult.distanceKm,
          totalDurationMinutes: routeResult.durationMinutes,
          routeGeometry: routeResult.geometry
            ? JSON.stringify(routeResult.geometry)
            : null,
          planningSnapshot: {
            ...(recovery ? { hubPartialRecovery: true } : {}),
            driverArrival,
            orders: currentOrders.map((order) => ({
              id: order.id,
              version: order.version + 1,
            })),
            vehicle: {
              id: currentVehicle.id,
              updatedAt: currentVehicle.updatedAt.toISOString(),
              vehicleTypeUpdatedAt:
                currentVehicle.vehicleTypeRecord.updatedAt.toISOString(),
            },
            driver: {
              id: currentDriver.id,
              updatedAt: currentDriver.updatedAt.toISOString(),
            },
            startLocation: {
              address: dto.startLocation.address,
              latitude: dto.startLocation.latitude,
              longitude: dto.startLocation.longitude,
            },
            endLocation: {
              address: dto.endLocation.address,
              latitude: dto.endLocation.latitude,
              longitude: dto.endLocation.longitude,
            },
          },
          notes: dto.notes,
        },
      });
      await bindHubVehicleUse(tx, approvalId, trip.id);

      await tx.tripStop.create({
        data: {
          tripId: trip.id,
          sequence: 1,
          stopType: StopType.DEPOT_START,
          locationId: dto.startLocation.locationId,
          address: dto.startLocation.address,
          latitude: dto.startLocation.latitude,
          longitude: dto.startLocation.longitude,
        },
      });

      // Tạo TripStops & StopTasks
      for (let i = 0; i < stopWithItemsList.length; i++) {
        const item = stopWithItemsList[i];
        const isPickup = item.orderStop.type === StopType.PICKUP;
        const relay = leg ? records[0]?.hubRelayLocation : null;
        if (item.orderStop.latitude === undefined || item.orderStop.longitude === undefined) {
          throw new BadRequestException('Điểm dừng thiếu tọa độ');
        }

        const tripStop = await tx.tripStop.create({
          data: {
            tripId: trip.id,
            sequence: i + 2,
            stopType: item.orderStop.type,
            hubLocationId: isPickup
              ? (hubLocationIdByOrderStopId.get(item.orderStop.id) ?? null)
              : null,
            address: item.orderStop.address,
            locationId: item.orderStop.locationId,
            latitude: item.orderStop.latitude,
            longitude: item.orderStop.longitude,
            contactName: relay && item.orderStop.locationId === relay.id ? relay.name : item.orderStop.contactName,
            contactPhone: relay && item.orderStop.locationId === relay.id ? null : item.orderStop.contactPhone,
            ...schedule[i],
          },
        });

        for (const line of item.order.items) {
          for (const pkg of line.packages.filter(
            (p) => p.status === PackageStatus.READY,
          )) {
            let allocation = await tx.allocation.findFirst({ where: { tripId: trip.id, packageId: pkg.id } });
            if (!allocation) allocation = await tx.allocation.create({ data: { tripId: trip.id, orderItemId: line.id, packageId: pkg.id, allocatedQuantity: 1, status: 'ACTIVE', legNumber: outbound ? 2 : 1 } });
            await tx.stopTask.create({ data: { tripStopId: tripStop.id, allocationId: allocation.id, orderId: item.order.id, packageId: pkg.id, orderStopId: item.orderStop.id, action: isPickup ? TaskAction.LOAD : TaskAction.UNLOAD, plannedQuantity: 1 } });
          }
        }
      }
      const manualReadyPackageIds = orders.flatMap((order) =>
        order.items.flatMap((line) =>
          line.packages
            .filter((pkg) => pkg.status === PackageStatus.READY)
            .map((pkg) => pkg.id),
        ),
      );
      if (manualReadyPackageIds.length > 0) {
        const allocated = await tx.package.updateMany({
          where: {
            id: { in: manualReadyPackageIds },
            status: PackageStatus.READY,
          },
          data: { status: 'ALLOCATED', version: { increment: 1 } },
        });
        if (allocated.count !== manualReadyPackageIds.length) throw new ConflictException('Kiện sẵn sàng đã thay đổi khi phân chuyến.');
      }

      await tx.tripStop.create({
        data: {
          tripId: trip.id,
          sequence: stopWithItemsList.length + 2,
          stopType: StopType.DEPOT_END,
          locationId: dto.endLocation.locationId,
          address: dto.endLocation.address,
          latitude: dto.endLocation.latitude,
          longitude: dto.endLocation.longitude,
        },
      });

      await this.persistValidatedLoadPlan(
        tx,
        trip.id,
        dto.vehicleId,
        orders,
        spatialValidation,
        branchId,
      );

      // Phân công tài xế
      await tx.driverAssignment.create({
        data: {
          tripId: trip.id,
          driverId: dto.driverId,
          startTime: plannedStart,
          endTime: plannedEnd,
          role: "PRIMARY",
        },
      });
      await tx.resourceReservation.createMany({
        data: [
          {
            tripId: trip.id,
            vehicleId: dto.vehicleId,
            startsAt: plannedStart,
            endsAt: plannedEnd,
            status: ReservationStatus.HELD,
          },
          {
            tripId: trip.id,
            driverId: dto.driverId,
            startsAt: plannedStart,
            endsAt: plannedEnd,
            status: ReservationStatus.HELD,
          },
        ],
      });

      // Cập nhật trạng thái các đơn hàng sang ASSIGNED
      const updatedOrders = await tx.order.updateMany({
        where: {
          id: { in: dto.orderIds },
          ...(!outbound ? { branchId } : {}),
          status: outbound ? OrderStatus.IN_TRANSIT : recovery ? { in: [OrderStatus.ASSIGNED, OrderStatus.IN_TRANSIT] } : OrderStatus.CONFIRMED,
        },
        data: { ...(!subset ? { status: OrderStatus.ASSIGNED } : {}), version: { increment: 1 } },
      });
      if (updatedOrders.count !== dto.orderIds.length) {
        throw new ConflictException(
          'Một số đơn không còn CONFIRMED hoặc đã thay đổi chi nhánh',
        );
      }

      await tx.processedCommand.create({
        data: {
          actorUserId: user.id,
          commandType: 'CREATE_TRIP',
          idempotencyKey: dto.idempotencyKey,
          requestHash: commandHash,
          status: 'COMPLETED',
          result: { tripId: trip.id },
        },
      });
      await this.outbox.enqueue(
        {
          aggregateType: 'Trip',
          aggregateId: trip.id,
          aggregateVersion: trip.version,
          eventType: 'TRIP_CREATED',
          payload: { tripId: trip.id, branchId },
        },
        tx,
      );

      return trip.id;
    }, { timeout: 60_000 });

    return this.findOne(createdTripId, user);
  }

  async updatePlan(
    id: string,
    dto: UpdateTripPlanDto,
    user: Principal,
  ) {
    const existing = await this.findOne(id, user);
    this.assertTripAccess(existing, user);
    const saved = existing.planningSnapshot;
    if (existing.hubRelayLeg || (saved && typeof saved === 'object' && !Array.isArray(saved) && saved.hubPartialRecovery === true)) {
      throw new ConflictException('Để thay đổi chuyến chở một phần đơn chưa xuất kiện, hãy hủy chuyến và lập lại.');
    }
    if (
      existing.status !== TripStatus.DRAFT &&
      existing.status !== TripStatus.PLANNED
    ) {
      throw new ConflictException('Chỉ được chỉnh kế hoạch của chuyến DRAFT/PLANNED');
    }
    if (existing.version !== dto.expectedVersion) {
      throw new ConflictException('Trip Plan đã thay đổi; hãy tải lại trước khi sửa');
    }
    const plannedStart = new Date(dto.plannedStartTime);
    const plannedEnd = new Date(dto.plannedEndTime);
    if (plannedStart >= plannedEnd) {
      throw new BadRequestException('Thời gian bắt đầu phải trước thời gian kết thúc');
    }
    const branchId = existing.managingBranchId ?? existing.vehicle.homeBranchId;
    resolveBranchScope(user, branchId);
    const borrowedVehicle = existing.vehicle.homeBranchId !== branchId;
    if (borrowedVehicle && dto.vehicleId !== existing.vehicleId) {
      throw new ConflictException('Hãy hủy kế hoạch hiện tại và lập chuyến mới để đổi xe đã được duyệt sử dụng liên chi nhánh.');
    }
    const orderIds = Array.from(
      new Set(
        existing.stops.flatMap((stop) =>
          stop.tasks
            .map((task) => task.orderId)
            .filter((orderId): orderId is string => typeof orderId === 'string'),
        ),
      ),
    );
    const [vehicle, driver, fullOrders] = await Promise.all([
      this.prisma.vehicle.findFirst({
        where: {
          id: dto.vehicleId,
          status: VehicleStatus.AVAILABLE,
          OR: [{ homeBranchId: branchId }, hubPlanningVehicleWhere(branchId),
            { hubUseApprovals: { some: { tripId: id, recipientBranchId: branchId } } }],
        },
        include: {
          homeBranch: true,
          homeDepotLocation: { select: VEHICLE_HOME_DEPOT_SELECT },
          warehousePresenceLocation: { select: HUB_PLANNING_WAREHOUSE_SELECT },
          vehicleTypeRecord: true,
        },
      }),
      this.prisma.driver.findFirst({
        where: {
          id: dto.driverId,
          homeBranchId: branchId,
          status: DriverStatus.AVAILABLE,
          licenseExpiry: { gt: plannedEnd },
        },
      }),
      this.prisma.order.findMany({
        where: { id: { in: orderIds }, AND: [planningOrderScope(branchId)], status: OrderStatus.ASSIGNED },
        include: { stops: true, items: { include: { packages: true } }, packages: true },
      }),
    ]);
    if (!vehicle || !driver || fullOrders.length !== orderIds.length) {
      throw new ConflictException('Xe, tài xế hoặc đơn không còn hợp lệ để sửa kế hoạch');
    }
    this.assertDriverCanOperateVehicle(driver, vehicle);
    const usesHubOrders = fullOrders.some(isHubOrder);
    if (usesHubOrders) await requireHubDriverAccount(this.prisma, driver.id, branchId);
    if (!usesHubOrders && vehicle.homeBranchId !== branchId) throw new ConflictException('Xe khác chi nhánh chỉ dùng cho chuyến liên kho.');
    const departure = usesHubOrders ? await requireHubVehicleUse(this.prisma, vehicle, branchId, borrowedVehicle ? id : null) : null;
    const planningStart = departure ? warehousePlanningStart(departure.location, 'CONFIRMED_WAREHOUSE') : resolveVehiclePlanningStart(vehicle);
    const planningTimezone = departure?.location.managingBranch?.timezone ?? vehicle.homeBranch?.timezone ?? 'Asia/Ho_Chi_Minh';
    if (usesHubOrders) {
      await this.assertHubEndpoints(dto.startLocation, dto.endLocation, planningStart.locationId);
      await assertHubPlanningOrders(this.prisma, orderIds, 'ALLOCATED', id);
    }
    // A split Trip owns a subset of the Order. Project its manifest for validation only;
    // never rewrite OrderItem.quantity or include packages assigned to another Trip.
    const packageIds = new Set(existing.stops.flatMap(stop => stop.tasks.flatMap(task => task.packageId ? [task.packageId] : [])));
    const orders = fullOrders.map(order => {
      const items = order.items.flatMap(item => {
        const packages = item.packages.filter(pkg => packageIds.has(pkg.id));
        return packages.length ? [{ ...item, packages, quantity: packages.length }] : [];
      });
      if (!items.length) throw new ConflictException('Trip cần đối soát Package trước khi sửa kế hoạch');
      return { ...order, items };
    });
    const driverArrival = await driverArrivalEvidence(this.prisma, this.mapboxService, driver.id, plannedStart, planningStart, Boolean(departure));
    const requiredStopIds = orders.flatMap((order) => order.stops.map((stop) => stop.id));
    if (
      dto.orderedStopIds.length !== requiredStopIds.length ||
      new Set(dto.orderedStopIds).size !== requiredStopIds.length ||
      dto.orderedStopIds.some((stopId) => !requiredStopIds.includes(stopId))
    ) {
      throw new BadRequestException(
        'orderedStopIds phải chứa đúng mỗi pickup/delivery một lần',
      );
    }
    const stopWithItems: DispatchStopWithItems[] = dto.orderedStopIds.map((stopId) => {
      for (const order of orders) {
        const orderStop = order.stops.find((stop) => stop.id === stopId);
        if (orderStop) return { orderStop, order };
      }
      throw new BadRequestException(`Không tìm thấy điểm dừng [${stopId}]`);
    });
    TripsValidator.validatePickupBeforeDelivery(stopWithItems);
    TripsValidator.calculateAndValidateLoad(vehicle, stopWithItems);
    const routeCoordinates: [number, number][] = [
      [planningStart.longitude, planningStart.latitude],
      [dto.startLocation.longitude, dto.startLocation.latitude],
      ...stopWithItems.map(
        (item) => [item.orderStop.longitude, item.orderStop.latitude] as [number, number],
      ),
      [dto.endLocation.longitude, dto.endLocation.latitude],
    ];
    const [route, matrix] = await Promise.all([this.mapboxService.getRoute(routeCoordinates), this.mapboxService.getRoadMatrix(routeCoordinates)]);
    const schedule = await this.manualServiceSchedule(
      stopWithItems, matrix.durationsSeconds, plannedStart, plannedEnd, dto.driverId, planningTimezone, id,
    );
    const spatial = await this.validateSpatialPlan(vehicle, stopWithItems, schedule, branchId, planningTimezone);
    const requiredDurationMinutes =
      route.durationMinutes +
      stopWithItems.reduce(
        (sum, item) => sum + item.orderStop.serviceDurationMinutes,
        0,
      );
    if (plannedStart.getTime() + requiredDurationMinutes * 60_000 > plannedEnd.getTime()) {
      throw new BadRequestException('Khung giờ mới không đủ cho tuyến và thời gian phục vụ');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_NAMESPACE_TRIP_COMMAND}::int4, hashtext(${`UPDATE_TRIP:${id}`})::int4)`;
      await this.acquireApplicationLocks(tx, [dto.vehicleId], [dto.driverId], orderIds);
      if (usesHubOrders) await tx.$queryRaw`SELECT id FROM vehicles WHERE id=${dto.vehicleId} FOR SHARE`;
      await assertHubPlanningOrders(tx, orderIds, 'ALLOCATED', id);
      if (usesHubOrders) await this.assertHubEndpoints(dto.startLocation, dto.endLocation, planningStart.locationId, tx);
      await assertPlanningCalendar(tx, dto.vehicleId, dto.driverId, plannedStart, plannedEnd, id);
      if (usesHubOrders) await requireHubDriverAccount(tx, dto.driverId, branchId);
      await assertDriverArrivalCurrent(tx, driverArrival);
      const [currentTrip, currentVehicle, currentDriver, currentOrders] = await Promise.all([
        tx.trip.findUnique({ where: { id }, select: { version: true, status: true } }),
        tx.vehicle.findFirst({
          where: { id: dto.vehicleId, homeBranchId: vehicle.homeBranchId, status: VehicleStatus.AVAILABLE,
            ...(usesHubOrders ? vehicleWithoutReleasedHubTrip : {}) },
          include: { vehicleTypeRecord: true, warehousePresenceLocation: { select: HUB_PLANNING_WAREHOUSE_SELECT } },
        }),
        tx.driver.findFirst({
          where: {
            id: dto.driverId,
            homeBranchId: branchId,
            status: DriverStatus.AVAILABLE,
            licenseExpiry: { gt: plannedEnd },
          },
        }),
        tx.order.findMany({
          where: { id: { in: orderIds }, AND: [planningOrderScope(branchId)], status: OrderStatus.ASSIGNED },
          select: { id: true, version: true },
        }),
      ]);
      if (
        !currentTrip ||
        currentTrip.version !== dto.expectedVersion ||
        (currentTrip.status !== TripStatus.DRAFT &&
          currentTrip.status !== TripStatus.PLANNED) ||
        !currentVehicle ||
        !currentDriver ||
        currentOrders.length !== orderIds.length
      ) {
        throw new ConflictException('Trip Plan hoặc tài nguyên đã thay đổi trong lúc sửa');
      }
      if (
        currentVehicle.updatedAt.getTime() !== vehicle.updatedAt.getTime() ||
        currentVehicle.vehicleTypeRecord.updatedAt.getTime() !==
          vehicle.vehicleTypeRecord.updatedAt.getTime()
      ) {
        throw new ConflictException(
          'Xe hoặc cấu hình loại xe đã thay đổi trong lúc sửa chuyến; hãy thử lại',
        );
      }
      const originalVersions = new Map(orders.map((order) => [order.id, order.version]));
      if (currentOrders.some((order) => originalVersions.get(order.id) !== order.version)) {
        throw new ConflictException('Đơn hàng đã thay đổi trong lúc sửa Trip Plan');
      }
      const [vehicleOverlap, driverOverlap] = await Promise.all([
        tx.trip.findFirst({
          where: {
            id: { not: id },
            vehicleId: dto.vehicleId,
            status: { in: ACTIVE_TRIP_STATUSES },
            plannedStartTime: { lt: plannedEnd },
            plannedEndTime: { gt: plannedStart },
          },
        }),
        tx.driverAssignment.findFirst({
          where: {
            tripId: { not: id },
            driverId: dto.driverId,
            ...occupyingAssignment,
            trip: { status: { in: ACTIVE_TRIP_STATUSES } },
            startTime: { lt: plannedEnd },
            endTime: { gt: plannedStart },
          },
        }),
      ]);
      if (vehicleOverlap || driverOverlap) {
        throw new ConflictException('Lịch xe hoặc tài xế bị trùng với chuyến khác');
      }
      if (usesHubOrders) {
        const approval = await requireHubVehicleUse(tx, currentVehicle, branchId, borrowedVehicle ? id : null);
        assertHubVehicleAtDepot(currentVehicle, planningStart);
        if (!borrowedVehicle) await bindHubVehicleUse(tx, approval.approvalId, id);
      }

      const tripStopIdByOrderStopId = new Map<string, string>();
      for (const stop of existing.stops) {
        for (const task of stop.tasks) {
          if (task.orderStopId) {
            tripStopIdByOrderStopId.set(task.orderStopId, stop.id);
          }
        }
      }
      await tx.tripStop.updateMany({
        where: { tripId: id },
        data: { sequence: { increment: 10_000 } },
      });
      const startStop = existing.stops.find((stop) => stop.stopType === StopType.DEPOT_START);
      const endStop = existing.stops.find((stop) => stop.stopType === StopType.DEPOT_END);
      if (startStop) {
        await tx.tripStop.update({
          where: { id: startStop.id },
          data: { sequence: 1, ...dto.startLocation },
        });
      } else {
        await tx.tripStop.create({
          data: {
            tripId: id,
            sequence: 1,
            stopType: StopType.DEPOT_START,
            ...dto.startLocation,
          },
        });
      }
      for (let index = 0; index < dto.orderedStopIds.length; index++) {
        const tripStopId = tripStopIdByOrderStopId.get(dto.orderedStopIds[index]);
        if (!tripStopId) throw new ConflictException('Trip Stop không còn khớp Order Stop');
        await tx.tripStop.update({
          where: { id: tripStopId },
          data: { sequence: index + 2, ...schedule[index] },
        });
      }
      if (endStop) {
        await tx.tripStop.update({
          where: { id: endStop.id },
          data: { sequence: dto.orderedStopIds.length + 2, ...dto.endLocation },
        });
      } else {
        await tx.tripStop.create({
          data: {
            tripId: id,
            sequence: dto.orderedStopIds.length + 2,
            stopType: StopType.DEPOT_END,
            ...dto.endLocation,
          },
        });
      }
      const latestLoadPlan = await tx.loadPlan.findFirst({
        where: { tripId: id },
        orderBy: { revision: 'desc' },
        select: { revision: true },
      });
      await this.persistValidatedLoadPlan(
        tx,
        id,
        dto.vehicleId,
        orders,
        spatial,
        branchId,
        (latestLoadPlan?.revision ?? 0) + 1,
        undefined,
        new Map(),
        false,
        dto.expectedVersion + 1,
      );
      await tx.driverAssignment.updateMany({
        where: { tripId: id, role: 'PRIMARY' },
        data: {
          driverId: dto.driverId,
          startTime: plannedStart,
          endTime: plannedEnd,
        },
      });
      await tx.resourceReservation.deleteMany({ where: { tripId: id, status: { not: ReservationStatus.RELEASED } } });
      await tx.resourceReservation.createMany({
        data: [
          {
            tripId: id,
            vehicleId: dto.vehicleId,
            startsAt: plannedStart,
            endsAt: plannedEnd,
            status: ReservationStatus.HELD,
          },
          {
            tripId: id,
            driverId: dto.driverId,
            startsAt: plannedStart,
            endsAt: plannedEnd,
            status: ReservationStatus.HELD,
          },
        ],
      });
      const updated = await tx.trip.updateMany({
        where: { id, version: dto.expectedVersion, status: currentTrip.status },
        data: {
          vehicleId: dto.vehicleId,
          plannedStartTime: plannedStart,
          plannedEndTime: plannedEnd,
          totalDistanceKm: route.distanceKm,
          totalDurationMinutes: route.durationMinutes,
          routeGeometry: route.geometry ? JSON.stringify(route.geometry) : null,
          notes: dto.notes,
          approvedPlanVersion: null,
          approvedPlanById: null,
          approvedPlanAt: null,
          planningSnapshot: {
            driverArrival,
            orders: currentOrders,
            vehicle: {
              id: currentVehicle.id,
              updatedAt: currentVehicle.updatedAt.toISOString(),
              vehicleTypeUpdatedAt:
                currentVehicle.vehicleTypeRecord.updatedAt.toISOString(),
            },
            driver: {
              id: currentDriver.id,
              updatedAt: currentDriver.updatedAt.toISOString(),
            },
            startLocation: {
              address: dto.startLocation.address,
              latitude: dto.startLocation.latitude,
              longitude: dto.startLocation.longitude,
            },
            endLocation: {
              address: dto.endLocation.address,
              latitude: dto.endLocation.latitude,
              longitude: dto.endLocation.longitude,
            },
          },
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        throw new ConflictException('Trip Plan đã bị request khác cập nhật');
      }
      await this.outbox.enqueue(
        {
          aggregateType: 'Trip',
          aggregateId: id,
          aggregateVersion: dto.expectedVersion + 1,
          eventType: 'TRIP_PLAN_UPDATED',
          payload: { tripId: id, branchId, updatedBy: user.id },
        },
        tx,
      );
    });
    return this.findOne(id, user);
  }

  private async driverReplacementTrip(db: Prisma.TransactionClient, id: string, user: Principal) {
    const trip = await db.trip.findFirst({
      where: { id, AND: [tripFilter(user, 'trips.publish'), hubExecutionTripFilter] },
      include: {
        managingBranch: { select: { id: true, timezone: true } },
        vehicle: { include: { vehicleTypeRecord: true, warehousePresenceLocation: { select: HUB_PLANNING_WAREHOUSE_SELECT } } },
        assignments: { where: { role: 'PRIMARY' } },
        stops: { orderBy: { sequence: 'asc' }, include: { tasks: { where: { cancelledAt: null } } } },
      },
    });
    if (!trip?.managingBranch) throw new NotFoundException('Không tìm thấy chuyến liên kho trong phạm vi được cấp.');
    assertPermission(user, 'trips.publish', trip.managingBranch.id);
    return { ...trip, branch: trip.managingBranch };
  }

  private async prepareDriverReplacement(
    db: Prisma.TransactionClient, trip: Awaited<ReturnType<TripsService['driverReplacementTrip']>>, user: Principal,
  ) {
    const primary = trip.assignments[0];
    const previouslyRejected = primary?.status === 'REJECTED' && !!primary.rejectionReason?.trim() && !!primary.respondedAt;
    if (trip.status !== TripStatus.DISPATCHED || trip.actualStartTime || trip.actualEndTime ||
        trip.approvedPlanVersion === null || trip.assignments.length !== 1 || !primary || primary.actualEndTime ||
        (primary.status !== 'ACCEPTED' && !previouslyRejected) ||
        trip.stops.some(stop => stop.actualDepartureTime)) {
      throw new ConflictException('Chỉ đổi tài xế chính của chuyến đã phát hành và chưa xuất phát.');
    }
    const [handled, custody, session, pendingCancel, event] = await Promise.all([
      db.stopTask.count({ where: { tripStop: { tripId: trip.id }, actualQuantity: { gt: 0 } } }),
      db.package.count({ where: { currentTripId: trip.id } }),
      db.driverExecutionSession.count({ where: { tripId: trip.id } }),
      db.stopTask.count({ where: { tripStop: { tripId: trip.id }, cancelledAt: null, order: { hubCancelReason: { not: null } } } }),
      db.packageEvent.findFirst({ where: { tripId: trip.id, eventType: { in: ['HANDED_OVER', 'DEPARTED', 'WAREHOUSE_RECEIVED', 'WAREHOUSE_DISCREPANCY'] } }, select: { id: true } }),
    ]);
    if (handled || custody || session || pendingCancel || event) {
      throw new ConflictException('Chuyến có hoạt động giao nhận hoặc yêu cầu hủy đang xử lý. Cần đối soát hàng tại kho trước khi đổi tài xế.');
    }
    const snapshot = this.parsePlanningSnapshot(trip.planningSnapshot);
    if (snapshot.companyWide) assertCompanyPermission(user, 'trips.publish');
    const depot = trip.stops.find(stop => stop.stopType === StopType.DEPOT_START);
    if (!depot?.locationId || snapshot.vehicle.id !== trip.vehicleId || snapshot.driver.id !== primary.driverId) {
      throw new ConflictException('Dữ liệu xe, kho xuất phát hoặc tài xế không khớp kế hoạch đã duyệt.');
    }
    if (trip.vehicle.status !== VehicleStatus.AVAILABLE ||
        trip.vehicle.updatedAt.toISOString() !== snapshot.vehicle.updatedAt ||
        trip.vehicle.vehicleTypeRecord.updatedAt.toISOString() !== snapshot.vehicle.vehicleTypeUpdatedAt) {
      throw new ConflictException('Xe đã thay đổi kể từ khi lập kế hoạch. Hãy kiểm tra lại chuyến.');
    }
    assertHubVehicleAtDepot(trip.vehicle, { ...depot, locationId: depot.locationId });
    await requireHubVehicleUse(db, trip.vehicle, trip.branch.id, trip.id);
    const loadPlan = await this.requireValidatedTripLoadPlan(db, trip.id, trip.approvedPlanVersion, trip.stops, true);
    return { primary, previouslyRejected, depot, loadPlan };
  }

  private async verifyReplacementDriver(
    db: Prisma.TransactionClient, trip: Awaited<ReturnType<TripsService['driverReplacementTrip']>>,
    driver: DriverRecord, depot: { locationId: string | null; latitude: number; longitude: number },
    evidence?: Awaited<ReturnType<typeof driverArrivalEvidence>>,
  ) {
    this.assertDriverCanOperateVehicle(driver, trip.vehicle);
    if (driver.licenseExpiry <= trip.plannedEndTime) {
      throw new ConflictException('Bằng lái không còn hiệu lực đến hết chuyến.');
    }
    const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: trip.branch.timezone });
    if (!driver.allowsOvernight && localDay.format(trip.plannedStartTime) !== localDay.format(trip.plannedEndTime)) {
      throw new ConflictException('Tài xế không nhận lịch qua đêm.');
    }
    if (driver.strictHomeLocation && !isDriverCompatibleWithVehicleSlot({
      driver: { license_class: driver.licenseClass, home_location_id: driver.homeLocationId,
        home_province_code: driver.homeProvinceCode, strict_home_location: true },
      vehicle: { payload_limit_kg: Number(trip.vehicle.vehicleTypeRecord.payloadCapacityKg),
        vehicle_type: trip.vehicle.vehicleTypeRecord.name, depot: { id: depot.locationId ?? '',
          province_code: trip.vehicle.warehousePresenceLocation?.provinceCode } },
    })) {
      throw new ConflictException('Kho xuất phát không khớp điểm hoặc tỉnh đã cấu hình cho tài xế.');
    }
    await assertPlanningCalendar(db, trip.vehicleId, driver.id, trip.plannedStartTime, trip.plannedEndTime, trip.id);
    const arrival = evidence ?? await driverArrivalEvidence(db, this.mapboxService, driver.id, trip.plannedStartTime, depot);
    const readyAt = Math.max(Date.parse(arrival.readyAt), Date.now());
    if (readyAt + arrival.travelSeconds * 1000 > trip.plannedStartTime.getTime()) {
      throw new ConflictException('Tài xế không còn đủ thời gian tới kho trước giờ xuất phát.');
    }
    await assertReplacementDriverSchedule(db, trip, driver.id, trip.branch.timezone, Date.parse(arrival.readyAt), arrival.travelSeconds);
    return arrival;
  }

  async replacementDriverCandidates(id: string, user: Principal) {
    const trip = await this.driverReplacementTrip(this.prisma, id, user);
    const { primary, depot } = await this.prepareDriverReplacement(this.prisma, trip, user);
    const response = { version: trip.version, currentDriverId: primary.driverId,
      ...(primary.status === 'REJECTED' ? { rejectedDriverId: primary.driverId } : {}) };
    if (trip.plannedStartTime.getTime() <= Date.now()) return { ...response, candidates: [] };
    const drivers = await this.prisma.driver.findMany({
      where: { ...driverWithHubAccount(trip.branch.id), status: DriverStatus.AVAILABLE,
        id: { not: primary.driverId }, licenseExpiry: { gt: trip.plannedEndTime } },
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
    });
    const candidates: { id: string; fullName: string; licenseClass: string; travelSeconds: number }[] = [];
    for (const driver of drivers) {
      try {
        const proof = await this.verifyReplacementDriver(this.prisma, trip, driver, depot);
        candidates.push({ id: driver.id, fullName: driver.fullName, licenseClass: driver.licenseClass, travelSeconds: proof.travelSeconds });
      } catch (error) {
        if (!(error instanceof ConflictException || error instanceof BadRequestException)) throw error;
      }
    }
    candidates.sort((a, b) => a.travelSeconds - b.travelSeconds || a.fullName.localeCompare(b.fullName, 'vi'));
    return { ...response, candidates };
  }

  async replaceTripDriver(id: string, dto: ReplaceTripDriverDto, user: Principal) {
    const initial = await this.driverReplacementTrip(this.prisma, id, user);
    const reason = dto.reason?.trim();
    if (dto.reason !== undefined && (!reason || reason.length > 1000)) throw new BadRequestException('Lý do đổi tài xế không hợp lệ.');
    const correlationId = `driver-replacement:${id}:${dto.expectedVersion}`;
    if (this.parsePlanningSnapshot(initial.planningSnapshot).companyWide) assertCompanyPermission(user, 'trips.publish');
    const checkReplay = async (db: Prisma.TransactionClient) => {
      const entry = await db.auditLog.findFirst({
        where: { entityType: 'Trip', entityId: id, action: 'TRIP_DRIVER_REPLACED', correlationId, actorUserId: user.id,
          changeSummary: { path: ['driverId'], equals: dto.driverId } },
        select: { changeSummary: true },
      });
      const summary = entry?.changeSummary;
      const priorReason = summary && typeof summary === 'object' && !Array.isArray(summary) ? summary.requestedReason : undefined;
      return entry && (priorReason ?? undefined) === reason ? { tripId: id, version: dto.expectedVersion + 1 } : null;
    };
    if (initial.version !== dto.expectedVersion) {
      const replay = await checkReplay(this.prisma);
      if (replay) return replay;
      throw new ConflictException('Chuyến đã đổi phiên bản. Hãy tải lại để chọn tài xế.');
    }
    const { primary: original, previouslyRejected, depot } = await this.prepareDriverReplacement(this.prisma, initial, user);
    if (!previouslyRejected && !reason) throw new BadRequestException('Cần nhập lý do đổi tài xế.');
    const driver = await this.prisma.driver.findFirst({
      where: { ...driverWithHubAccount(initial.branch.id), id: dto.driverId, NOT: { id: original.driverId } },
    });
    if (!driver) throw new ConflictException('Tài xế thay thế không đủ điều kiện trong chi nhánh.');
    // Routing runs before the transaction. The shift proof is checked again under lock.
    const evidence = await this.verifyReplacementDriver(this.prisma, initial, driver, depot);
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM trips WHERE id = ${id} FOR UPDATE`;
      await this.acquireApplicationLocks(tx, [initial.vehicleId], [original.driverId, driver.id], []);
      await tx.$queryRaw`SELECT id FROM driver_assignments WHERE "tripId"=${id} ORDER BY id FOR UPDATE`;
      const trip = await this.driverReplacementTrip(tx, id, user);
      if (trip.version !== dto.expectedVersion) {
        const replay = await checkReplay(tx);
        if (replay) return replay;
        throw new ConflictException('Chuyến đã đổi phiên bản. Hãy tải lại để chọn tài xế.');
      }
      const { primary, previouslyRejected: legacyRejection, depot: lockedDepot, loadPlan } = await this.prepareDriverReplacement(tx, trip, user);
      if (primary.id !== original.id || primary.version !== original.version) throw new ConflictException('Phân công đã thay đổi. Hãy tải lại chuyến.');
      await tx.$queryRaw`SELECT id FROM driver_shifts WHERE id = ${evidence.shiftId} FOR SHARE`;
      const current = await tx.driver.findFirst({ where: {
        id: driver.id, NOT: { id: primary.driverId }, ...driverWithHubAccount(trip.branch.id),
      } });
      if (!current || lockedDepot.latitude !== evidence.depotLatitude || lockedDepot.longitude !== evidence.depotLongitude) {
        throw new ConflictException('Hồ sơ tài xế hoặc kho xuất phát đã thay đổi.');
      }
      await assertDriverArrivalCurrent(tx, evidence, current.id);
      await this.verifyReplacementDriver(tx, trip, current, lockedDepot, evidence);
      const reservations = await tx.resourceReservation.findMany({ where: {
        tripId: id, status: { in: ['HELD', 'ACTIVE', 'COMMITTED'] },
      } });
      const vehicleBooking = reservations.find(booking => booking.vehicleId === trip.vehicleId && !booking.driverId);
      if (!vehicleBooking || reservations.length !== (legacyRejection ? 1 : 2) ||
          vehicleBooking.startsAt.getTime() !== trip.plannedStartTime.getTime() ||
          vehicleBooking.endsAt.getTime() !== trip.plannedEndTime.getTime()) {
        throw new ConflictException('Chưa đối soát được giữ chỗ xe và tài xế hiện tại.');
      }
      if (!legacyRejection) await releaseDriverReservation(tx, { tripId: id, driverId: primary.driverId,
        startTime: primary.startTime, endTime: primary.endTime });
      const version = trip.version + 1;
      const snapshot = trip.planningSnapshot;
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
        throw new ConflictException('Thiếu dữ liệu kế hoạch đã phát hành.');
      }
      await tx.trip.update({ where: { id }, data: {
        status: TripStatus.PLANNED, version, approvedPlanVersion: null, approvedPlanById: null, approvedPlanAt: null,
        planningSnapshot: { ...snapshot, driver: { id: current.id, updatedAt: current.updatedAt.toISOString() },
          driverArrival: evidence, replacementDriverAssignment: true },
      } });
      // Keep the former assignment and any historical response for audit.
      await tx.driverAssignment.update({ where: { id: primary.id }, data: { role: formerPrimaryRole,
        status: legacyRejection ? 'REJECTED' : 'CANCELLED', version: { increment: 1 } } });
      const assignment = await tx.driverAssignment.create({ data: {
        tripId: id, driverId: current.id, startTime: primary.startTime, endTime: primary.endTime,
        startStopId: primary.startStopId, endStopId: primary.endStopId, role: 'PRIMARY', status: 'ASSIGNED',
      } });
      await tx.resourceReservation.update({ where: { id: vehicleBooking.id }, data: { status: ReservationStatus.HELD } });
      await tx.resourceReservation.create({ data: {
        tripId: id, driverId: current.id, startsAt: trip.plannedStartTime, endsAt: trip.plannedEndTime,
        status: ReservationStatus.HELD,
      } });
      // Rebind exactly the validated geometry and steps to the new version, keeping the former publication intact.
      const prior = await tx.loadPlan.findUniqueOrThrow({ where: { id: loadPlan.id },
        include: { steps: { include: { placements: true, tasks: { select: { id: true } } } } } });
      const plan = await tx.loadPlan.create({ data: {
        tripId: id, sourceTripVersion: version, revision: prior.revision + 1,
        initialStateSnapshot: prior.initialStateSnapshot as Prisma.InputJsonValue,
        geometrySnapshot: prior.geometrySnapshot as Prisma.InputJsonValue,
        inputHash: prior.inputHash, validationStatus: prior.validationStatus, validatorVersion: prior.validatorVersion,
        steps: { create: prior.steps.map(step => ({
          stepNumber: step.stepNumber, stopTaskId: step.stopTaskId, operationType: step.operationType, packageId: step.packageId,
          handlingPath: step.handlingPath === null ? Prisma.DbNull : step.handlingPath as Prisma.InputJsonValue,
          validationResult: step.validationResult as Prisma.InputJsonValue,
          tasks: { connect: step.tasks },
          placements: { createMany: { data: step.placements.map(({ id: _id, createdAt: _at, loadPlanStepId: _step, ...placement }) => placement) } },
        })) },
      } });
      await tx.auditLog.create({ data: {
        entityType: 'Trip', entityId: id, action: 'TRIP_DRIVER_REPLACED', performedBy: user.id, actorUserId: user.id, correlationId,
        changeSummary: { version, previousVersion: dto.expectedVersion, formerDriverId: primary.driverId, formerAssignmentId: primary.id,
          formerStatus: primary.status, rejectionReason: primary.rejectionReason, requestedReason: reason ?? null,
          assignmentId: assignment.id, driverId: current.id, loadPlanId: plan.id },
      } });
      await this.outbox.enqueue({ aggregateType: 'Trip', aggregateId: id, aggregateVersion: version,
        eventType: 'TRIP_PLAN_UPDATED', payload: { tripId: id, branchId: trip.branch.id, loadPlanId: plan.id } }, tx);
      await this.outbox.enqueue(this.warehouseTripUpdate(id, version, trip.stops), tx);
      return { tripId: id, version };
    }, { timeout: 20_000 });
  }

  async approvePlan(id: string, dto: PublishTripDto, user: Principal) {
    return this.prisma.$transaction(tx => this.approvePlanInTransaction(tx, id, dto, user, 'BRANCH_REVIEW'));
  }

  private checkApprovalSchedule(trip: {
    vehicleId: string; plannedStartTime: Date; plannedEndTime: Date; planningSnapshot: Prisma.JsonValue;
    assignments: { driverId: string }[];
    stops: { stopType: StopType; plannedArrivalTime: Date | null; plannedDepartureTime: Date | null;
      tasks: { action: TaskAction }[] }[];
  }) {
    const pickup = trip.stops.findIndex(stop => stop.stopType === StopType.PICKUP && stop.tasks.some(task => task.action === TaskAction.LOAD));
    const delivery = trip.stops.findIndex(stop => stop.stopType === StopType.DELIVERY && stop.tasks.some(task => task.action === TaskAction.UNLOAD));
    if (pickup < 0 || delivery <= pickup) {
      throw new ConflictException('Kế hoạch cần có điểm lấy hàng trước điểm giao, kèm thao tác xếp và dỡ.');
    }
    if (trip.plannedStartTime >= trip.plannedEndTime || trip.stops.some(stop => {
      if (stop.stopType !== StopType.PICKUP && stop.stopType !== StopType.DELIVERY) return false;
      return !stop.plannedArrivalTime || !stop.plannedDepartureTime ||
        stop.plannedArrivalTime < trip.plannedStartTime || stop.plannedDepartureTime > trip.plannedEndTime ||
        stop.plannedArrivalTime > stop.plannedDepartureTime;
    })) {
      throw new ConflictException('Lịch chuyến hoặc thời gian tại điểm dừng chưa hợp lệ.');
    }
    const snapshot = this.parsePlanningSnapshot(trip.planningSnapshot);
    if (snapshot.vehicle.id !== trip.vehicleId || snapshot.driver.id !== trip.assignments[0].driverId) {
      throw new ConflictException('Dữ liệu kế hoạch không khớp xe hoặc tài xế đã phân công.');
    }
    return snapshot;
  }

  private async approvePlanInTransaction(
    tx: Prisma.TransactionClient,
    id: string,
    dto: PublishTripDto,
    user: Principal,
    source: 'BRANCH_REVIEW' | 'ADMIN_OPTIMIZATION_APPLY',
  ) {
    const permission = source === 'BRANCH_REVIEW' ? 'trips.approve' : TRIP_SCHEDULE_PUBLISH;
    if (source === 'ADMIN_OPTIMIZATION_APPLY') assertCompanyPermission(user, TRIP_SCHEDULE_PUBLISH);
    const scope = source === 'BRANCH_REVIEW' ? tripFilter(user, 'trips.approve') : {};
    // Serialize approvals and keep the version stable while reading its stops and load plan.
    await tx.$queryRaw`SELECT id FROM trips WHERE id = ${id} FOR UPDATE`;
    const trip = await tx.trip.findFirst({
      where: { id, AND: [scope] },
      include: {
        assignments: { where: { role: 'PRIMARY' } },
        stops: { orderBy: { sequence: 'asc' }, include: { tasks: { where: { cancelledAt: null } } } },
      },
    });
    if (!trip?.managingBranchId) throw new NotFoundException('Không tìm thấy chuyến có chi nhánh quản lý');
    assertPermission(user, permission, trip.managingBranchId);
    if (trip.status !== TripStatus.PLANNED || trip.version !== dto.expectedVersion) {
      throw new ConflictException('Kế hoạch đã thay đổi hoặc chưa ở trạng thái chờ duyệt. Hãy tải lại chuyến.');
    }
    if (trip.assignments.length !== 1) {
      throw new ConflictException('Kế hoạch cần có đúng một tài xế chính trước khi duyệt.');
    }
    const snapshot = this.checkApprovalSchedule(trip);
    const hub = await tx.order.count({
      where: { id: { in: snapshot.orders.map(order => order.id) }, ...hubOrderWhere },
    });
    if (hub > 0) await requireHubDriverAccount(tx, trip.assignments[0].driverId, trip.managingBranchId);
    await this.requireValidatedTripLoadPlan(tx, id, trip.version, trip.stops, hub > 0);
    if (trip.approvedPlanVersion === dto.expectedVersion) return tx.trip.findUniqueOrThrow({ where: { id } });
    const estimate = await findTripCostDraft(tx, trip);
    if ((dto.expectedCostRevision !== undefined && estimate?.revision !== dto.expectedCostRevision) ||
        (estimate?.source === 'MANUAL' && !dto.expectedCostRevision)) {
      throw new ConflictException('Dự toán đã thay đổi. Hãy tải lại và xem dự toán trước khi duyệt.');
    }
    const approvedAt = new Date();
    const result = await tx.trip.updateMany({
      where: { id, managingBranchId: trip.managingBranchId, version: dto.expectedVersion, status: TripStatus.PLANNED, OR: [{ approvedPlanVersion: null }, { approvedPlanVersion: { not: dto.expectedVersion } }] },
      data: { approvedPlanVersion: dto.expectedVersion, approvedPlanById: user.id, approvedPlanAt: approvedAt },
    });
    if (!result.count) {
      throw new ConflictException('Kế hoạch đã thay đổi hoặc chưa sẵn sàng để duyệt');
    }
    if (estimate) {
      const { tripId, planVersion, revision, amountVnd, source, sourceReference, breakdown } = estimate;
      await tx.tripCostEstimate.upsert({
        where: { tripId_planVersion: { tripId, planVersion } },
        create: { tripId, planVersion, revision, amountVnd, source, sourceReference, breakdown: breakdown ?? Prisma.DbNull, approvedAt },
        update: { approvedAt },
      });
    }
    await tx.auditLog.create({ data: { entityType: 'Trip', entityId: id, action: 'TRIP_PLAN_APPROVED', performedBy: user.id, actorUserId: user.id, changeSummary: { version: dto.expectedVersion, branchId: trip.managingBranchId, costEstimateVnd: estimate?.amountVnd.toFixed(4) ?? null, source } } });
    await this.outbox.enqueue({
      aggregateType: 'Trip', aggregateId: id, aggregateVersion: trip.version,
      eventType: 'TRIP_PLAN_APPROVED', payload: { tripId: id, branchId: trip.managingBranchId },
    }, tx);
    return tx.trip.findUniqueOrThrow({ where: { id } });
  }

  private async requireValidatedTripLoadPlan(
    tx: Prisma.TransactionClient,
    tripId: string,
    version: number,
    stops: ReadonlyArray<{ tasks: ReadonlyArray<{ id: string }> }>,
    hub: boolean,
  ) {
    const loadPlan = await tx.loadPlan.findFirst({
      where: { tripId },
      orderBy: { revision: 'desc' },
      include: { steps: { select: { stopTaskId: true, tasks: { select: { id: true } } } } },
    });
    this.checkLoadCoverage(loadPlan, version, stops, hub);
    return loadPlan;
  }

  private checkLoadCoverage(
    loadPlan: { validationStatus: LoadValidationStatus; sourceTripVersion: number | null;
      steps: { stopTaskId: string | null; tasks: { id: string }[] }[] } | null,
    version: number, stops: ReadonlyArray<{ tasks: ReadonlyArray<{ id: string }> }>, hub: boolean,
  ): asserts loadPlan is NonNullable<typeof loadPlan> {
    if (!loadPlan || loadPlan.validationStatus !== LoadValidationStatus.VALID) {
      throw new ConflictException('Chuyến chưa có phương án xếp/dỡ đã kiểm tra hợp lệ.');
    }
    if ((hub || loadPlan.sourceTripVersion != null) && loadPlan.sourceTripVersion !== version) {
      throw new ConflictException('Phương án xếp/dỡ không thuộc phiên bản kế hoạch hiện tại.');
    }
    const required = new Set(stops.flatMap(stop => stop.tasks.map(task => task.id)));
    const planned = new Set(loadPlan.steps
      .flatMap(step => [step.stopTaskId, ...(step.tasks ?? []).map(task => task.id)])
      .filter((id): id is string => typeof id === 'string'));
    if (!required.size || planned.size !== required.size || [...required].some(id => !planned.has(id))) {
      throw new ConflictException('Phương án xếp/dỡ chưa bao phủ đầy đủ các thao tác của chuyến.');
    }
  }

  async authorizePublishReceipt(tx: Prisma.TransactionClient, id: string, user: Principal) {
    const trip = await tx.trip.findUnique({ where: { id }, select: {
      managingBranchId: true, vehicle: { select: { homeBranchId: true } }, planningSnapshot: true,
    } });
    if (!trip) throw new NotFoundException(`Không tìm thấy chuyến đi [${id}]`);
    this.assertTripAccess(trip, user);
    assertPermission(user, TRIP_SCHEDULE_PUBLISH, trip.managingBranchId ?? trip.vehicle.homeBranchId);
    if (this.parsePlanningSnapshot(trip.planningSnapshot).companyWide) assertCompanyPermission(user, TRIP_SCHEDULE_PUBLISH);
  }

  private async activatePrimaryAssignments(tx: Prisma.TransactionClient,
    assignments: { id: string; tripId: string; version: number }[], publishedAt: Date, actor: Principal) {
    const activated = await tx.driverAssignment.updateMany({
      where: { OR: assignments.map(({ id, tripId, version }) => ({ id, tripId, version })),
        role: 'PRIMARY', status: 'ASSIGNED', respondedAt: null, rejectionReason: null, actualEndTime: null },
      data: { status: 'ACCEPTED', offeredAt: publishedAt, version: { increment: 1 } },
    });
    if (activated.count !== assignments.length) {
      throw new ConflictException({ code: 'TRIP_PRIMARY_ASSIGNMENT_CHANGED', message: 'Phân công tài xế đã thay đổi. Hãy tải lại chuyến.' });
    }
    await tx.auditLog.createMany({ data: assignments.map(assignment => ({
      entityType: 'DriverAssignment', entityId: assignment.id, action: 'DRIVER_ASSIGNMENT_ACTIVATED',
      performedBy: actor.id, actorUserId: actor.id,
      changeSummary: { tripId: assignment.tripId, effectiveAt: publishedAt.toISOString(), version: assignment.version + 1 },
    })) });
  }

  private warehouseTripUpdate(tripId: string, version: number, stops: { locationId?: string | null }[]): EnqueueOutboxEventParams {
    return { aggregateType: 'Trip', aggregateId: tripId, aggregateVersion: version, eventType: 'WAREHOUSE_UPDATED',
      payload: { locationIds: [...new Set(stops.flatMap(stop => stop.locationId ? [stop.locationId] : []))] } };
  }

  async publish(
    id: string,
    dto: PublishTripDto,
    user: Principal,
    transaction?: Prisma.TransactionClient,
  ) {
    const write = async (tx: Prisma.TransactionClient) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_NAMESPACE_TRIP_COMMAND}::int4, hashtext(${`PUBLISH_TRIP:${id}`})::int4)`;
      const trip = await tx.trip.findUnique({
        where: { id },
        include: {
          vehicle: { include: { vehicleTypeRecord: true } },
          assignments: { include: { driver: true } },
          stops: {
            orderBy: { sequence: 'asc' },
            include: { tasks: { where: { cancelledAt: null } } },
          },
        },
      });
      if (!trip) {
        throw new NotFoundException(`Không tìm thấy chuyến đi [${id}]`);
      }
      this.assertTripAccess(trip, user);
      assertPermission(user, TRIP_SCHEDULE_PUBLISH, trip.managingBranchId ?? trip.vehicle.homeBranchId);
      if (
        trip.status !== TripStatus.PLANNED &&
        trip.status !== TripStatus.DRAFT
      ) {
        throw new BadRequestException(
          `Chuyến đi ở trạng thái [${trip.status}] không thể phát hành`,
        );
      }
      if (trip.version !== dto.expectedVersion) {
        throw new ConflictException(
          `Chuyến đi đã thay đổi (version ${trip.version}); hãy tải lại trước khi phát hành`,
        );
      }
      if (trip.approvedPlanVersion !== dto.expectedVersion) {
        throw new ConflictException({
          code: 'TRIP_PLAN_APPROVAL_REQUIRED',
          message: 'Trưởng chi nhánh cần duyệt phiên bản kế hoạch hiện tại trước khi phát hành chuyến.',
        });
      }
      if (!trip.assignments.some((assignment) => assignment.role === 'PRIMARY')) {
        throw new ConflictException(
          'Chuyến đi chưa có tài xế PRIMARY nên không thể phát hành',
        );
      }
      const primaryAssignment = trip.assignments.find(
        (assignment) => assignment.role === 'PRIMARY',
      );
      if (
        trip.vehicle.status !== VehicleStatus.AVAILABLE ||
        !primaryAssignment ||
        primaryAssignment.driver.status !== DriverStatus.AVAILABLE ||
        primaryAssignment.driver.licenseExpiry <= trip.plannedEndTime
      ) {
        throw new ConflictException(
          'Xe hoặc tài xế không còn khả dụng cho toàn bộ khoảng thời gian chuyến',
        );
      }
      const planningSnapshot = this.parsePlanningSnapshot(trip.planningSnapshot);
      if (planningSnapshot.companyWide) assertCompanyPermission(user, TRIP_SCHEDULE_PUBLISH);
      if (
        planningSnapshot.vehicle.id !== trip.vehicleId ||
        planningSnapshot.driver.id !== primaryAssignment.driverId
      ) {
        throw new ConflictException(
          'Planning snapshot không khớp xe hoặc tài xế của chuyến',
        );
      }
      const orderIds = planningSnapshot.orders.map((order) => order.id);
      await this.acquireApplicationLocks(
        tx,
        [trip.vehicleId],
        [primaryAssignment.driverId],
        orderIds,
      );
      await tx.$queryRaw(Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(orderIds)}) ORDER BY id FOR UPDATE`);
      const leg = trip.hubRelayLeg === 'INBOUND' || trip.hubRelayLeg === 'OUTBOUND' ? trip.hubRelayLeg : undefined;
      const rawSnapshot = trip.planningSnapshot;
      const recovery = !!rawSnapshot && typeof rawSnapshot === 'object' && !Array.isArray(rawSnapshot) && rawSnapshot.hubPartialRecovery === true;
      await assertHubPlanningOrders(tx, orderIds, 'ALLOCATED', id, leg, trip.managingBranchId ?? undefined, recovery);
      await tx.$queryRaw`SELECT id FROM vehicles WHERE id=${trip.vehicleId} FOR SHARE`;
      const [currentOrders, currentVehicle, currentDriver, vehicleOverlap, driverOverlap] =
        await Promise.all([
        tx.order.findMany({
          where: { id: { in: orderIds } },
          select: { id: true, version: true, status: true, ...hubOrderModeSelect },
        }),
        tx.vehicle.findUnique({
          where: { id: trip.vehicleId },
          include: { trips: hubReleaseHistory, vehicleTypeRecord: true, warehousePresenceLocation: { select: HUB_PLANNING_WAREHOUSE_SELECT } },
        }),
        tx.driver.findUnique({ where: { id: primaryAssignment.driverId } }),
        tx.trip.findFirst({
          where: {
            id: { not: id },
            vehicleId: trip.vehicleId,
            status: { in: ACTIVE_TRIP_STATUSES },
            plannedStartTime: { lt: trip.plannedEndTime },
            plannedEndTime: { gt: trip.plannedStartTime },
          },
          select: { tripNumber: true },
        }),
        tx.driverAssignment.findFirst({
          where: {
            driverId: primaryAssignment.driverId,
            ...occupyingAssignment,
            tripId: { not: id },
            trip: { status: { in: ACTIVE_TRIP_STATUSES } },
            startTime: { lt: trip.plannedEndTime },
            endTime: { gt: trip.plannedStartTime },
          },
          select: { tripId: true },
        }),
      ]);
      const expectedOrderVersions = new Map(
        planningSnapshot.orders.map((order) => [order.id, order.version]),
      );
      if (currentOrders.some(isHubOrder)) {
        const raw = trip.planningSnapshot;
        const evidence = parseDriverArrivalEvidence(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.driverArrival : null);
        const depot = trip.stops.find(stop => stop.stopType === 'DEPOT_START');
        if (!currentVehicle || !trip.managingBranchId || !depot?.locationId || evidence.depotLatitude !== depot.latitude || evidence.depotLongitude !== depot.longitude
          || Date.parse(evidence.readyAt) + evidence.travelSeconds * 1000 > trip.plannedStartTime.getTime()) throw new ConflictException('Bằng chứng tài xế đến kho không khớp lịch xuất phát.');
        if (primaryAssignment.driver.homeBranchId !== trip.managingBranchId || !currentVehicle ||
            !canReuseHubVehicle(currentVehicle.warehousePresenceLocationId, currentVehicle.trips ?? [], trip.plannedStartTime)) {
          throw new ConflictException('Xe đang thực hiện chuyến khác hoặc tài xế ngoài phạm vi chi nhánh quản lý.');
        }
        await requireHubDriverAccount(tx, primaryAssignment.driverId, trip.managingBranchId);
        assertHubVehicleAtDepot(currentVehicle, { locationId: depot.locationId, latitude: depot.latitude, longitude: depot.longitude });
        await requireHubVehicleUse(tx, currentVehicle, trip.managingBranchId, id);
        await assertDriverArrivalCurrent(tx, evidence, primaryAssignment.driverId);
        if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.replacementDriverAssignment === true) {
          const branch = await tx.branch.findUniqueOrThrow({ where: { id: trip.managingBranchId }, select: { timezone: true } });
          if (Math.max(Date.now(), Date.parse(evidence.readyAt)) + evidence.travelSeconds * 1000 > trip.plannedStartTime.getTime()) {
            throw new ConflictException('Tài xế thay thế không còn đủ thời gian đến kho theo lịch. Hãy điều chỉnh phương án của chuyến.');
          }
          await assertReplacementDriverSchedule(tx, trip, primaryAssignment.driverId, branch.timezone, Date.parse(evidence.readyAt), evidence.travelSeconds);
        }
      }
      if (
        currentOrders.length !== planningSnapshot.orders.length ||
        currentOrders.some(
          (order) =>
            (recovery ? order.status !== 'ASSIGNED' && order.status !== 'IN_TRANSIT'
              : order.status !== (leg === 'OUTBOUND' ? OrderStatus.IN_TRANSIT : OrderStatus.ASSIGNED)) ||
            (!recovery && leg !== 'OUTBOUND' && expectedOrderVersions.get(order.id) !== order.version),
        ) ||
        !currentVehicle ||
        currentVehicle.status !== VehicleStatus.AVAILABLE ||
        currentVehicle.updatedAt.toISOString() !== planningSnapshot.vehicle.updatedAt ||
        currentVehicle.vehicleTypeRecord.updatedAt.toISOString() !==
          planningSnapshot.vehicle.vehicleTypeUpdatedAt ||
        !currentDriver ||
        currentDriver.status !== DriverStatus.AVAILABLE ||
        licenseValidUntilExclusive(currentDriver.licenseExpiry) < trip.plannedEndTime ||
        currentDriver.updatedAt.toISOString() !== planningSnapshot.driver.updatedAt
      ) {
        throw new ConflictException(
          'Đơn hàng, xe hoặc tài xế đã thay đổi sau khi lập kế hoạch',
        );
      }
      await assertPlanningCalendar(tx, trip.vehicleId, primaryAssignment.driverId, trip.plannedStartTime, trip.plannedEndTime, trip.id);
      if (planningSnapshot.driverArrival) await assertDriverArrivalCurrent(tx, planningSnapshot.driverArrival);
      if (vehicleOverlap || driverOverlap) {
        throw new ConflictException(
          'Lịch xe hoặc tài xế đã bị trùng trước khi phát hành chuyến',
        );
      }
      const reservations = await tx.resourceReservation.findMany({
        where: {
          tripId: id,
          status: { in: [ReservationStatus.HELD, ReservationStatus.ACTIVE] },
          startsAt: trip.plannedStartTime,
          endsAt: trip.plannedEndTime,
        },
      });
      const hasVehicleReservation = reservations.some(
        (reservation) => reservation.vehicleId === trip.vehicleId,
      );
      const hasDriverReservation = reservations.some(
        (reservation) => reservation.driverId === primaryAssignment?.driverId,
      );
      if (!hasVehicleReservation || !hasDriverReservation) {
        throw new ConflictException(
          'Chuyến đi thiếu reservation hợp lệ cho xe hoặc tài xế',
        );
      }

      const loadPlan = await this.requireValidatedTripLoadPlan(
        tx, id, dto.expectedVersion, trip.stops, currentOrders.some(isHubOrder),
      );
      if (loadPlan.validatorVersion === 'spatial-demo-stacking-v1') {
        const currentPolicy = (
          await this.resolveBranchStackingPolicy(
            planningSnapshot.companyWide ? null : trip.managingBranchId ?? trip.vehicle.homeBranchId,
            tx,
          )
        ).policy;
        const geometry = loadPlan.geometrySnapshot;
        const saved = geometry && typeof geometry === 'object' && !Array.isArray(geometry) ? geometry.demoStackingPolicy : null;
        if (!matchesDemoStackingPolicy(currentPolicy, saved)) {
          throw new ConflictException('Cấu hình xếp chồng đã đổi. Hãy kiểm tra lại bố trí trước khi phát hành chuyến');
        }
      }
      const updated = await tx.trip.updateMany({
        where: { id, version: dto.expectedVersion, status: trip.status },
        data: { status: TripStatus.DISPATCHED, version: { increment: 1 } },
      });
      if (updated.count !== 1) {
        throw new ConflictException(
          'Chuyến đi đã được thay đổi bởi request khác; hãy tải lại',
        );
      }
      const publishedAt = new Date();
      const hubTrip = currentOrders.some(isHubOrder);
      if (hubTrip) await this.activatePrimaryAssignments(tx, [primaryAssignment], publishedAt, user);
      else await tx.driverAssignment.update({ where: { id: primaryAssignment.id }, data: { offeredAt: publishedAt } });
      const activatedReservations = await tx.resourceReservation.updateMany({
        where: {
          tripId: id,
          status: ReservationStatus.HELD,
        },
        data: { status: ReservationStatus.ACTIVE },
      });
      if (activatedReservations.count > 0 && activatedReservations.count !== 2) {
        throw new ConflictException(
          'Không thể kích hoạt đầy đủ reservation xe và tài xế',
        );
      }
      if (hubTrip) await recordWarehouseDepartureReady(tx, id, randomUUID(), user.id, publishedAt);
      await this.outbox.enqueue(
        {
          aggregateType: 'Trip',
          aggregateId: id,
          aggregateVersion: dto.expectedVersion + 1,
          eventType: 'TRIP_PUBLISHED',
          payload: {
            tripId: id,
            branchId: trip.managingBranchId ?? trip.vehicle.homeBranchId,
            publishedBy: user.id,
            publishedAt: publishedAt.toISOString(),
            loadPlanId: loadPlan.id,
            routeGeometrySha256: trip.routeGeometry ? createHash("sha256").update(trip.routeGeometry).digest("hex") : null,
          },
        },
        tx,
        { createdAt: publishedAt },
      );
      if (hubTrip) await this.outbox.enqueue(this.warehouseTripUpdate(id, dto.expectedVersion + 1, trip.stops), tx);
      return {
        ...trip,
        assignments: hubTrip
          ? await tx.driverAssignment.findMany({ where: { tripId: id }, include: { driver: true } })
          : trip.assignments.map(assignment => assignment.id === primaryAssignment.id
            ? { ...assignment, offeredAt: publishedAt } : assignment),
        status: TripStatus.DISPATCHED,
        version: dto.expectedVersion + 1,
        publishedAt,
      };
    };
    return transaction ? write(transaction) : this.prisma.$transaction(write);
  }

  /**
   * Lấy biểu đồ phân tích tải trọng xe qua từng điểm dừng (Load Profile)
   */
  async getLoadProfile(id: string, user: Principal) {
    const trip = await this.findOne(id, user);
    const retained = await this.prisma.deliveryResult.findFirst({
      where: {
        result: 'RETAINED_ON_VEHICLE',
        package: { status: 'LOADED' },
        deliveryAttempt: { tripStop: { tripId: id } },
      },
      select: { id: true },
    });
    if (retained) throw new ConflictException({
      code: 'LOAD_PLAN_REVIEW_REQUIRED',
      message: 'Có kiện giao chưa thành công còn trên xe. Biểu đồ tải theo kế hoạch cần điều phối lại.',
    });
    let weightG = 0n, volumeMm3 = 0n, maxWeightG = 0n, maxVolumeMm3 = 0n;
    const loadProfile = trip.stops.map((stop, stopIndex) => {
      let deltaG = 0n, deltaMm3 = 0n;
      for (const task of stop.tasks) {
        const pkg = task.allocation?.package ?? task.package;
        if (!pkg) throw new ConflictException({ code: 'LEGACY_LOAD_REVIEW_REQUIRED', message: 'Phân công cũ chưa có số đo từng kiện; cần đối soát để tính tải, không tự chia tổng dòng' });
        const sign = task.action === 'LOAD' ? 1n : -1n;
        deltaG += sign * BigInt(pkg.weightG);
        deltaMm3 += sign * BigInt(pkg.lengthMm) * BigInt(pkg.widthMm) * BigInt(pkg.heightMm);
      }
      weightG += deltaG; volumeMm3 += deltaMm3;
      if (weightG > maxWeightG) maxWeightG = weightG;
      if (volumeMm3 > maxVolumeMm3) maxVolumeMm3 = volumeMm3;
      const currentWeightKg = Number(weightG) / 1000, currentVolumeM3 = Number(volumeMm3) / 1e9;
      return { stopIndex: stopIndex + 1, stopAddress: stop.address, stopType: stop.stopType, action: stop.stopType === 'PICKUP' ? 'LOAD' : 'UNLOAD', deltaWeightKg: Number(deltaG) / 1000, deltaVolumeM3: Number(deltaMm3) / 1e9, currentWeightKg, currentVolumeM3, weightUtilizationPercent: currentWeightKg / trip.vehicle.payloadCapacityKg * 100, volumeUtilizationPercent: currentVolumeM3 / trip.vehicle.volumeCapacityM3 * 100 };
    });
    const errors = maxWeightG > BigInt(Math.round(trip.vehicle.payloadCapacityKg * 1000)) || maxVolumeMm3 > BigInt(Math.round(trip.vehicle.volumeCapacityM3 * 1e9)) ? ['Tải vượt giới hạn xe'] : [];
    return { isValid: !errors.length, errors, loadProfile, maxWeightKg: Number(maxWeightG) / 1000, maxVolumeM3: Number(maxVolumeMm3) / 1e9 };
  }

  /**
   * Gọi Optimization Engine (Packing-aware Hybrid ALNS + Dynamic 2D Spatial Packing)
   */
  async runOptimization(body: OptimizeTripDto, user: Principal) {
    const branchId = requireBranch(user, 'trips.plan', body.branchId);
    await this.access.tripInputs(user, branchId, body);
    if (new Set(body.orderIds).size !== body.orderIds.length) {
      throw new BadRequestException(
        "Danh sách orderIds không được chứa ID trùng",
      );
    }
    const vehicle = await this.prisma.vehicle.findUnique({
      where: { id: body.vehicleId },
      include: {
        homeBranch: true,
        homeDepotLocation: { select: VEHICLE_HOME_DEPOT_SELECT },
        endDepotLocation: { select: VEHICLE_HOME_DEPOT_SELECT },
        warehousePresenceLocation: { select: HUB_PLANNING_WAREHOUSE_SELECT },
        vehicleTypeRecord: true,
      },
    });
    if (!vehicle) {
      throw new NotFoundException("Không tìm thấy xe");
    }

    const demoScope = withOperationalOrders(await hubDemoCohort(this.prisma));
    const [orders, warehouses] = await Promise.all([
      this.prisma.order.findMany({
        where: { id: { in: body.orderIds }, orderType: 'B2B_TRANSPORT', AND: [demoScope] },
        include: {
          stops: { orderBy: { sequence: 'asc' }, include: { location: true } },
          items: {
            include: {
              packages: {
                include: {
                  custodyLocation: {
                    select: {
                      id: true,
                      code: true,
                      name: true,
                      address: true,
                      latitude: true,
                      longitude: true,
                    },
                  },
                },
              },
            },
          },
          packages: true,
        },
      }),
      this.prisma.location?.findMany
        ? this.prisma.location.findMany({
            where: { active: true, type: LocationType.CENTRAL_WAREHOUSE },
            select: {
              id: true,
              name: true,
              address: true,
              latitude: true,
              longitude: true,
              provinceCode: true,
              provinceName: true,
              warehouseRole: true,
              dockingTimeSec: true,
              maxVehiclePayloadKg: true,
              maxVehicleLengthCm: true,
              hasForklift: true,
              type: true,
              operatingWindows: true,
              handlingSecPerTon: true,
              handlingSecPerPackage: true,
              capabilities: true,
              transferReceivingProfile: true,
            },
          })
        : Promise.resolve([]),
    ]);
    if (orders.length !== body.orderIds.length) {
      throw new BadRequestException("Một số đơn hàng tối ưu không tồn tại");
    }

    const orderedOrders = body.orderIds.map((id) =>
      orders.find((order) => order.id === id)!,
    );
    const hubMode = orders.some(isHubOrder);
    if (hubMode && !await this.prisma.vehicle.count({ where: { id: vehicle.id, status: 'AVAILABLE', ...vehicleWithoutReleasedHubTrip } })) {
      throw new ConflictException('Xe không khả dụng hoặc đang thực hiện chuyến.');
    }
    const departure = hubMode ? await requireHubVehicleUse(this.prisma, vehicle, branchId) : null;
    const planningStart = departure ? warehousePlanningStart(departure.location, 'CONFIRMED_WAREHOUSE') : resolveVehiclePlanningStart(vehicle);
    const planningTimezone = departure?.location.managingBranch?.timezone ?? vehicle.homeBranch.timezone;
    const endDepot = !hubMode && vehicle.endDepotLocation?.active ? vehicle.endDepotLocation : null;
    if (hubMode) {
      await assertHubPlanningOrders(this.prisma, body.orderIds, 'READY');
    }
    const planningEpoch = getPlanningEpoch(
      orderedOrders.map(order => order.orderedAt),
      planningTimezone,
      ...(hubMode ? [new Date()] : []),
    );
    const drivingRestPolicy = await this.manualDrivingRestPolicy(planningEpoch);
    const optimizerOrders = this.buildOptimizerOrders(
      orderedOrders,
      planningEpoch,
      INITIAL_PLANNING_DAYS * 86400,
      warehouses,
    );
    const matrixCoordinates: [number, number][] = [
      [planningStart.longitude, planningStart.latitude],
      ...optimizerOrders.flatMap((order) => [
        [order.pickup_location.longitude, order.pickup_location.latitude] as [
          number,
          number,
        ],
        [
          order.delivery_location.longitude,
          order.delivery_location.latitude,
        ] as [number, number],
      ]),
    ];
    const orderLocations = optimizerOrders.flatMap(order => [order.pickup_location, order.delivery_location]);
    if (endDepot && endDepot.id !== planningStart.locationId &&
      !orderLocations.some(location =>
        [location.id, location.source_location_id, location.warehouse_location_id].includes(endDepot.id)
      ) && !matrixCoordinates.some(([longitude, latitude]) =>
        longitude.toFixed(6) === endDepot.longitude.toFixed(6) &&
        latitude.toFixed(6) === endDepot.latitude.toFixed(6)
      )
    ) {
      matrixCoordinates.push([endDepot.longitude, endDepot.latitude]);
    }
    const matrix = await this.mapboxService.getRoadMatrix(matrixCoordinates);

    const payload = {
      job_id: `job-${Date.now()}`,
      vehicle: {
        id: vehicle.id,
        plate_number: vehicle.plateNumber,
        length_cm: vehicle.vehicleTypeRecord.lengthCm,
        width_cm: vehicle.vehicleTypeRecord.widthCm,
        height_cm: vehicle.vehicleTypeRecord.heightCm,
        payload_limit_kg: vehicle.vehicleTypeRecord.payloadCapacityKg,
        door_position: "REAR",
        temperature_mode: vehicle.vehicleTypeRecord.temperatureMode ?? 'DRY',
        allows_hazmat: vehicleTypeAllowsHazmat(vehicle.vehicleTypeRecord),
        has_tail_lift: vehicle.vehicleTypeRecord.hasTailLift ?? false,
        ...(hubMode ? hubVehicleGeometry(vehicle.vehicleTypeRecord) : {}),
      },
      depot: {
        id: `depot:${planningStart.locationId}`,
        source_location_id: planningStart.locationId,
        name: planningStart.name,
        latitude: planningStart.latitude,
        longitude: planningStart.longitude,
        ...planningStart.locationConstraints,
      },
      orders: optimizerOrders,
      return_to_depot: hubMode || (vehicle.returnToDepot ?? true),
      ...(endDepot ? { end_depot: {
        id: `end_depot:${endDepot.id}`,
        source_location_id: endDepot.id,
        warehouse_location_id: endDepot.id,
        name: endDepot.name,
        latitude: endDepot.latitude,
        longitude: endDepot.longitude,
        ...extractLocationConstraintFields(endDepot),
      } } : {}),
      ...(drivingRestPolicy ? { driving_rest_policy: {
        ...drivingRestPolicy,
        week_start_sec: Math.ceil((startOfWeekInTimeZone(planningEpoch, planningTimezone).getTime() -
          planningEpoch.getTime()) / 1000),
      } } : {}),
      demo_stacking: (await this.resolveBranchStackingPolicy(branchId)).policy,
      max_time_seconds: 15,
      distance_matrix_meters: matrix.distancesMeters,
      duration_matrix_seconds: matrix.durationsSeconds,
    };

    try {
      const res = await axios.post(`${this.optimizerUrl}/optimize`, payload, { timeout: 25000 });
      if (res.data?.package_contract_version !== '1') throw new Error('Optimizer chưa hỗ trợ hợp đồng Package v1');
      if (!res.data || typeof res.data.job_id !== 'string' || !Array.isArray(res.data.stops)) {
        throw new Error('Optimization Engine trả response sai contract');
      }
      return res.data;
    } catch (error) {
      throw new BadRequestException(
        error.response?.data?.detail ||
          error.message ||
          "Lỗi khi gọi Optimization Engine",
      );
    }
  }

  async executeAutomaticOptimization(
    user: Principal,
    dto?: RunAutomaticOptimizationDto | string,
    persistedJobId?: string,
    reportProgress?: OptimizationProgressReporter,
  ) {
    const signal = persistedJobId ? this.jobControl?.getSignal(persistedJobId) : undefined;
    throwIfOptimizationAborted(signal);
    const requestedBranchId = typeof dto === 'string' ? dto : dto?.branchId;
    const hubMode = typeof dto === 'object' && dto.transportMode === 'HUB_TO_HUB';
    const scheduleMode = typeof dto === 'object' ? (dto.scheduleMode ?? (hubMode ? AutomaticDispatchScheduleMode.CURRENT_TIME : undefined)) : undefined;
    const customStartTimeStr =
      typeof dto === 'object' ? dto?.customStartTime : undefined;
    const searchBudgetSeconds =
      typeof dto === 'object' ? dto?.searchBudgetSeconds : undefined;
    const companyWide = typeof dto === 'object' && dto.companyWide === true;
    if (companyWide) {
      assertCompanyPermission(user, 'trips.plan');
    }
    const companyBranches = companyWide
      ? await this.prisma.branch.findMany({ where: { active: true }, orderBy: { id: 'asc' } })
      : [];
    if (companyWide && companyBranches.length === 0) throw new NotFoundException('Không có chi nhánh đang hoạt động');
    const anchor = companyBranches.find(item => item.id === requestedBranchId) ?? companyBranches[0];
    const branchId = companyWide ? requestedBranchId ?? anchor.id : resolveBranchScope(user, requestedBranchId);
    if (companyWide && companyBranches.some(item => item.timezone !== anchor.timezone)) {
      throw new BadRequestException('Các chi nhánh cần cùng múi giờ để tối ưu chung trong một lịch.');
    }
    const branchScope = companyWide ? { in: companyBranches.map(item => item.id) } : branchId;
    const baseOrderScope = hubMode ? automaticHubOrderScope(branchScope) : { branchId: branchScope };
    const configuredDemo = hubMode ? configuredAutomaticDemoOrders() : undefined;
    const demoCohort = hubMode ? configuredDemo ?? await hubDemoCohort(this.prisma) : undefined;
    const demoCrewTag = configuredDemo && process.env.TMS_HUB_AUTO_DEMO_RESOURCE_TAG?.trim();
    const orderScope = demoCohort ? {
      AND: [baseOrderScope, demoCohort, (await hubDispatchRouteFilters(this.prisma, new Date())).direct],
    } : baseOrderScope;

    const rollingDispatch = typeof dto === 'object' && dto.rollingDispatch === true;
    const reoptimizeRemaining = typeof dto === 'object' && dto.reoptimizeRemaining === true;
    const replacementFrom = new Date(Math.max(Date.now(), Date.parse(customStartTimeStr ?? '') || 0));
    const activeSuffixes = reoptimizeRemaining && persistedJobId && !demoCohort
      ? await prepareActiveTripSuffixes(this.prisma, branchScope, user, replacementFrom, this.mapboxService, this.optimizerUrl, signal)
      : { plans: [], unavailableCount: 0 };
    const activeSuffixSummary = {
      plans: activeSuffixes.plans.map(plan => ({ tripNumber: plan.tripNumber, anchorAddress: plan.anchorAddress,
        deliveryStopCount: plan.steps.length, savedDistanceKm: plan.savedDistanceKm })),
      unavailableCount: activeSuffixes.unavailableCount,
    };
    const activeProposalFields = activeSuffixes.plans.length ? { activeTripSuffixes: activeSuffixes.plans } : {};
    const activeResultFields = activeSuffixes.plans.length || activeSuffixes.unavailableCount
      ? { active_trip_suffixes: activeSuffixSummary } : {};
    const activeOnly = (diagnostics: string[] = []) => {
      const proposal: OptimizationProposal = {
        branchId, ...(companyWide ? { companyWide: true } : {}), ...activeProposalFields,
        planningEpochIso: replacementFrom.toISOString(),
        expiresAt: optimizationProposalExpiry(replacementFrom, []),
        resources: { orders: [], vehicles: [], drivers: [] },
        result: { job_id: persistedJobId ?? randomUUID(), status: 'SUCCESS', routes: [], unassigned_orders: [],
          total_distance_km: 0, total_duration_minutes: 0, total_cost_vnd: 0, diagnostics, ...activeResultFields },
      };
      const candidate = { proposal, signature: signOptimizationProposal(proposal, this.optimizationProposalSecret),
        rank: 1, improvementSequence: 1, searchStrategy: 'Sắp lại điểm giao sau điểm đang phục vụ', solverObjective: 0, isBestFound: true };
      return { best: candidate, candidates: [candidate] } satisfies StoredOptimizationCandidateBatch;
    };
    let replacementTrips = reoptimizeRemaining
      ? await findReplaceableTripPlans(this.prisma, branchScope, replacementFrom, undefined, hubMode ? orderScope : undefined)
      : [];
    const replacementOrderIds = new Set(replacementTrips.flatMap(trip =>
      trip.allocations.map(allocation => allocation.orderItem.orderId),
    ));

    const [branch, availableVehicles, availableDrivers, candidateOrders, workPolicies, activeWarehouses] = await Promise.all([
      anchor ?? this.prisma.branch.findFirst({ where: { id: branchId, active: true } }),
      this.prisma.vehicle.findMany({
        where: hubMode ? { ...hubPlanningVehicleWhere(branchScope, replacementFrom), ...(demoCrewTag ? { model: demoCrewTag } : {}) } : {
          homeBranchId: branchScope,
          status: 'AVAILABLE',
          homeDepotLocationId: { not: null },
        },
        include: {
          trips: planningHistory,
          homeBranch: true,
          homeDepotLocation: { select: VEHICLE_HOME_DEPOT_SELECT },
          endDepotLocation: { select: VEHICLE_HOME_DEPOT_SELECT },
          warehousePresenceLocation: { select: HUB_PLANNING_WAREHOUSE_SELECT },
          hubUseApprovals: { where: { tripId: null, ownerBranch: { active: true } } },
          vehicleTypeRecord: true,
        },
        orderBy: { plateNumber: 'asc' },
      }),
      this.prisma.driver.findMany({
        where: {
          homeBranchId: branchScope,
          AND: [planningDriverWhere(hubMode ? replacementFrom : undefined)],
          licenseExpiry: { gte: minimumLicenseDate(hubMode ? replacementFrom : new Date()) },
          ...(hubMode ? { OR: (companyWide ? companyBranches.map(branch => branch.id) : [branchId]).map(driverWithHubAccount) } : {}),
          ...(demoCrewTag ? { employee: { departmentName: demoCrewTag } } : {}),
        },
        include: {
          ...driverReturnDetails(replacementFrom),
          homeLocation: {
            select: {
              id: true,
              code: true,
              name: true,
              provinceCode: true,
              provinceName: true,
              warehouseRole: true,
            },
          },
        },
        orderBy: { fullName: 'asc' },
      }),
      this.prisma.order.findMany({
        where: {
          ...orderScope,
          ...(hubMode ? {} : {
            NOT: hubOrderWhere,
            ...withoutOutstandingPackageTasks(replacementTrips.map(trip => trip.id)),
          }),
          orderType: 'B2B_TRANSPORT',
          ...(reoptimizeRemaining ? {
            OR: [
              demoCohort ? newDispatchOrderWhere : { status: OrderStatus.CONFIRMED },
              { status: OrderStatus.ASSIGNED, id: { in: [...replacementOrderIds] } },
            ],
          } : demoCohort ? { AND: [orderScope, newDispatchOrderWhere] } : { status: OrderStatus.CONFIRMED }),
        },
        include: ROLLING_ORDER_INCLUDE,
        orderBy: [{ orderedAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.workPolicy?.findMany
        ? this.prisma.workPolicy.findMany({
            where: { jurisdiction: 'VN' },
            orderBy: [{ effectiveFrom: 'desc' }, { revision: 'desc' }],
          })
        : Promise.resolve([] as WorkPolicyRow[]),
      this.prisma.location?.findMany
        ? this.prisma.location.findMany({
            where: { active: true, type: LocationType.CENTRAL_WAREHOUSE },
            select: ROLLING_WAREHOUSE_SELECT,
          })
        : Promise.resolve([] as Array<LocationConstraintSource & { latitude: number; longitude: number; name?: string | null; address?: string | null }>),
    ]);

    const changingTrips = new Set(activeSuffixes.plans.map(plan => plan.tripId));
    const forecastReturns = hubMode ? availableVehicles.flatMap(v =>
      v.status === 'ON_TRIP' && planningDeparture(v, v.trips, replacementFrom) ? v.trips.map(t => t.id) : []) : [];
    const lockedTrips = replacementTrips.length ? await this.prisma.trip.findMany({
      where: {
        AND: [blockingHubTrip(hubMode ? replacementFrom : undefined)],
        ...(forecastReturns.length ? { NOT: { status: 'IN_PROGRESS', id: { in: forecastReturns } } } : {}),
        OR: [
          { vehicleId: { in: availableVehicles.map(vehicle => vehicle.id) } },
          { assignments: { some: { driverId: { in: availableDrivers.map(driver => driver.id) }, ...occupyingAssignment } } },
        ],
      },
      select: { vehicleId: true, assignments: { where: occupyingAssignment, select: { driverId: true } } },
    }) : [];
    const lockedVehicles = new Set(lockedTrips.map(trip => trip.vehicleId));
    const lockedDrivers = new Set(lockedTrips.flatMap(trip => trip.assignments.map(assignment => assignment.driverId)));
    const vehicles = availableVehicles.filter(vehicle => !lockedVehicles.has(vehicle.id) &&
      (!hubMode || (!vehicle.trips?.some(t => changingTrips.has(t.id)) &&
        planningDeparture(vehicle, vehicle.trips ?? [], replacementFrom))));
    const drivers = availableDrivers.filter(driver => !lockedDrivers.has(driver.id) &&
      (!hubMode || (canPlanDriver(driver, replacementFrom) &&
        !driver.assignments?.some(a => changingTrips.has(a.trip.id)))));
    const warehouseIds = new Set(activeWarehouses.map(warehouse => warehouse.id));
    let readyOrders = candidateOrders.map(order => {
      if (!replacementOrderIds.has(order.id)) return order;
      return {
        ...order, status: OrderStatus.CONFIRMED,
        items: order.items.map(item => ({
          ...item,
          packages: item.packages.map(pkg => pkg.status === PackageStatus.ALLOCATED
            ? { ...pkg, status: PackageStatus.READY }
            : pkg),
        })),
      };
    }).filter(order => {
      if (!this.isOrderEligibleForAutomaticOptimization(order)) return false;
      if (!rollingDispatch) return true;
      const pickup = order.stops.find(stop => stop.type === StopType.PICKUP);
      const delivery = order.stops.find(stop => stop.type === StopType.DELIVERY);
      const isWarehouse = (stop: typeof pickup) => !!stop &&
        ((stop.locationId !== null && warehouseIds.has(stop.locationId)) ||
          (!stop.locationId && !!findMatchingWarehouseLocation(stop.latitude, stop.longitude, activeWarehouses)));
      return isWarehouse(pickup) && isWarehouse(delivery);
    });
    if (!rollingDispatch && readyOrders.filter(order => replacementOrderIds.has(order.id)).length !== replacementOrderIds.size) {
      throw new ConflictException('Đơn của chuyến cần tái tối ưu đã thay đổi. Hãy chạy lại.');
    }
    let orders = readyOrders;
    type RollingPool = { readyOrderCount: number; estimatedOrderCount: number; searchProfile?: RollingSearchProfile; candidates: Array<{ id: string; version: number }> };
    const savedRollingJob = rollingDispatch && persistedJobId
      ? await this.prisma.optimizationJob.findUnique({ where: { id: persistedJobId }, select: { requestSnapshot: true } })
      : null;
    const savedSnapshot = savedRollingJob?.requestSnapshot;
    let rollingPool: RollingPool | undefined;
    let savedRollingCandidates: unknown[] | undefined;
    if (savedSnapshot && typeof savedSnapshot === 'object' && !Array.isArray(savedSnapshot) &&
        savedSnapshot.rollingPool && typeof savedSnapshot.rollingPool === 'object' && !Array.isArray(savedSnapshot.rollingPool)) {
      const { readyOrderCount, estimatedOrderCount, candidates, searchProfile } = savedSnapshot.rollingPool;
      if (typeof readyOrderCount !== 'number' || typeof estimatedOrderCount !== 'number' || !Array.isArray(candidates) ||
          (searchProfile !== undefined && searchProfile !== 'SMALL_THREE' && searchProfile !== 'SMALL_FOUR')) {
        throw new ConflictException('Snapshot ứng viên cuốn chiếu không hợp lệ.');
      }
      savedRollingCandidates = candidates;
      rollingPool = { readyOrderCount, estimatedOrderCount, candidates: [],
        ...(searchProfile ? { searchProfile } : {}) };
    }

    if (!branch)
      throw new NotFoundException('Không tìm thấy chi nhánh đang hoạt động');
    if (activeSuffixes.plans.length && (!vehicles.length || !drivers.length || !orders.length)) return activeOnly();
    if (hubMode && vehicles.length === 0) {
      throw new BadRequestException({
        code: 'HUB_NO_PLANNING_VEHICLE',
        message: 'Không có xe đủ điều kiện xuất phát. Hãy kiểm tra lịch xe và đối soát vị trí xe tại kho.',
      });
    }
    if (vehicles.length === 0)
      throw new BadRequestException(
        'Không có xe khả dụng đã được gán kho đỗ trong chi nhánh',
      );
    if (drivers.length === 0)
      throw new BadRequestException(hubMode
        ? 'Không có tài xế khả dụng có tài khoản nhận chuyến liên kho trong phạm vi lập kế hoạch.'
        : 'Không có tài xế khả dụng trong chi nhánh');
    if (orders.length === 0)
      throw new BadRequestException(rollingDispatch ? 'Không có đơn chuyển giữa hai kho đã sẵn sàng.' : 'Không có đơn CONFIRMED để tối ưu');

    const effectiveSettings =
      typeof this.settingsService?.resolveEffectiveSettings === 'function'
        ? await this.settingsService.resolveEffectiveSettings(companyWide ? null : branchId)
        : null;
    const effectiveWorkStartTime = rollingDispatch && hubMode
      ? '06:00'
      : effectiveSettings?.costPenalty.workStartTime ?? branch.workStartTime;
    const effectiveWorkEndTime =
      effectiveSettings?.costPenalty.workEndTime ?? branch.workEndTime;

    let invalidDoorCount = 0;
    const eligibleVehicles = vehicles.flatMap(vehicle => {
      if (!hubMode) return [{ ...vehicle, operatingBranchId: vehicle.homeBranchId, planningStart: resolveVehiclePlanningStart(vehicle) }];
      const departure = planningDeparture(vehicle, vehicle.trips ?? [], replacementFrom);
      if (!departure || (departure.branchId !== vehicle.homeBranchId && !matchingHubVehicleApproval(vehicle, vehicle.hubUseApprovals))) return [];
      if (!hasHubDoorMeasurements(vehicle.vehicleTypeRecord)) {
        invalidDoorCount += 1;
        return [];
      }
      return [{ ...vehicle, operatingBranchId: departure.branchId, planningStart: warehousePlanningStart(departure.location, vehicle.status === 'ON_TRIP' ? 'PLANNED_RETURN' : 'CONFIRMED_WAREHOUSE') }];
    });
    if (!eligibleVehicles.length) {
      if (invalidDoorCount) {
        const message = 'Xe đủ điều kiện tại kho xuất phát chưa có kích thước cửa sau hợp lệ. Hãy cập nhật số đo loại xe.';
        if (activeSuffixes.plans.length) return activeOnly([message]);
        throw new ConflictException({ code: 'HUB_DOOR_MEASUREMENTS_REQUIRED', message });
      }
      if (activeSuffixes.plans.length) return activeOnly(['Chưa có xe rảnh với vị trí hợp lệ tại kho xuất phát cho chuyến mới.']);
      throw new ConflictException({ code: 'HUB_VEHICLE_CHECK_IN_REQUIRED', message: 'Chưa có xe khả dụng với vị trí hợp lệ tại kho xuất phát. Điều phối viên cần đối soát vị trí xe.' });
    }
    const vehicleDiagnostics: string[] = [];
    const unavailableAtDeparture = vehicles.length - eligibleVehicles.length - invalidDoorCount;
    if (unavailableAtDeparture) vehicleDiagnostics.push(`Đã loại ${unavailableAtDeparture} xe thiếu xác nhận có mặt hoặc phê duyệt sử dụng hợp lệ tại kho xuất phát.`);
    if (invalidDoorCount) vehicleDiagnostics.push(`Đã loại ${invalidDoorCount} xe thiếu kích thước cửa sau hợp lệ.`);

    const optimizationSettings = effectiveSettings?.optimization ?? COMPANY_SETTING_DEFAULTS.optimization;
    const resolvedSearchBudget = searchBudgetSeconds;
    const explicitSearchBudget =
      typeof resolvedSearchBudget === 'number' && resolvedSearchBudget > 0;
    const rollingConvergence = rollingDispatch && !explicitSearchBudget;
    const stopMode: 'CONVERGENCE' | 'FIXED_CEILING' =
      !rollingConvergence && (explicitSearchBudget || optimizationSettings.stopMode === 'FIXED_CEILING')
        ? 'FIXED_CEILING'
        : 'CONVERGENCE';
    const effectiveMaxTimeSeconds =
      stopMode === 'FIXED_CEILING'
        ? (effectiveSettings?.optimization.maxTimeSeconds ?? 120)
        : DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS;
    const usableCrewEstimate = Math.max(1, Math.min(eligibleVehicles.length, drivers.length));
    const initialRollingCeiling = estimateMaxRollingCandidateCeiling(
      usableCrewEstimate,
      replacementOrderIds.size,
    );
    // Use a fleet-scaled bounded estimate for departure preparation; cap the solver budget again once sized.
    const planningOrders = rollingDispatch ? orders.slice(0, initialRollingCeiling) : orders;
    const totalItemCount = planningOrders.reduce(
      (sum, order) =>
        sum +
        order.items.reduce(
          (itemSum, item) => itemSum + Math.max(1, item.packages?.length ?? item.quantity ?? 1),
          0,
        ),
      0,
    );
    const budgetPlan = resolveAutomaticOptimizationBudget({
      orderCount: planningOrders.length,
      itemCount: totalItemCount,
      physicalVehicleCount: Math.max(1, Math.min(eligibleVehicles.length, drivers.length)),
      virtualVehicleCount: eligibleVehicles.length * INITIAL_PLANNING_DAYS,
      maxTimeSeconds: effectiveMaxTimeSeconds,
      requestedSearchBudgetSeconds: resolvedSearchBudget,
    });
    const boundedSearchBudgetSeconds = budgetPlan.searchTimeSeconds;
    const preparationMinutes =
      effectiveSettings?.optimization.dispatchPreparationMinutes ??
      COMPANY_SETTING_DEFAULTS.optimization.dispatchPreparationMinutes;
    const estimatedSolverSeconds = budgetPlan.estimatedSolverSeconds;
    const routingOverheadSeconds = 60;

    const now = new Date();
    let planningEpoch: Date;
    let effectiveStartTime: Date | undefined;

    const hasOvernightDrivers = drivers.some((driver) => Boolean(driver.allowsOvernight));
    const allowOvernightCustomStart = Boolean(customStartTimeStr && hasOvernightDrivers);

    if (customStartTimeStr) {
      const requestedStart = Date.parse(customStartTimeStr);
      if (!Number.isFinite(requestedStart)) {
        throw new BadRequestException('customStartTime không hợp lệ');
      }
      const earliest = currentDispatchEarliest(
        now,
        preparationMinutes,
        estimatedSolverSeconds + routingOverheadSeconds,
      );
      try {
        ({ planningEpoch, effectiveStartTime } = resolveCurrentDispatchStart(
          new Date(Math.max(requestedStart, earliest.getTime())),
          branch.timezone,
          effectiveWorkStartTime,
          effectiveWorkEndTime,
          allowOvernightCustomStart,
        ));
      } catch (error: any) {
        throw new BadRequestException(error?.message || 'Không thể lập lịch trong ca');
      }
    } else if (scheduleMode === AutomaticDispatchScheduleMode.NEXT_DAY) {
      planningEpoch = getNextDayPlanningEpoch(
        orders.map(order => order.orderedAt),
        branch.timezone,
        now,
      );
    } else if (scheduleMode === AutomaticDispatchScheduleMode.CURRENT_TIME) {
      const earliest = currentDispatchEarliest(
        now,
        preparationMinutes,
        estimatedSolverSeconds + routingOverheadSeconds,
      );
      try {
        ({ planningEpoch, effectiveStartTime } = resolveCurrentDispatchStart(
          earliest,
          branch.timezone,
          effectiveWorkStartTime,
          effectiveWorkEndTime,
        ));
      } catch (error: any) {
        throw new BadRequestException(error?.message || 'Không thể lập lịch trong ca');
      }
    } else {
      planningEpoch = getFullServiceDayPlanningEpoch(
        orders.map(order => order.orderedAt),
        branch.timezone,
        effectiveWorkStartTime,
        now,
      );
    }

    const warehouseQueue = new Map<string, { locationId: string; presentSinceMs: number }>();
    if (hubMode) {
      const [shift] = buildServiceDayWindows(planningEpoch, branch.timezone, effectiveWorkStartTime, effectiveWorkEndTime, 1);
      for (const vehicle of eligibleVehicles) {
        const presentSince = confirmedVehiclePresence(vehicle, vehicle.planningStart);
        if (presentSince) warehouseQueue.set(vehicle.id, {
          locationId: vehicle.planningStart.locationId,
          presentSinceMs: Math.max(+presentSince, +shift.startsAt),
        });
      }
    }
    const candidateVehicles = hubMode ? prioritizeHubVehiclesAtWarehouse(eligibleVehicles, warehouseQueue) : eligibleVehicles;

    if (rollingDispatch && replacementTrips.length) {
      const [first] = buildServiceDayWindows(
        planningEpoch, branch.timezone, effectiveWorkStartTime, effectiveWorkEndTime, 1,
        { scheduleMode, effectiveStartTime, allowStartAfterWorkEnd: allowOvernightCustomStart },
      );
      const eligibleOrders = new Set(readyOrders.map(order => order.id));
      const initiallyAssigned = new Set(replacementOrderIds);
      replacementTrips = retainCompleteTripReplacements(replacementTrips, trip =>
        trip.plannedStartTime >= first.startsAt && trip.plannedStartTime < first.endsAt &&
        trip.allocations.every(allocation => eligibleOrders.has(allocation.orderItem.orderId)),
      );
      replacementOrderIds.clear();
      for (const trip of replacementTrips) {
        for (const allocation of trip.allocations) replacementOrderIds.add(allocation.orderItem.orderId);
      }
      readyOrders = readyOrders.filter(order => !initiallyAssigned.has(order.id) || replacementOrderIds.has(order.id));
      orders = readyOrders;
    }
    const replacementTripIds = replacementTrips.map(trip => trip.id);
    if (rollingPool && savedRollingCandidates && savedSnapshot && typeof savedSnapshot === 'object' && !Array.isArray(savedSnapshot)) {
      const savedTrips = savedSnapshot.replacementTrips ?? [];
      const versions = new Map(replacementTrips.map(({ id, version }) => [id, version]));
      if (!Array.isArray(savedTrips) || savedTrips.length !== versions.size || savedTrips.some(trip =>
        !trip || typeof trip !== 'object' || Array.isArray(trip) ||
        typeof trip.id !== 'string' || !versions.has(trip.id) || versions.get(trip.id) !== trip.version)) {
        throw new ConflictException('Lịch cần tái tối ưu đã thay đổi. Hãy chạy đợt mới.');
      }
      const byId = new Map(readyOrders.map(order => [order.id, order]));
      orders = savedRollingCandidates.map(row => {
        const entry = row && typeof row === 'object' && !Array.isArray(row) && 'id' in row && 'version' in row ? row : null;
        const order = typeof entry?.id === 'string' ? byId.get(entry.id) : undefined;
        if (!order || order.version !== entry?.version) throw new ConflictException('Danh sách ứng viên đã thay đổi. Hãy chạy đợt mới.');
        return order;
      });
      rollingPool.candidates = orders.map(({ id, version }) => ({ id, version }));
    }
    if (!orders.length) throw new ConflictException('Ca đã chọn không có đơn chuyển kho đủ điều kiện.');

    const weekStart = startOfWeekInTimeZone(planningEpoch, branch.timezone);
    const historyCutoff = effectiveStartTime ?? planningEpoch;
    const historyStart = startOfWeekInTimeZone(historyCutoff, branch.timezone).getTime();
    const configuredRest = resolveVietnamDrivingRestPolicy(workPolicies, planningEpoch);
    const drivingRestPolicy = rollingDispatch && hubMode ? {
      ...configuredRest,
      enabled: true,
      rest_allowance_during_service: false,
      max_daily_work_sec: 10 * 3600,
      max_overtime_minutes: 120,
    } : rollingDispatch ? configuredRest : {
      ...configuredRest,
      enabled: true,
      max_weekly_driving_sec: Math.min(configuredRest.max_weekly_driving_sec ?? 48 * 3600, 48 * 3600),
    };
    const restMs = drivingRestPolicy?.enabled
      ? drivingRestPolicy.min_inter_trip_rest_sec * 1000
      : 0;
    const rawPriorDriverAssignments =
      drivers.length > 0 && this.prisma.driverAssignment?.findMany
        ? await this.prisma.driverAssignment.findMany({
            where: {
              driverId: { in: drivers.map((driver) => driver.id) },
              ...occupyingAssignment,
              startTime: { lt: historyCutoff },
              endTime: { gt: new Date(Math.min(historyStart, historyCutoff.getTime() - restMs)) },
              trip: {
                status: {
                  in: [...ACTIVE_TRIP_STATUSES, TripStatus.COMPLETED],
                },
              },
            },
            select: {
              driverId: true,
              startTime: true,
              endTime: true,
              trip: { select: { stops: { select: { actualArrivalTime: true, actualDepartureTime: true } } } },
            },
          })
        : [];
    const drivingHistoryByDriver = new Map<string, DrivingInterval[]>();
    for (const row of rawPriorDriverAssignments) {
      const intervals = drivingHistoryByDriver.get(row.driverId) ?? [];
      intervals.push(...assignmentDrivingIntervals(row, historyStart, historyCutoff.getTime()));
      drivingHistoryByDriver.set(row.driverId, intervals);
    }

    const baseVehicles = candidateVehicles.map((vehicle) => {
      const endDepotLoc =
        rollingDispatch && !hubMode && vehicle.endDepotLocation && vehicle.endDepotLocation.active
          ? vehicle.endDepotLocation
          : null;
      const allowsHazmat = vehicleTypeAllowsHazmat(vehicle.vehicleTypeRecord);
      return {
        id: vehicle.id,
        source_vehicle_id: vehicle.id,
        ...(companyWide ? { crew_branch_id: vehicle.operatingBranchId } : {}),
        plate_number: vehicle.plateNumber,
        model: vehicle.model,
        vehicle_type: vehicle.vehicleTypeRecord.name,
        required_license_category: vehicle.vehicleTypeRecord.requiredLicenseCategory,
        length_cm: vehicle.vehicleTypeRecord.lengthCm,
        width_cm: vehicle.vehicleTypeRecord.widthCm,
        height_cm: vehicle.vehicleTypeRecord.heightCm,
        payload_limit_kg: vehicle.vehicleTypeRecord.payloadCapacityKg,
        door_position: 'REAR',
        ...(hubMode ? hubVehicleGeometry(vehicle.vehicleTypeRecord) : {}),
        temperature_mode: vehicle.vehicleTypeRecord.temperatureMode ?? 'DRY',
        ...(allowsHazmat ? { allows_hazmat: true } : {}),
        has_tail_lift: vehicle.vehicleTypeRecord.hasTailLift ?? false,
        toll_factor: Number(vehicle.vehicleTypeRecord.tollFactor ?? 1),
        return_to_depot: !rollingDispatch || hubMode || (vehicle.returnToDepot ?? true),
        ...(endDepotLoc
          ? {
              end_depot: {
                id: `end_depot:${endDepotLoc.id}`,
                source_location_id: endDepotLoc.id,
                warehouse_location_id: endDepotLoc.id,
                name: endDepotLoc.name,
                latitude: endDepotLoc.latitude,
                longitude: endDepotLoc.longitude,
                ...extractLocationConstraintFields(endDepotLoc),
              },
            }
          : {}),
        depot: {
          id: `depot:${vehicle.planningStart.locationId}`,
          source_location_id: vehicle.planningStart.locationId,
          warehouse_location_id: vehicle.planningStart.locationId,
          name: vehicle.planningStart.name,
          latitude: vehicle.planningStart.latitude,
          longitude: vehicle.planningStart.longitude,
          ...vehicle.planningStart.locationConstraints,
        },
        fuel_consumption_liters_per_100_km: Number(
          vehicle.vehicleTypeRecord.fuelConsumptionLitersPer100Km,
        ),
        load_fuel_surcharge_percent_at_full_payload: Number(
          vehicle.vehicleTypeRecord.loadFuelSurchargePercentAtFullPayload,
        ),
        fixed_operating_cost_vnd: Number(vehicle.vehicleTypeRecord.fixedOperatingCostPerTrip),
      };
    });
    const baseDrivers = drivers.map((driver) => {
      const homeProvince =
        driver.homeProvinceCode ?? driver.homeLocation?.provinceCode ?? null;
      return {
        source_driver_id: driver.id,
        ...(companyWide ? { crew_branch_id: driver.homeBranchId } : {}),
        full_name: driver.fullName,
        license_class: driver.licenseClass,
        fixed_salary_monthly_vnd: Number(driver.fixedSalaryMonthly),
        trip_base_pay_vnd: Number(driver.tripBasePay),
        per_km_pay_vnd: Number(driver.perKmPay),
        ...(driver.homeLocationId ? { home_location_id: driver.homeLocationId } : {}),
        ...(homeProvince ? { home_province_code: homeProvince } : {}),
        ...(driver.strictHomeLocation ? { strict_home_location: true } : {}),
        allows_overnight: Boolean(driver.allowsOvernight),
      };
    });
    const existingReservations = await this.prisma.resourceReservation.findMany({ where: {
      status: { in: [ReservationStatus.HELD, ReservationStatus.ACTIVE, ReservationStatus.COMMITTED] },
      ...(reoptimizeRemaining ? { tripId: { notIn: replacementTripIds } } : {}),
      OR: [{ vehicleId: { in: candidateVehicles.map(vehicle => vehicle.id) } }, { driver: { homeBranchId: branchScope } }],
    } });
    const heldResources = [
      ...existingReservations,
      ...(Array.isArray(rawPriorDriverAssignments) ? rawPriorDriverAssignments : []).map(row => ({
        vehicleId: null, driverId: row.driverId, startsAt: row.startTime, endsAt: row.endTime,
      })),
    ];
    // A later slot would need a verified position after the existing booking.
    const freePrefixEnd = (
      id: string,
      day: ServiceDayWindow,
      kind: 'vehicleId' | 'driverId',
      windowEndOverride?: Date,
    ) =>
      availableBeforeBooking(
        day,
        heldResources.filter(hold => hold[kind] === id),
        kind === 'driverId' ? restMs : 0,
        windowEndOverride,
      );
    const demoStacking = effectiveSettings
      ? toResolvedStackingPolicy(effectiveSettings.stacking)
      : readDemoStackingPolicy(process.env);
    let searchDeadline: number | undefined;
    let cachedCoreMatrix: { key: string; matrix: RoadMatrixResult; queriedAt: Date } | undefined;
    const runHorizon = async (
      dayCount: number,
      remainingSeconds: number,
      useRemainingBudget = false,
    ) => {
      const attemptSignal = signal;
      let serviceDays: ServiceDayWindow[];
      try {
        serviceDays = buildServiceDayWindows(
          planningEpoch,
          branch.timezone,
          effectiveWorkStartTime,
          effectiveWorkEndTime,
          dayCount,
          {
            scheduleMode,
            effectiveStartTime,
            allowStartAfterWorkEnd: allowOvernightCustomStart,
          },
        );
      } catch (error: any) {
        throw new BadRequestException(
          error.message || 'Không thể tạo cửa sổ thời gian điều phối',
        );
      }
      const horizonEndsAt = serviceDays[serviceDays.length - 1].endsAt;
      const horizonSeconds = Math.max(dayCount * 86400, serviceDays[serviceDays.length - 1].endSec);
      const optimizerOrders = this.buildOptimizerOrders(
        orders,
        planningEpoch,
        horizonSeconds,
        activeWarehouses,
      );
      const departureDays = rollingDispatch ? serviceDays.slice(0, 1) : serviceDays;
      const hubDriverShifts = hubMode ? await this.prisma.driverShift.findMany({
        where: {
          driverId: { in: baseDrivers.map(driver => driver.source_driver_id) },
          status: 'ACTIVE',
          startsAt: { lte: (rollingDispatch ? serviceDays[serviceDays.length - 1] : departureDays[departureDays.length - 1]).startsAt },
          endsAt: { gt: departureDays[0].startsAt },
        },
        select: { driverId: true, startsAt: true, endsAt: true, readyAt: true, readyAddress: true,
          readyLatitude: true, readyLongitude: true },
        orderBy: { startsAt: 'desc' },
      }) : [];
      const driversForDays = (days: ServiceDayWindow[], lastEnd: Date) => days.flatMap(day => {
        const slotWeek = startOfWeekInTimeZone(day.startsAt, branch.timezone);
        const calendarWeekIndex = Math.round((slotWeek.getTime() - weekStart.getTime()) / (7 * 86_400_000));
        return baseDrivers.flatMap(driver => {
          const shift = hubMode ? hubDriverShifts.find(row => row.driverId === driver.source_driver_id &&
            row.startsAt <= day.startsAt && row.endsAt > day.startsAt) : undefined;
          if (hubMode && (!shift?.readyAt || shift.readyAt > day.startsAt || !shift.readyAddress?.trim() ||
              shift.readyLatitude === null || shift.readyLongitude === null)) return [];
          const driverWindowEnd = driver.allows_overnight ? lastEnd : undefined;
          const freeEndSec = freePrefixEnd(
            driver.source_driver_id,
            day,
            'driverId',
            driverWindowEnd,
          );
          const availableEndSec = shift ? Math.min(freeEndSec, Math.floor((+shift.endsAt - +planningEpoch) / 1000)) : freeEndSec;
          if (availableEndSec <= day.startSec) return [];
          const drivingHistory = drivingHistoryByDriver.get(driver.source_driver_id) ?? [];
          const slotHistoryStart = slotWeek.getTime();
          const slotHistoryMs = drivingHistory.reduce((sum, interval) =>
            sum + Math.max(0, interval.end - Math.max(interval.start, slotHistoryStart)), 0);
          if (!rollingDispatch && drivingRestPolicy.max_weekly_driving_sec != null &&
              Math.ceil(slotHistoryMs / 1000) >= drivingRestPolicy.max_weekly_driving_sec) return [];
          return [{
            ...driver,
            id: `${driver.source_driver_id}::day:${day.serviceDayIndex}`,
            service_day_index: day.serviceDayIndex,
            calendar_week_index: calendarWeekIndex,
            available_end_sec: availableEndSec,
            initial_weekly_driving_sec: Math.ceil(slotHistoryMs / 1000),
            driving_history_intervals_sec: drivingHistory.map(interval => [
              Math.floor((interval.start - planningEpoch.getTime()) / 1000),
              Math.ceil((interval.end - planningEpoch.getTime()) / 1000),
            ]),
          }];
        });
      });
      const driverSlots = driversForDays(serviceDays, horizonEndsAt);
      const departureDriverSlots = rollingDispatch
        ? driverSlots.filter(slot => departureDays.some(day => day.serviceDayIndex === slot.service_day_index))
        : driverSlots;
      if (hubMode && !departureDriverSlots.length && rollingDispatch) {
        throw new ConflictException({
          code: 'HUB_NO_READY_DRIVER_SHIFT',
          message: 'Không có tài xế có ca làm việc và điểm, giờ sẵn sàng phù hợp lúc xuất phát.',
        });
      }
      const resolvedLatePenaltyVnd =
        effectiveSettings?.costPenalty.lateDeliveryPenaltyValue ??
        extractFixedLatePenaltyVnd(
          branch.lateDeliveryPenaltyMode,
          branch.lateDeliveryPenaltyValue,
          0,
        );
      const vehiclesForDays = (days: ServiceDayWindow[], slots = driverSlots, lastEnd = horizonEndsAt) => days.flatMap(day => {
        const dayDriverSlots = slots.filter(
          slot => slot.service_day_index === day.serviceDayIndex,
        );
        return baseVehicles.flatMap(vehicle => {
          const vehicleDayEndSec = freePrefixEnd(vehicle.source_vehicle_id, day, 'vehicleId');
          const returnsToStart = vehicle.end_depot
            ? vehicle.end_depot.source_location_id === vehicle.depot.source_location_id
            : vehicle.return_to_depot;
          // Preserve the departure location assumed by the following booking.
          if (vehicleDayEndSec < day.endSec && !returnsToStart) return [];
          const compatibleDrivers = dayDriverSlots.filter(driver =>
            isDriverCompatibleWithVehicleSlot({ driver, vehicle }),
          );
          const maxCompatibleDriverEndSec = compatibleDrivers.reduce(
            (best, driver) => Math.max(best, driver.available_end_sec),
            0,
          );
          const canExtendOvernight =
            maxCompatibleDriverEndSec > day.endSec && vehicleDayEndSec >= day.endSec;
          const vehicleMaxEndSec = canExtendOvernight
            ? freePrefixEnd(vehicle.source_vehicle_id, day, 'vehicleId', lastEnd)
            : vehicleDayEndSec;
          const availableEndSec = Math.min(vehicleMaxEndSec, maxCompatibleDriverEndSec);
          if (availableEndSec <= day.startSec) return [];
          return [{
            ...vehicle,
            id: `${vehicle.source_vehicle_id}::day:${day.serviceDayIndex}`,
            service_day_index: day.serviceDayIndex,
            available_start_sec: day.startSec,
            available_end_sec: availableEndSec,
          }];
        });
      });
      const snapshot = {
        vehicles: vehiclesForDays(departureDays, departureDriverSlots),
        drivers: departureDriverSlots,
        calendar_work_minutes_by_day: Object.fromEntries(serviceDays.map(day => [
          day.serviceDayIndex, Math.max(0, (day.endSec - day.startSec) / 60),
        ])),
        orders: optimizerOrders,
        policy: {
          fuel_price_per_liter_vnd:
            effectiveSettings?.costPenalty.fuelPricePerLiter ?? Number(branch.fuelPricePerLiter),
          monthly_working_minutes:
            effectiveSettings?.costPenalty.monthlyWorkingMinutes ?? branch.monthlyWorkingMinutes,
          cargo_detour_fixed_vnd_per_km: DEFAULT_CARGO_DETOUR_FIXED_VND_PER_KM,
          cargo_detour_value_rate_per_km: DEFAULT_CARGO_DETOUR_VALUE_RATE_PER_KM,
          unassigned_order_penalty_vnd: DEFAULT_UNASSIGNED_ORDER_PENALTY_VND,
          delivery_grace_days:
            effectiveSettings?.costPenalty.deliveryGraceDays ?? branch.deliveryGraceDays,
          late_delivery_penalty_mode: resolveLatePenaltyModeFromVnd(resolvedLatePenaltyVnd),
          late_delivery_penalty_value: resolvedLatePenaltyVnd,
          ...(drivingRestPolicy ? { driving_rest_policy: {
            ...drivingRestPolicy, week_start_sec: Math.ceil((weekStart.getTime() - planningEpoch.getTime()) / 1000),
          } } : {}),
        },
        planning_epoch_iso: planningEpoch.toISOString(),
        stop_mode: stopMode,
        max_time_seconds: remainingSeconds,
        safety_limit_seconds: remainingSeconds,
        ...(stopMode === 'CONVERGENCE'
          ? {
              convergence_patience:
                optimizationSettings.earlyStopPatience > 0
                  ? optimizationSettings.earlyStopPatience
                  : DEFAULT_CONVERGENCE_PATIENCE,
              ...(optimizationSettings.convergencePatienceSeconds != null
                ? { convergence_patience_seconds: optimizationSettings.convergencePatienceSeconds }
                : {}),
            }
          : {}),
        ...(effectiveSettings?.optimization.hybridSeedCount
          ? { hybrid_seed_count: effectiveSettings.optimization.hybridSeedCount }
          : {}),
        planning_mode: 'ECONOMY' as const,
        ...(stopMode === 'FIXED_CEILING'
          ? useRemainingBudget
            ? { search_time_seconds: remainingSeconds }
            : boundedSearchBudgetSeconds !== undefined
              ? { search_time_seconds: Math.min(remainingSeconds, boundedSearchBudgetSeconds) }
              : {}
          : {}),
      };
      if (!snapshot.vehicles.length || !snapshot.drivers.length) return null;
      let preFetchedRollingMatrix:
        | { coordIndexByKey: Map<string, number>; matrix: RoadMatrixResult; queriedAt: Date }
        | undefined;
      if (rollingDispatch) {
        const firstDayEnd = departureDays[0].endSec;
        if (!rollingPool) {
          if (this.mapboxService.routingSource?.provider === 'VALHALLA') {
            const preCoords: [number, number][] = [];
            const preIndexByKey = new Map<string, number>();
            const addPreCoord = (pt: { latitude: number; longitude: number }) => {
              const key = rollingCoordinateKey(pt);
              if (preIndexByKey.has(key)) return;
              preIndexByKey.set(key, preCoords.length);
              preCoords.push([pt.longitude, pt.latitude]);
            };
            for (const vehicle of snapshot.vehicles) {
              addPreCoord(vehicle.depot);
              if (vehicle.end_depot) addPreCoord(vehicle.end_depot);
            }
            for (const order of optimizerOrders) {
              addPreCoord(order.pickup_location);
              addPreCoord(order.delivery_location);
            }
            if (preCoords.length > 0 && preCoords.length <= MAX_VALHALLA_ROLLING_MATRIX_POINTS) {
              throwIfOptimizationAborted(attemptSignal);
              const preMatrix = await this.mapboxService.getRoadMatrix(
                preCoords,
                attemptSignal ? { signal: attemptSignal } : undefined,
              );
              preFetchedRollingMatrix = {
                coordIndexByKey: preIndexByKey,
                matrix: preMatrix,
                queriedAt: new Date(),
              };
            }
          }
          const effectiveRollingSearchSec =
            stopMode === 'CONVERGENCE'
              ? undefined
              : boundedSearchBudgetSeconds ?? deriveSearchBudgetSeconds(effectiveMaxTimeSeconds);
          const sizing = sizeRollingDispatch(
            optimizerOrders,
            snapshot.vehicles,
            snapshot.drivers,
            replacementOrderIds,
            {
              stopMode,
              effectiveSearchSeconds: effectiveRollingSearchSec,
              routingProvider: this.mapboxService.routingSource?.provider,
              ...(preFetchedRollingMatrix
                ? {
                    roadMatrix: {
                      durationsSeconds: preFetchedRollingMatrix.matrix.durationsSeconds,
                      coordIndexByKey: preFetchedRollingMatrix.coordIndexByKey,
                    },
                  }
                : {}),
              shiftEndSec: firstDayEnd,
              ...(serviceDays[1] ? { nextDispatchSec: serviceDays[1].startSec } : {}),
              ...(drivingRestPolicy?.enabled
                ? {
                    maxDailyDrivingSec: drivingRestPolicy.max_daily_driving_sec,
                    maxWeeklyDrivingSec: drivingRestPolicy.max_weekly_driving_sec ?? null,
                  }
                : {}),
              deliveryGraceDays: snapshot.policy.delivery_grace_days,
              lateDeliveryPenaltyMode: snapshot.policy.late_delivery_penalty_mode,
              lateDeliveryPenaltyValue: snapshot.policy.late_delivery_penalty_value,
            },
          );
          const selected = new Set(sizing.orderIds);
          if ([...replacementOrderIds].some(id => !selected.has(id))) {
            throw new ConflictException('Ca hoặc giới hạn dữ liệu không đủ để xếp lại toàn bộ đơn đã có lịch. Lịch hiện hành vẫn có hiệu lực.');
          }
          orders = orders.filter(order => selected.has(order.id));
          if (!orders.length) {
            throw new ConflictException(sizing.estimatedOrderCount === 0
              ? 'Ca đã chọn không có cặp xe và tài xế tương thích còn giờ làm việc.'
              : 'Đơn đầu vượt giới hạn dữ liệu của một đợt cuốn chiếu. Hãy kiểm tra số kiện và điểm đường.');
          }
          rollingPool = {
            readyOrderCount: readyOrders.length,
            estimatedOrderCount: sizing.estimatedOrderCount,
            ...(sizing.searchProfile ? { searchProfile: sizing.searchProfile } : {}),
            candidates: orders.map(({ id, version }) => ({ id, version })),
          };
          if (persistedJobId) {
            await this.prisma.optimizationJob.update({ where: { id: persistedJobId }, data: {
              requestSnapshot: {
                rollingPool,
                planningEpochIso: planningEpoch.toISOString(),
                replacementTrips: replacementTrips.map(({ id, version }) => ({ id, version })),
              },
            } });
          }
        }
        const selection = new Set(orders.map(order => order.id));
        // Keep each order's full pickup window (like DEMO_SELECTOR) so multi-day overnight
        // trips departing on Day 1 can still pick up return/backhaul loads on Day 2+.
        snapshot.orders = snapshot.orders.filter(order => selection.has(order.source_order_id ?? order.id));
      }
      if (!demoStacking) snapshot.orders = splitOversizedOrdersAcrossFleet(snapshot.orders, baseVehicles);
      if (rollingDispatch && stopMode === 'FIXED_CEILING' && !useRemainingBudget) {
        snapshot.search_time_seconds = resolveAutomaticOptimizationBudget({
          orderCount: orders.length,
          itemCount: snapshot.orders.reduce((sum, order) => sum + order.items.length, 0),
          physicalVehicleCount: Math.min(snapshot.vehicles.length, snapshot.drivers.length),
          virtualVehicleCount: snapshot.vehicles.length,
          maxTimeSeconds: remainingSeconds,
          requestedSearchBudgetSeconds: resolvedSearchBudget,
        }).searchTimeSeconds;
      }
      const vehicleCount = snapshot.vehicles.length;
      const orderCount = orders.length;
      const routingProvider = this.mapboxService.routingSource?.provider;
      const progressDetails = {
        orderCount,
        packageCount: snapshot.orders.reduce(
          (total, order) => total + order.items.length,
          0,
        ),
        physicalVehicleCount: candidateVehicles.length,
        driverCount: drivers.length,
        serviceSlotCount: vehicleCount,
        stopMode,
        ...(rollingConvergence ? {} : { safetyLimitSeconds: snapshot.max_time_seconds }),
        ...(routingProvider ? { routingProvider } : {}),
        ...(snapshot.search_time_seconds !== undefined ? { searchBudgetSeconds: snapshot.search_time_seconds } : {}),
        ...(rollingConvergence ? {} : { maxSolverSeconds: snapshot.max_time_seconds }),
      };
      await reportProgress?.({
        stage: 'BUILDING_MATRIX',
        details: progressDetails,
      });
      const coordinates: [number, number][] = [];
      const coordinateIndexes = new Map<string, number>();
      const addCoordinate = (longitude: number, latitude: number): number => {
        const key = JSON.stringify([longitude, latitude]);
        const existing = coordinateIndexes.get(key);
        if (existing !== undefined) return existing;
        const index = coordinates.length;
        coordinates.push([longitude, latitude]);
        coordinateIndexes.set(key, index);
        return index;
      };
      const knownLocationKeys = new Set<string>();
      const indexes = snapshot.vehicles.map(({ depot }) => {
        knownLocationKeys.add(depot.id);
        if (depot.source_location_id) knownLocationKeys.add(depot.source_location_id);
        if ((depot as { warehouse_location_id?: string }).warehouse_location_id) {
          knownLocationKeys.add(
            String((depot as { warehouse_location_id?: string }).warehouse_location_id),
          );
        }
        return addCoordinate(depot.longitude, depot.latitude);
      });
      for (const order of snapshot.orders) {
        for (const point of [order.pickup_location, order.delivery_location]) {
          knownLocationKeys.add(point.id);
          if (point.source_location_id) knownLocationKeys.add(point.source_location_id);
          if (point.warehouse_location_id) knownLocationKeys.add(point.warehouse_location_id);
          indexes.push(addCoordinate(point.longitude, point.latitude));
        }
      }
      const knownRoundedCoords = new Set(
        coordinates.map(([lng, lat]) => `${lat.toFixed(6)}:${lng.toFixed(6)}`),
      );
      const extraEndKeys = new Set<string>();
      for (const vehicle of snapshot.vehicles) {
        const endDepot = vehicle.end_depot;
        if (!endDepot) continue;
        const endKey =
          (endDepot as { warehouse_location_id?: string }).warehouse_location_id ??
          endDepot.source_location_id ??
          endDepot.id;
        const coordKey = `${endDepot.latitude.toFixed(6)}:${endDepot.longitude.toFixed(6)}`;
        if (
          !knownLocationKeys.has(endDepot.id) &&
          !knownLocationKeys.has(endKey) &&
          !knownRoundedCoords.has(coordKey) &&
          !extraEndKeys.has(endKey)
        ) {
          extraEndKeys.add(endKey);
          knownLocationKeys.add(endKey);
          knownRoundedCoords.add(coordKey);
          indexes.push(addCoordinate(endDepot.longitude, endDepot.latitude));
        }
      }
      const coreKey = JSON.stringify(coordinates);
      const matrixOptions = attemptSignal ? { signal: attemptSignal } : undefined;
      if (cachedCoreMatrix?.key !== coreKey) {
        const preIndices = preFetchedRollingMatrix
          ? coordinates.map(([lng, lat]) =>
              preFetchedRollingMatrix!.coordIndexByKey.get(rollingCoordinateKey({ latitude: lat, longitude: lng })))
          : null;
        if (preFetchedRollingMatrix && preIndices && preIndices.every((idx): idx is number => idx !== undefined)) {
          const src = preFetchedRollingMatrix.matrix;
          cachedCoreMatrix = {
            key: coreKey,
            matrix: {
              distancesMeters: preIndices.map(i => preIndices.map(j => src.distancesMeters[i][j])),
              durationsSeconds: preIndices.map(i => preIndices.map(j => src.durationsSeconds[i][j])),
            },
            queriedAt: preFetchedRollingMatrix.queriedAt,
          };
        } else {
          throwIfOptimizationAborted(attemptSignal);
          const matrix = await this.mapboxService.getRoadMatrix(coordinates.slice(), matrixOptions);
          cachedCoreMatrix = { key: coreKey, matrix, queriedAt: new Date() };
        }
      }
      const { matrix, queriedAt: matrixQueriedAt } = cachedCoreMatrix;

      const requiredForAttempt = replacementOrderIds;
      const payload = {
        job_id: persistedJobId ?? `request-${randomUUID()}`,
        vehicles: snapshot.vehicles,
        drivers: snapshot.drivers,
        calendar_work_minutes_by_day: snapshot.calendar_work_minutes_by_day,
        orders: snapshot.orders,
        policy: snapshot.policy,
        demo_stacking: demoStacking,
        ...(rollingDispatch ? {
          rolling_next_dispatch_sec: serviceDays[1].startSec,
          rolling_benchmark_vehicles: vehiclesForDays(serviceDays),
          rolling_benchmark_drivers: driverSlots,
        } : {}),
        ...(rollingDispatch && requiredForAttempt.size
          ? { rolling_required_order_ids: [...requiredForAttempt] }
          : {}),
        stop_mode: snapshot.stop_mode,
        ...(!rollingConvergence ? {
          max_time_seconds: snapshot.max_time_seconds,
          safety_limit_seconds: snapshot.safety_limit_seconds,
        } : {}),
        ...(stopMode === 'CONVERGENCE' ? rollingPatience(rollingPool?.searchProfile, candidateVehicles.length) : {}),
        ...(snapshot.convergence_patience !== undefined
          ? { convergence_patience: snapshot.convergence_patience }
          : {}),
        ...(stopMode === 'CONVERGENCE' && snapshot.convergence_patience_seconds != null
          ? { convergence_patience_seconds: snapshot.convergence_patience_seconds }
          : {}),
        ...(snapshot.hybrid_seed_count !== undefined ? { hybrid_seed_count: snapshot.hybrid_seed_count } : {}),
        ...(snapshot.planning_mode ? { planning_mode: snapshot.planning_mode } : {}),
        ...(snapshot.search_time_seconds !== undefined
          ? { search_time_seconds: snapshot.search_time_seconds }
          : {}),
        distance_matrix_meters: matrix.distancesMeters,
        duration_matrix_seconds: matrix.durationsSeconds,
        ...(indexes.length === coordinates.length ? {} : { matrix_node_indexes: indexes }),
      };

      if (persistedJobId) {
        const calendar = await calendarSnapshot(this.prisma, candidateVehicles.map(v => v.id), drivers.map(d => d.id), serviceDays[0].startsAt, serviceDays[serviceDays.length - 1].endsAt);
        const requestSnapshot = {
          ...(hubMode ? { transportMode: 'HUB_TO_HUB' as const } : {}),
          resourceCalendar: JSON.parse(JSON.stringify(calendar)) as Prisma.InputJsonValue,
          ...(reoptimizeRemaining ? {
            replacementTrips: replacementTrips.map(({ id, version }) => ({ id, version })),
          } : {}),
          ...(rollingPool ? { rollingPool } : {}),
          branchId,
          ...(companyWide ? { companyWide: true } : {}),
          planningEpochIso: planningEpoch.toISOString(),
          scheduleMode: scheduleMode ?? null,
          ...(effectiveStartTime ? { earliestDepartureAt: effectiveStartTime.toISOString() } : {}),
          searchBudgetSeconds: searchBudgetSeconds ?? null,
          resources: {
            orders: orders.map((order) => ({
              id: order.id,
              version: order.version,
            })),
            vehicles: candidateVehicles.map((vehicle) => ({
              id: vehicle.id,
              updatedAt: vehicle.updatedAt.toISOString(),
              vehicleTypeUpdatedAt: vehicle.vehicleTypeRecord.updatedAt.toISOString(),
            })),
            drivers: drivers.map((driver) => ({
              id: driver.id,
              updatedAt: driver.updatedAt.toISOString(),
            })),
          },
          vehicleLocationProvenance: candidateVehicles.map((vehicle) => ({
            vehicleId: vehicle.id,
            source: vehicle.planningStart.source,
            depotLocationId: vehicle.planningStart.locationId,
            depotLocationCode: vehicle.planningStart.locationCode,
            lastGpsMeasuredAt: vehicle.lastLocationAt?.toISOString() ?? null,
          })),
          matrixProvenance: {
            ...this.mapboxService.routingSource,
            queriedAt: matrixQueriedAt.toISOString(),
            indexes: [
              ...snapshot.vehicles.map((vehicle, index) => ({
                index,
                kind: 'VEHICLE_START',
                id: vehicle.id,
              })),
              ...snapshot.orders.flatMap((order, orderIndex) => [
                {
                  index: vehicleCount + orderIndex * 2,
                  kind: 'PICKUP',
                  id: order.pickup_location.id,
                  orderId: order.id,
                },
                {
                  index: vehicleCount + orderIndex * 2 + 1,
                  kind: 'DELIVERY',
                  id: order.delivery_location.id,
                  orderId: order.id,
                },
              ]),
            ],
          },
          // Keep matrix metadata in PostgreSQL without persisting the cell values.
          optimizerPayload: {
            ...payload,
            distance_matrix_meters: undefined,
            duration_matrix_seconds: undefined,
            matrixSummary: {
              uniqueCoordinateCount: matrix.distancesMeters.length,
              expandedNodeCount: indexes.length,
            },
          },
          optimizerPayloadHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
          ...(rollingDispatch ? {
            scheduleDemoSeed: {
              service_windows: serviceDays.map(day => [day.startSec, day.endSec]),
              request: {
                job_id: payload.job_id,
                orders: demoStacking
                  ? this.buildOptimizerOrders(readyOrders, planningEpoch, horizonSeconds, activeWarehouses)
                  : splitOversizedOrdersAcrossFleet(
                    this.buildOptimizerOrders(readyOrders, planningEpoch, horizonSeconds, activeWarehouses),
                    baseVehicles,
                  ),
                vehicles: vehiclesForDays(serviceDays),
                drivers: driverSlots,
                calendar_work_minutes_by_day: snapshot.calendar_work_minutes_by_day,
                policy: payload.policy,
                demo_stacking: payload.demo_stacking,
                stop_mode: payload.stop_mode,
                max_time_seconds: snapshot.max_time_seconds,
                safety_limit_seconds: snapshot.safety_limit_seconds,
                ...(payload.planning_mode ? { planning_mode: payload.planning_mode } : {}),
                ...(payload.search_time_seconds !== undefined ? { search_time_seconds: payload.search_time_seconds } : {}),
                ...(payload.convergence_patience !== undefined ? { convergence_patience: payload.convergence_patience } : {}),
                ...(snapshot.convergence_patience_seconds != null
                  ? { convergence_patience_seconds: snapshot.convergence_patience_seconds }
                  : {}),
                ...(payload.hybrid_seed_count !== undefined ? { hybrid_seed_count: payload.hybrid_seed_count } : {}),
              },
            },
          } : {}),
        };
        await this.prisma.optimizationJob.update({
          where: { id: persistedJobId },
          data: {
            policyVersion: effectiveSettings?.policyVersion ?? null,
            requestSnapshot: requestSnapshot as unknown as Prisma.InputJsonValue,
            ...(!rollingDispatch ? { requestHash: createHash('sha256').update(JSON.stringify(requestSnapshot)).digest('hex') } : {}),
          },
        });
      }

      await reportProgress?.({
        stage: 'SEARCHING_SOLUTIONS',
        details: progressDetails,
      });

      throwIfOptimizationAborted(attemptSignal);
      let rankedResults: FleetOptimizationCandidateResult[];
      searchDeadline ??= Date.now() + effectiveMaxTimeSeconds * 1000;
      const solveTimeoutMs = rollingConvergence ? 0 : Math.max(
        120000,
        (Math.max(
          snapshot.max_time_seconds,
          snapshot.search_time_seconds ?? budgetPlan.estimatedSolverSeconds,
        ) +
          (orders.length >= 50 ? 240 : 120)) *
          1000,
      );
      const useAsyncFleetJob = Boolean(persistedJobId) && typeof axios.get === 'function';
      let responseData: any;
      try {
        if (useAsyncFleetJob && persistedJobId) {
          responseData = await this.solveFleetJobAsync(payload, {
            persistedJobId,
            attemptSignal,
            reportProgress,
            baseProgressDetails: progressDetails,
            timeoutMs: solveTimeoutMs,
          });
        } else {
          const response = await axios.post(
            `${this.optimizerUrl}/optimize-fleet/candidates?max_candidates=1`,
            payload,
            {
              timeout: solveTimeoutMs,
              ...(attemptSignal ? { signal: attemptSignal } : {}),
            },
          );
          responseData = response.data;
        }
        try {
          assertFleetOptimizationBatchResult(responseData, rollingDispatch);
        } catch (validationError) {
          throw new InvalidOptimizerResultException(
            validationError instanceof Error ? validationError.message : 'Kết quả tối ưu không hợp lệ.',
          );
        }
        if (!responseData.candidates.length) {
          return { timedOut: responseData.no_plan_status === 'TIMEOUT' } as const;
        }
        rankedResults = responseData.candidates;
        if (rankedResults.some(candidate => candidate.result.package_contract_version !== '1')) {
          throw new OptimizerCompatibilityException();
        }
        const finalConv = responseData.convergence_progress;
        if (reportProgress && (finalConv || responseData.stop_reason)) {
          await reportProgress({
            stage: 'SEARCHING_SOLUTIONS',
            details: {
              ...progressDetails,
              candidateCount: rankedResults.length,
              ...(finalConv
                ? {
                    phase: finalConv.phase,
                    elapsedSec: finalConv.elapsed_sec,
                    isSinglePass: Boolean(finalConv.is_single_pass),
                    minExploreSec: finalConv.min_explore_sec,
                    stagnantSec: finalConv.stagnant_sec,
                    patienceSec: finalConv.patience_sec,
                    ...(typeof finalConv.safety_limit_sec === 'number'
                      ? { safetyLimitSec: finalConv.safety_limit_sec }
                      : {}),
                    activeRoutes: finalConv.active_routes,
                    cycle: finalConv.cycle,
                    minCycles: finalConv.min_cycles,
                    stagnantCycles: finalConv.stagnant_cycles,
                    patience: finalConv.patience,
                    restartCount: finalConv.restart_count,
                    maxRestarts: finalConv.max_restarts,
                    bestScore: finalConv.best_score ?? null,
                    ...operatingCostProgress(finalConv),
                    servedCount: finalConv.served_count,
                    lastImprovedAt: finalConv.last_improved_at ?? null,
                    lastImprovedSecAgo: finalConv.last_improved_sec_ago ?? null,
                    hasVerifiedSolution: Boolean(finalConv.has_verified_solution ?? true),
                    lastResetReason: finalConv.last_reset_reason ?? null,
                    scoreHistory: Array.isArray(finalConv.score_history) ? finalConv.score_history : undefined,
                  }
                : {}),
              ...(responseData.stop_reason ? { stopReason: responseData.stop_reason } : {}),
            },
          });
        }
      } catch (error: any) {
        if (isOptimizationAbortError(error, attemptSignal)) {
          throw new OptimizationCancelledError();
        }
        if (error instanceof OptimizerCompatibilityException || error instanceof InvalidOptimizerResultException
          || error instanceof OptimizerExecutionFailedException) throw error;
        const detail = error.response?.data?.detail;
        if (error.response?.status === 422 && Array.isArray(detail) &&
          detail.some(issue => issue?.type === 'extra_forbidden' &&
            Array.isArray(issue.loc) &&
            ['crew_branch_id', 'matrix_node_indexes', 'rolling_next_dispatch_sec', 'rolling_required_order_ids'].includes(issue.loc.at(-1)))) {
          throw new OptimizerCompatibilityException();
        }
        const detailMsg = Array.isArray(detail)
          ? detail.map((d: any) => `${d.loc?.join('.')}: ${d.msg}`).join('; ')
          : typeof detail === 'string'
            ? detail
            : null;
        const message =
          detailMsg ||
          error.response?.data?.message ||
          error.message ||
          'Không thể nhận chuỗi nghiệm từ Optimization Engine';
        const isHttpTimeout =
          error?.code === 'ECONNABORTED' ||
          error?.code === 'ETIMEDOUT' ||
          error?.response?.status === 504 ||
          /timeout of \d+ms exceeded/i.test(String(error?.message ?? ''));
        if (isHttpTimeout) {
          throw new GatewayTimeoutException(message);
        }
        throw new ServiceUnavailableException(message);
      }

      return { rankedResults, snapshot, progressDetails };
    };

    // Grow the available shifts on the same orders and resource snapshot.
    // Start the search clock at the first optimizer request. Bound attempts that
    // have no eligible resource slots before a request is possible.
    const preparationDeadline = Date.now() + effectiveMaxTimeSeconds * 1000;
    // A Monday start needs an eighth shift to include the next weekly reset.
    const startsMonday = planningEpoch.getTime() - weekStart.getTime() < 86_400_000;
    let dayCount = INITIAL_PLANNING_DAYS + (!rollingDispatch && startsMonday ? 1 : 0);
    let attempt = await runHorizon(dayCount, effectiveMaxTimeSeconds);
    if (rollingDispatch && (!attempt || 'timedOut' in attempt)) {
      if (activeSuffixes.plans.length) return activeOnly(['Chưa tìm được phương án giao đủ cho các đơn chuyển kho trong ca đã chọn.']);
      if (attempt?.timedOut) throw new GatewayTimeoutException('Hết thời gian kiểm chứng phương án trong ca đã chọn.');
      if (replacementOrderIds.size) {
        throw new ConflictException('Chưa tìm được lịch đủ đơn đã có lịch trong ca đã chọn. Lịch hiện hành vẫn có hiệu lực.');
      }
      throw new ConflictException('Chưa tìm được lịch khả thi cho các đơn chuyển kho trong ca đã chọn.');
    }
    let retriedTimedOutHorizon = false;
    while (!attempt || 'timedOut' in attempt) {
      const remainingSeconds = Math.floor(((searchDeadline ?? preparationDeadline) - Date.now()) / 1000);
      const timedOutCompanyBatch = companyWide && orders.length >= 50 && attempt?.timedOut === true;
      if (remainingSeconds < 2 ||
          (timedOutCompanyBatch && (retriedTimedOutHorizon || !budgetPlan.canRetryOnRemainingBudget))) {
        if (activeSuffixes.plans.length) return activeOnly(['Chưa tìm được phương án giao đủ cho các đơn chờ trong thời gian tìm kiếm.']);
        throw new GatewayTimeoutException('Chưa tìm được lịch giao đủ toàn bộ đơn và kiện trong thời gian tìm kiếm.');
      }
      // A timeout gives no evidence that more shifts would help. Reuse the
      // same horizon once, even if the remaining budget is shorter.
      if (timedOutCompanyBatch) {
        retriedTimedOutHorizon = true;
        attempt = await runHorizon(dayCount, remainingSeconds, true);
      } else {
        dayCount += INITIAL_PLANNING_DAYS;
        attempt = await runHorizon(dayCount, remainingSeconds);
      }
    }
    const { rankedResults, snapshot, progressDetails } = attempt;
    await reportProgress?.({
      stage: 'BUILDING_ROUTE_GEOMETRY',
      details: {
        ...progressDetails,
        candidateCount: rankedResults.length,
      },
    });

    const routeDetailsCache = new Map<
      string,
      ReturnType<MapboxService['getRoute']>
    >();
    const cloneRouteGeometry = <T>(geometry: T): T => {
      if (!geometry || typeof geometry !== 'object') {
        return geometry;
      }
      const record = geometry as Record<string, unknown>;
      return {
        ...record,
        ...(Array.isArray(record.coordinates)
          ? {
              coordinates: record.coordinates.map((pt) =>
                Array.isArray(pt) ? [...pt] : pt,
              ),
            }
          : {}),
        ...(Array.isArray(record.waypoint_indices)
          ? {
              waypoint_indices: [...record.waypoint_indices],
            }
          : {}),
      } as T;
    };
    const getDeduplicatedRoute = async (
      routeCoordinates: [number, number][],
    ) => {
      throwIfOptimizationAborted(signal);
      const cacheKey = routeCoordinates
        .map(([lng, lat]) => `${lng.toFixed(6)},${lat.toFixed(6)}`)
        .join(';');
      let pending = routeDetailsCache.get(cacheKey);
      if (!pending) {
        pending = (
          signal
            ? this.mapboxService.getRoute(routeCoordinates, { signal })
            : this.mapboxService.getRoute(routeCoordinates)
        ).catch((err) => {
          routeDetailsCache.delete(cacheKey);
          throw err;
        });
        routeDetailsCache.set(cacheKey, pending);
      }
      const details = await pending;
      return {
        ...details,
        geometry: cloneRouteGeometry(details.geometry),
      };
    };
    const candidates: StoredOptimizationCandidate[] = [];
    const orderedResults = hubMode ? prioritizeEquivalentHubPlans(rankedResults, warehouseQueue) : rankedResults;
    const arrivals = new Map<string, ConflictException | null>();
    let lastDriverArrivalError: ConflictException | undefined;
    for (const candidate of orderedResults) {
      const result = { ...candidate.result, diagnostics: [...candidate.result.diagnostics, ...vehicleDiagnostics] };
      if (hubMode) {
        let validCrew = true;
        for (const route of result.routes) {
          if (!route.driver_id || !route.depot) throw new ServiceUnavailableException('Optimizer trả tuyến thiếu tài xế hoặc kho xuất phát.');
          const key = JSON.stringify([route.driver_id, route.start_time_sec, route.depot.latitude, route.depot.longitude]);
          if (!arrivals.has(key)) {
            try {
              await driverArrivalEvidence(this.prisma, this.mapboxService, route.driver_id,
                new Date(+planningEpoch + route.start_time_sec * 1000), route.depot);
              arrivals.set(key, null);
            } catch (error) {
              if (!(error instanceof ConflictException)) throw error;
              arrivals.set(key, error);
            }
          }
          const error = arrivals.get(key);
          if (error) {
            lastDriverArrivalError = error;
            validCrew = false;
            break;
          }
        }
        if (!validCrew) continue;
      }
      const deferred = new Set(result.unassigned_orders.map(order => order.order_id));
      const scheduledOrders = rollingPool ? orders.filter(order => !deferred.has(order.id)) : orders;
      const scheduledIds = new Set(scheduledOrders.map(order => order.id));
      if ([...replacementOrderIds].some(id => !scheduledIds.has(id))) {
        throw new ServiceUnavailableException('Optimizer chưa bố trí đủ đơn của các chuyến cần thay.');
      }
      if (rollingPool && (deferred.size !== result.unassigned_orders.length ||
          scheduledOrders.length + deferred.size !== orders.length || !scheduledOrders.length)) {
        throw new ServiceUnavailableException('Optimizer trả danh sách đơn chờ không khớp với tập ứng viên.');
      }
      const pendingPickup = new Map(scheduledOrders.flatMap(order => order.items.flatMap(item =>
        item.packages.filter(pkg => !rollingPool || pkg.status === PackageStatus.READY)
          .map(pkg => [pkg.id, order.id] as const))));
      const pendingDelivery = new Map(pendingPickup);
      const inboundTransferAllocs = new Set(
        (result.transfer_handoffs ?? []).map(h => h.inbound_allocation_id),
      );
      const outboundTransferAllocs = new Set(
        (result.transfer_handoffs ?? []).map(h => h.outbound_allocation_id),
      );
      const pendingHubDrop = new Map<string, string>();
      const pendingHubLoad = new Map<string, string>();
      for (const h of result.transfer_handoffs ?? []) {
        if (!scheduledIds.has(h.order_id)) {
          throw new ServiceUnavailableException('Optimizer trả trung chuyển cho đơn ngoài tập đã xếp.');
        }
        for (const pkgId of h.package_ids) {
          if (pendingPickup.get(pkgId) !== h.order_id || pendingHubDrop.has(pkgId)) {
            throw new ServiceUnavailableException('Optimizer trả kiện trung chuyển không hợp lệ.');
          }
          pendingHubDrop.set(pkgId, h.order_id);
          pendingHubLoad.set(pkgId, h.order_id);
        }
      }
      for (const route of result.routes) {
        for (const stop of route.stops) {
          if (rollingPool && (!scheduledIds.has(stop.order_id) || route.service_day_index !== 0)) {
            throw new ServiceUnavailableException('Optimizer trả đơn hoặc ca nằm ngoài phương án chuyển kho.');
          }
          const pickup = stop.stop_type === 'PICKUP';
          const isHubDrop = !pickup && inboundTransferAllocs.has(stop.allocation_id);
          const isHubLoad = pickup && outboundTransferAllocs.has(stop.allocation_id);
          const pending = isHubDrop
            ? pendingHubDrop
            : isHubLoad
              ? pendingHubLoad
              : pickup
                ? pendingPickup
                : pendingDelivery;
          for (const id of pickup ? stop.items_loaded : stop.items_unloaded) {
            if (pending.get(id) !== stop.order_id) throw new ServiceUnavailableException('Optimizer trả kiện trùng hoặc sai đơn.');
            pending.delete(id);
          }
        }
      }
      if (pendingPickup.size || pendingDelivery.size || pendingHubDrop.size || pendingHubLoad.size) {
        throw new ServiceUnavailableException('Optimizer trả phương án chưa đủ kiện.');
      }
      if (rollingPool) {
        result.rolling_dispatch = {
          readyOrderCount: rollingPool.readyOrderCount,
          estimatedOrderCount: rollingPool.estimatedOrderCount,
          candidateOrderCount: orders.length,
          scheduledOrderCount: scheduledOrders.length,
          deferredOrders: result.unassigned_orders,
          outsideCandidateCount: rollingPool.readyOrderCount - orders.length,
          deferredLatePenaltyEstimateVnd: result.deferred_late_penalty_estimate_vnd ?? 0,
        };
        result.status = 'SUCCESS';
        result.unassigned_orders = [];
      }
      if (replacementTrips.length) {
        result.remaining_replan = {
          replacedTripCount: replacementTrips.length,
          replannedOrderCount: replacementOrderIds.size,
          newOrderCount: scheduledOrders.length - replacementOrderIds.size,
          previousDistanceKm: replacementTrips.reduce((total, trip) => total + trip.totalDistanceKm, 0),
        };
      }
      await Promise.all(
        result.routes.map(async (route) => {
          const vehicle = snapshot.vehicles.find(
            (item) => item.id === route.route_id,
          );
          if (!vehicle)
            throw new Error(`Optimizer trả route_id lạ: ${route.route_id}`);
          const lastStop = route.stops[route.stops.length - 1];
          const routeEnd =
            route.end_location !== undefined
              ? route.end_location
              : vehicle.return_to_depot === false
                ? null
                : vehicle.depot;
          const shouldAppendEnd =
            Boolean(routeEnd) &&
            (!lastStop ||
              Math.abs(routeEnd!.latitude - lastStop.latitude) > 1e-6 ||
              Math.abs(routeEnd!.longitude - lastStop.longitude) > 1e-6);
          const routeCoordinates: [number, number][] = [
            [vehicle.depot.longitude, vehicle.depot.latitude],
            ...route.stops.map(
              (stop) => [stop.longitude, stop.latitude] as [number, number],
            ),
            ...(shouldAppendEnd
              ? [[routeEnd!.longitude, routeEnd!.latitude] as [number, number]]
              : []),
          ];
          const routeDetails = await getDeduplicatedRoute(routeCoordinates);
          if (companyWide) {
            const physicalVehicle = candidateVehicles.find(item => item.id === route.vehicle_id);
            if (!physicalVehicle) throw new ServiceUnavailableException('Optimizer trả xe ngoài danh sách ứng viên');
            route.managing_branch_id = physicalVehicle.operatingBranchId;
          }
          route.depot = vehicle.depot;
          route.route_geometry = routeDetails.geometry;
        }),
      );
      const proposal: OptimizationProposal = {
        ...(hubMode ? { transportMode: 'HUB_TO_HUB' as const } : {}),
        branchId,
        ...(companyWide ? { companyWide: true } : {}),
        ...(replacementTrips.length ? {
          replacementTrips: replacementTrips.map(({ id, version }) => ({ id, version })),
        } : {}),
        planningEpochIso: planningEpoch.toISOString(),
        scheduleMode: scheduleMode ?? undefined,
        expiresAt: optimizationProposalExpiry(planningEpoch, result.routes),
        resources: {
          orders: scheduledOrders.map((order) => ({
            id: order.id,
            version: order.version,
          })),
          vehicles: candidateVehicles.map((vehicle) => ({
            id: vehicle.id,
            updatedAt: vehicle.updatedAt.toISOString(),
            vehicleTypeUpdatedAt: vehicle.vehicleTypeRecord.updatedAt.toISOString(),
          })),
          drivers: drivers.map((driver) => ({
            id: driver.id,
            updatedAt: driver.updatedAt.toISOString(),
          })),
        },
        ...activeProposalFields,
        result: JSON.parse(JSON.stringify({ ...result, ...activeResultFields })),
      };
      candidates.push({
        proposal,
        signature: signOptimizationProposal(
          proposal,
          this.optimizationProposalSecret,
        ),
        rank: candidate.rank,
        searchStrategy: candidate.search_strategy,
        solverObjective: candidate.solver_objective,
        isBestFound: candidate.is_best_found,
        ...(candidate.comparison_role !== undefined ? { comparisonRole: candidate.comparison_role } : {}),
        ...(candidate.peak_driving_sec !== undefined ? { peakDrivingSec: candidate.peak_driving_sec } : {}),
        ...(candidate.p90_driving_sec !== undefined ? { p90DrivingSec: candidate.p90_driving_sec } : {}),
        ...(candidate.delivered_p90_sec !== undefined ? { deliveredP90Sec: candidate.delivered_p90_sec } : {}),
      });
    }

    if (!candidates.length && lastDriverArrivalError) throw lastDriverArrivalError;
    return {
      best: candidates[0],
      candidates,
    } satisfies StoredOptimizationCandidateBatch;
  }

  async applyAutomaticOptimization(
    dto: ApplyAutomaticOptimizationDto,
    user: Principal,
    sourceJobId?: string,
    sourceCandidateNumber?: number,
    costSelectionReason?: string,
  ) {
    try {
      assertOptimizationProposal(dto.proposal);
    } catch (error) {
      throw new BadRequestException(
        error.message || 'Proposal tối ưu không hợp lệ',
      );
    }
    const proposal = dto.proposal;
    const publishOnApply = Boolean(sourceJobId) && hasCompanyPermission(user, TRIP_SCHEDULE_PUBLISH);
    if ((proposal.replacementTrips?.length || proposal.activeTripSuffixes?.length) && !sourceJobId) {
      throw new BadRequestException('Hãy áp dụng phương án tái tối ưu từ job đã lưu.');
    }
    const companyWide = proposal.companyWide === true;
    if (companyWide) {
      assertCompanyPermission(user, 'trips.plan');
      if (!sourceJobId) throw new BadRequestException('Hãy áp dụng phương án toàn công ty từ job đã lưu');
    }
    const branchId = resolveBranchScope(user, proposal.branchId);
    if (branchId !== proposal.branchId) {
      throw new ForbiddenException(
        'Không có quyền áp dụng kế hoạch ngoài chi nhánh',
      );
    }
    if (
      !verifyOptimizationProposalSignature(
        proposal,
        dto.signature,
        this.optimizationProposalSecret,
      )
    ) {
      throw new ForbiddenException(
        'Kết quả tối ưu đã bị thay đổi hoặc chữ ký không hợp lệ',
      );
    }
    const assertNotExpired = () => {
      if (Date.parse(proposal.expiresAt) <= Date.now()) {
        throw new ConflictException('Kết quả tối ưu đã hết hạn, hãy chạy tối ưu lại');
      }
    };
    assertNotExpired();
    if (proposal.result.status !== 'SUCCESS' || proposal.result.unassigned_orders.length > 0) {
      throw new BadRequestException(
        `Không thể áp dụng kết quả ở trạng thái [${proposal.result.status}]`,
      );
    }
    if (!proposal.result.routes.length && !proposal.activeTripSuffixes?.length) {
      throw new BadRequestException(
        'Kết quả tối ưu không có tuyến nào để áp dụng',
      );
    }

    const orderIds = Array.from(
      new Set(
        proposal.result.routes.flatMap((route) =>
          route.stops.map((stop) => stop.order_id),
        ),
      ),
    );
    const vehicleIds = Array.from(
      new Set(proposal.result.routes.map((route) => route.vehicle_id)),
    );
    const driverIds = Array.from(
      new Set(
        proposal.result.routes
          .map((route) => route.driver_id)
          .filter(Boolean) as string[],
      ),
    );
    if (proposal.result.routes.length && (
      orderIds.length === 0 ||
      driverIds.length === 0 ||
      vehicleIds.length === 0 ||
      proposal.result.routes.some((route) => !route.driver_id)
    )) {
      throw new BadRequestException(
        'Mỗi tuyến phải có xe, tài xế và ít nhất một đơn hàng',
      );
    }

    const preparationMinutes =
      proposal.scheduleMode === AutomaticDispatchScheduleMode.CURRENT_TIME
        ? (typeof this.settingsService?.resolveEffectiveSettings === 'function'
            ? (await this.settingsService.resolveEffectiveSettings(companyWide ? null : branchId))?.optimization
                .dispatchPreparationMinutes
            : undefined) ?? COMPANY_SETTING_DEFAULTS.optimization.dispatchPreparationMinutes
        : undefined;

    const driverArrivals = new Map<string, Awaited<ReturnType<typeof driverArrivalEvidence>>>();
    if (proposal.transportMode === 'HUB_TO_HUB') {
      const routes = proposal.result.routes;
      for (let i = 0; i < routes.length; i += 4) {
        await Promise.all(routes.slice(i, i + 4).map(async route => {
          if (!route.driver_id || !route.depot) throw new ConflictException('Phương án thiếu tài xế hoặc kho xuất phát.');
          driverArrivals.set(route.vehicle_id + ':' + route.start_time_sec, await driverArrivalEvidence(this.prisma, this.mapboxService, route.driver_id,
            new Date(Date.parse(proposal.planningEpochIso) + route.start_time_sec * 1000), route.depot));
        }));
      }
    }
    const bulkPublish = publishOnApply && companyWide && proposal.transportMode === 'HUB_TO_HUB'
      && !proposal.replacementTrips?.length && !proposal.activeTripSuffixes?.length
      && vehicleIds.length === proposal.result.routes.length && driverIds.length === proposal.result.routes.length;
    const applied = await this.prisma.$transaction(
      async (tx) => {
        const cohort = proposal.transportMode === 'HUB_TO_HUB' ? configuredAutomaticDemoOrders() ?? await hubDemoCohort(tx) : undefined;
        if (cohort && (proposal.activeTripSuffixes?.length ||
            await tx.order.count({ where: { AND: [cohort, { id: { in: orderIds } }] } }) !== orderIds.length)) {
          throw new ConflictException({
            code: 'HUB_DEMO_COHORT_CHANGED',
            message: 'Phương án chứa đơn hoặc chuyến ngoài bộ demo hiện tại. Hãy chạy tối ưu lại.',
          });
        }
        if (sourceJobId) {
          const claimedJob = await tx.optimizationJob.updateMany({
            where: {
              id: sourceJobId,
              branchId,
              status: 'SUCCEEDED',
              ...(companyWide ? { parameters: { path: ['companyWide'], equals: true } } : {}),
            },
            data: { status: 'APPLYING' },
          });
          if (claimedJob.count !== 1) {
            throw new ConflictException(
              'Optimization job đang được áp dụng, đã áp dụng hoặc không còn hợp lệ',
            );
          }
        }
        if (proposal.replacementTrips?.length) {
          const replacementScope = companyWide
            ? { in: (await tx.branch.findMany({ where: { active: true }, select: { id: true } })).map(branch => branch.id) }
            : branchId;
          await this.releaseReplacedTripPlans(
            tx, proposal, replacementScope, orderIds, vehicleIds, driverIds, user, sourceJobId, cohort,
          );
        } else {
          await this.acquireApplicationLocks(tx, vehicleIds, driverIds, orderIds);
        }
        assertNotExpired();
        let pendingActiveTripCount = 0;
        let skippedActiveTripCount = 0;
        if (sourceJobId && proposal.activeTripSuffixes?.length) {
          const activeScope = companyWide
            ? { in: (await tx.branch.findMany({ where: { active: true }, select: { id: true } })).map(branch => branch.id) }
            : branchId;
          for (const plan of proposal.activeTripSuffixes ?? []) {
            if (await approveActiveTripSuffix(tx, plan, activeScope, user, sourceJobId)) {
              pendingActiveTripCount++;
            } else {
              skippedActiveTripCount++;
            }
          }
          if (!pendingActiveTripCount && !proposal.result.routes.length) {
            throw new ConflictException('Điểm đang phục vụ đã thay đổi. Hãy chạy tối ưu lại.');
          }
        }
        if (orderIds.length) {
          await tx.$queryRaw(Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(orderIds)}) ORDER BY id FOR UPDATE`);
        }
        if (bulkPublish) {
          // Lock the union once. Branch ownership, driver permissions and each order stop
          // are verified against these locked rows when materializing the signed routes.
          await tx.$queryRaw(Prisma.sql`SELECT id FROM vehicles WHERE id IN (${Prisma.join(vehicleIds)}) ORDER BY id FOR SHARE`);
          await tx.$queryRaw(Prisma.sql`SELECT id FROM drivers WHERE id IN (${Prisma.join(driverIds)}) ORDER BY id FOR SHARE`);
          await tx.$queryRaw(Prisma.sql`SELECT id FROM vehicle_types WHERE id IN
            (SELECT "vehicleTypeId" FROM vehicles WHERE id IN (${Prisma.join(vehicleIds)})) ORDER BY id FOR SHARE`);
          await tx.$queryRaw(Prisma.sql`SELECT id FROM packages WHERE "orderId" IN (${Prisma.join(orderIds)}) ORDER BY id FOR UPDATE`);
          // Keep the receipt evidence stable through the subsequent single batch check and publish.
          await tx.$queryRaw(Prisma.sql`SELECT i.id FROM warehouse_receipt_items i
            JOIN warehouse_receipts r ON r.id = i."receiptId" JOIN packages p ON p.id = i."packageId"
            WHERE p."orderId" IN (${Prisma.join(orderIds)}) AND r."receiptType" = 'FROM_SHIPPER'
            ORDER BY r.id, i.id FOR SHARE OF i, r`);
          const locations = [...new Set(proposal.result.routes.flatMap(r => [
            r.depot?.id.replace(/^depot:/, ''), ...r.stops.map(stop => stop.hub_location_id),
          ]).filter((id): id is string => !!id))];
          if (locations.length) {
            await tx.$queryRaw(Prisma.sql`SELECT id FROM locations WHERE id IN (${Prisma.join(locations)}) ORDER BY id FOR SHARE`);
            const valid = await tx.location.count({ where: { id: { in: locations }, active: true,
              type: 'CENTRAL_WAREHOUSE', managingBranch: { active: true } } });
            if (valid !== locations.length) throw new ForbiddenException('Kho không hợp lệ hoặc ngừng hoạt động');
          }
        } else {
          for (const route of proposal.result.routes) {
            const routeBranchId = companyWide ? route.managing_branch_id ?? branchId : branchId;
            await this.access.tripInputs(user, routeBranchId, {
              vehicleId: route.vehicle_id,
              driverId: route.driver_id || undefined,
              orderIds: [...new Set(route.stops.map(stop => stop.order_id))],
              orderedStopIds: route.stops
                .filter(stop => !stop.hub_location_id)
                .map(stop => stop.order_stop_id),
              hubLocationIds: route.stops
                .map(stop => stop.hub_location_id)
                .filter((id): id is string => Boolean(id)),
            }, tx, companyWide);
          }
        }

        const [orders, vehicles, drivers, warehouses] = await Promise.all([
          tx.order.findMany({
            where: {
              id: { in: orderIds },
              ...(proposal.transportMode === 'HUB_TO_HUB'
                ? automaticHubOrderScope(companyWide ? undefined : branchId)
                : companyWide ? {} : planningOrderScope(branchId)),
              ...(proposal.transportMode === 'HUB_TO_HUB' ? {} : withoutOutstandingPackageTasks()),
            },
            include: {
              stops: { include: { location: true } },
              items: {
                include: {
                  packages: {
                    include: {
                      custodyLocation: {
                        select: {
                          id: true,
                          code: true,
                          name: true,
                          address: true,
                          latitude: true,
                          longitude: true,
                        },
                      },
                    },
                  },
                },
              },
              packages: bulkPublish ? { where: { NOT: excludedSourcePackages } } : true,
            },
          }),
          tx.vehicle.findMany({
            where: { id: { in: vehicleIds },
              ...(proposal.transportMode === 'HUB_TO_HUB' || companyWide ? {} : { homeBranchId: branchId }) },
            include: { trips: hubReleaseHistory,
              vehicleTypeRecord: true, warehousePresenceLocation: { select: HUB_PLANNING_WAREHOUSE_SELECT } },
          }),
          tx.driver.findMany({
            where: { id: { in: driverIds }, ...(companyWide ? {} : { homeBranchId: branchId }) },
          }),
          tx.location?.findMany
            ? tx.location.findMany({
                where: { active: true, type: LocationType.CENTRAL_WAREHOUSE },
                select: {
                  id: true,
                  name: true,
                  address: true,
                  latitude: true,
                  longitude: true,
                  provinceCode: true,
                  provinceName: true,
                  warehouseRole: true,
                  dockingTimeSec: true,
                  maxVehiclePayloadKg: true,
                  maxVehicleLengthCm: true,
                  hasForklift: true,
                  type: true,
                  operatingWindows: true,
                  handlingSecPerTon: true,
                  handlingSecPerPackage: true,
                  transferReceivingProfile: true,
                },
              })
            : Promise.resolve([]),
        ]);

        if (bulkPublish) {
          if (orders.length !== orderIds.length) throw new ConflictException('Có đơn không còn đủ điều kiện.');
          await assertLoadedHubPlanningOrders(tx, orders, 'READY');
        } else {
          await assertHubPlanningOrders(tx, orderIds, 'READY');
        }
        if (bulkPublish && !orders.every(isHubOrder)) throw new ConflictException('Phương án có đơn ngoài luồng liên kho.');

        if (proposal.transportMode !== 'HUB_TO_HUB' && orders.length !== orderIds.length) {
          throw new ConflictException('Có đơn không còn đủ điều kiện hoặc đã được gắn nhiệm vụ ở chuyến khác. Hãy chạy tối ưu lại.');
        }
        this.assertProposalResourcesCurrent(
          proposal,
          orders,
          vehicles,
          drivers,
        );
        const plannedTrips = this.buildPlannedAutomaticTrips(
          proposal,
          orders,
          vehicles,
          drivers,
          warehouses,
        );

        const packageIdByCargoUnit = bulkPublish
          ? new Map(orders.flatMap(order => packagesToCargoUnits(order.items).map(cargo => [cargo.id, cargo.id] as const)))
          : await this.ensurePhysicalPackageMapping(tx, orders);
        const transferredPkgIds = new Set(
          (proposal.result.transfer_handoffs ?? []).flatMap((h) =>
            h.package_ids.map((cid) => packageIdByCargoUnit.get(cid) ?? cid),
          ),
        );
        const seenPackageLegs = new Map<string, Set<number>>();
        const packageIds: string[] = [];
        for (const trip of plannedTrips) {
          if (trip.hubDepot) {
            const vehicle = vehicles.find(row => row.id === trip.vehicleId);
            if (!vehicle || !canReuseHubVehicle(vehicle.warehousePresenceLocationId, vehicle.trips ?? [], trip.plannedStartTime)) {
              throw new ConflictException('Xe chưa đủ thời gian quay lại kho xuất phát. Hãy tối ưu lại.');
            }
            const startSec = Math.round((trip.plannedStartTime.getTime() - Date.parse(proposal.planningEpochIso)) / 1000);
            const evidence = driverArrivals.get(trip.vehicleId + ':' + startSec);
            if (!evidence) throw new ConflictException('Thiếu bằng chứng tài xế có thể đến kho xuất phát.');
            if (!bulkPublish) await assertDriverArrivalCurrent(tx, evidence);
            trip.planningSnapshot.driverArrival = evidence;
          }
          for (const cargoUnitId of trip.cargoUnitIds) {
            const packageId = packageIdByCargoUnit.get(cargoUnitId);
            if (!packageId) {
              throw new ConflictException(
                `Không ánh xạ được kiện [${cargoUnitId}] sang Package vật lý`,
              );
            }
            const leg = trip.legByCargoUnitId?.[cargoUnitId] ?? 1;
            const seenLegs = seenPackageLegs.get(packageId) ?? new Set<number>();
            if (seenLegs.has(leg) || (!transferredPkgIds.has(packageId) && seenLegs.size >= 1)) {
              throw new ConflictException(
                'Một Package vật lý bị phân công trùng chặng trong phương án',
              );
            }
            seenLegs.add(leg);
            seenPackageLegs.set(packageId, seenLegs);
            packageIds.push(packageId);
          }
        }
        const uniquePackageIds = [...new Set(packageIds)];

        await this.assertPackagesNotOnActiveTrip(tx, uniquePackageIds);
        await this.assertNoResourceOverlap(tx, plannedTrips);

        if (preparationMinutes !== undefined) {
          const earliest = currentDispatchEarliest(new Date(), preparationMinutes);
          if (plannedTrips.some(trip => trip.plannedStartTime < earliest)) {
            const departure = new Intl.DateTimeFormat('vi-VN', {
              timeZone: 'Asia/Ho_Chi_Minh',
              dateStyle: 'short',
              timeStyle: 'short',
            }).format(earliest);
            throw new ConflictException(
              `Lịch cần đủ thời gian chuẩn bị. Giờ xuất phát sớm nhất là ${departure} (giờ Việt Nam). Hãy chạy tối ưu lại.`,
            );
          }
        }

        const vehiclesById = new Map(vehicles.map(vehicle => [vehicle.id, vehicle]));
        const driversById = new Map(drivers.map(driver => [driver.id, driver]));
        const batch = bulkPublish ? new AutomaticTripWrites(orders, vehiclesById,
          new Map(warehouses.map(warehouse => [warehouse.id, warehouse] as const)),
          (await this.resolveBranchStackingPolicy(null, tx)).policy) : undefined;
        const tripNumbers = await this.allocateTripNumbers(
          tx,
          plannedTrips.length,
        );
        const createdTrips: Array<{
          id: string;
          tripNumber: string;
          version: number;
          vehicleId: string;
          driverId: string;
          orderIds: string[];
          plannedStartTime: Date;
          plannedEndTime: Date;
        }> = [];
        for (let index = 0; index < plannedTrips.length; index++) {
          const plan = plannedTrips[index];
          const vehicle = vehiclesById.get(plan.vehicleId);
          const managingBranchId = companyWide ? proposal.result.routes[index].managing_branch_id ?? vehicle?.homeBranchId : branchId;
          if (!managingBranchId) throw new ConflictException('Thiếu chi nhánh quản lý của chuyến');
          if (!vehicle || driversById.get(plan.driverId)?.homeBranchId !== managingBranchId) throw new ConflictException('Xe hoặc tài xế ngoài phạm vi lập chuyến.');
          if (batch) {
            assertPermission(user, 'trips.plan', managingBranchId);
            assertPermission(user, 'trips.read', managingBranchId);
            assertCompanyPermission(user, TRIP_SCHEDULE_PUBLISH);
            assertPermission(user, TRIP_SCHEDULE_PUBLISH, managingBranchId);
            if (!plan.hubDepot) throw new ConflictException('Thiếu kho xuất phát.');
          } else if (plan.hubDepot) await requireHubDriverAccount(tx, plan.driverId, managingBranchId);
          const approvalId = plan.hubDepot ? (await requireHubVehicleUse(tx, vehicle, managingBranchId)).approvalId : null;
          if (!plan.hubDepot && vehicle.homeBranchId !== managingBranchId) throw new ConflictException('Xe khác chi nhánh chỉ dùng cho chuyến liên kho.');
          const created = await this.persistAutomaticTrip(tx, plan, tripNumbers[index], managingBranchId, sourceJobId, sourceCandidateNumber, packageIdByCargoUnit, batch);
          if (batch && approvalId) batch.approvals.set(created.id, approvalId);
          else if (!batch) await bindHubVehicleUse(tx, approvalId, created.id);
          createdTrips.push(created);
        }
        if (batch) await batch.save(tx);
        const allocatedPackages = await tx.package.updateMany({
          where: {
            id: { in: uniquePackageIds },
            status: PackageStatus.READY,
          },
          data: {
            status: PackageStatus.ALLOCATED,
            version: { increment: 1 },
          },
        });
        if (allocatedPackages.count !== uniquePackageIds.length) {
          throw new ConflictException(
            'Trạng thái kiện đã thay đổi hoặc kiện đã được phân công; toàn bộ thao tác được rollback',
          );
        }

        const updatedOrders = await tx.order.updateMany({
          where: {
            id: { in: orderIds },
            status: OrderStatus.CONFIRMED,
          },
          data: { status: OrderStatus.ASSIGNED, version: { increment: 1 } },
        });
        if (updatedOrders.count !== orderIds.length) {
          throw new ConflictException(
            'Trạng thái đơn đã thay đổi trong lúc áp dụng; toàn bộ thao tác được rollback',
          );
        }
        if (batch) {
          await this.publishNewHubTrips(tx, createdTrips, batch, user);
          for (const trip of createdTrips) trip.version++;
        } else if (publishOnApply) {
          for (const trip of createdTrips) {
            const dto = { expectedVersion: trip.version };
            await this.approvePlanInTransaction(tx, trip.id, dto, user, 'ADMIN_OPTIMIZATION_APPLY');
            trip.version = (await this.publish(trip.id, dto, user, tx)).version;
          }
        }
        if (sourceJobId) {
          if (costSelectionReason && createdTrips.length) {
            await tx.auditLog.createMany({ data: createdTrips.map(trip => ({
              entityType: 'Trip', entityId: trip.id, action: 'TRIP_COST_OPTION_SELECTED',
              performedBy: user.id, actorUserId: user.id,
              changeSummary: { jobId: sourceJobId, candidateNumber: sourceCandidateNumber ?? 1, reason: costSelectionReason },
            })) });
          }
          const { parameters } = await tx.optimizationJob.findUniqueOrThrow({
            where: { id: sourceJobId },
            select: { parameters: true },
          });
          const existingParameters = parameters && typeof parameters === 'object' && !Array.isArray(parameters)
            ? parameters
            : {};
          const finalizedJob = await tx.optimizationJob.updateMany({
            where: {
              id: sourceJobId,
              branchId,
              status: 'APPLYING',
            },
            data: {
              status: 'APPLIED',
              completedAt: new Date(),
              parameters: { ...existingParameters, appliedCandidateNumber: sourceCandidateNumber ?? 1 },
            },
          });
          if (finalizedJob.count !== 1) {
            throw new ConflictException(
              'Optimization job đã thay đổi trong lúc áp dụng; toàn bộ Trip sẽ được rollback',
            );
          }
        }
        return { trips: createdTrips, pendingActiveTripCount, skippedActiveTripCount };
      },
      // A fleet-wide apply also approves and publishes every trip in this transaction.
      { maxWait: 5000, timeout: 180_000 },
    );

    return {
      appliedAt: new Date().toISOString(),
      trips: applied.trips,
      ...(publishOnApply ? { publishedTripCount: applied.trips.length } : {}),
      ...(applied.pendingActiveTripCount ? { pendingActiveTripCount: applied.pendingActiveTripCount } : {}),
      ...(applied.skippedActiveTripCount ? { skippedActiveTripCount: applied.skippedActiveTripCount } : {}),
    };
  }

  private async releaseReplacedTripPlans(
    tx: Prisma.TransactionClient,
    proposal: OptimizationProposal,
    scope: string | { in: string[] },
    scheduledOrderIds: string[],
    vehicleIds: string[],
    driverIds: string[],
    user: Principal,
    sourceJobId?: string,
    cohort?: Prisma.OrderWhereInput,
  ) {
    const refs = proposal.replacementTrips ?? [];
    const refsById = new Map(refs.map(trip => [trip.id, trip.version]));
    const tripIds = [...refsById.keys()];
    const hubScope = automaticHubOrderScope(scope);
    const orderScope = proposal.transportMode === 'HUB_TO_HUB'
      ? cohort ? { AND: [hubScope, cohort] } : hubScope
      : undefined;
    const initial = await findReplaceableTripPlans(tx, scope, new Date(), tripIds, orderScope);
    await this.acquireApplicationLocks(
      tx,
      [...new Set([...vehicleIds, ...initial.map(trip => trip.vehicleId)])],
      [...new Set([...driverIds, ...initial.flatMap(trip => trip.assignments.map(assignment => assignment.driverId))])],
      scheduledOrderIds,
    );
    await tx.$queryRaw(Prisma.sql`SELECT id FROM trips WHERE id IN (${Prisma.join(tripIds)}) ORDER BY id FOR UPDATE`);
    const trips = await findReplaceableTripPlans(tx, scope, new Date(), tripIds, orderScope);
    if (initial.length !== refs.length || trips.length !== refs.length ||
        trips.some(trip => refsById.get(trip.id) !== trip.version ||
          initial.find(row => row.id === trip.id)?.version !== trip.version)) {
      throw new ConflictException('Một chuyến đã đổi phiên bản, đến giờ chạy hoặc đã phát hành. Hãy tái tối ưu lại.');
    }
    const firstDeparture = new Date(Date.parse(proposal.planningEpochIso) +
      Math.min(...proposal.result.routes.map(route => route.start_time_sec)) * 1000);
    const newlyCommitted = await tx.trip.findFirst({
      where: {
        AND: [blockingHubTrip(proposal.transportMode === 'HUB_TO_HUB' ? firstDeparture : undefined)],
        OR: [
          { vehicleId: { in: vehicleIds } },
          { assignments: { some: { driverId: { in: driverIds }, ...occupyingAssignment } } },
        ],
      },
      select: { id: true },
    });
    if (newlyCommitted) {
      throw new ConflictException('Xe hoặc tài xế đã có chuyến phát hành. Hãy tái tối ưu lại.');
    }
    const scheduled = new Set(scheduledOrderIds);
    const allocations = trips.flatMap(trip => trip.allocations);
    const orderIds = [...new Set(allocations.map(allocation => allocation.orderItem.orderId))];
    if (orderIds.some(id => !scheduled.has(id))) {
      throw new ConflictException('Phương án phải bố trí lại đủ đơn của các chuyến được thay thế.');
    }
    const packageIds = allocations.flatMap(allocation => allocation.packageId ? [allocation.packageId] : []);
    if (packageIds.length !== allocations.length || new Set(packageIds).size !== packageIds.length) {
      throw new ConflictException('Kiện của chuyến cần tái tối ưu chưa được đối soát.');
    }
    for (const trip of trips) {
      if (!trip.managingBranchId) throw new ConflictException('Chuyến thiếu chi nhánh quản lý.');
      for (const assignment of trip.assignments) {
        await this.access.tripInputs(user, trip.managingBranchId, {
          vehicleId: trip.vehicleId, driverId: assignment.driverId,
          orderIds: [...new Set(trip.allocations.map(allocation => allocation.orderItem.orderId))],
        }, tx, proposal.companyWide);
      }
      const changed = await tx.trip.updateMany({
        where: { id: trip.id, version: trip.version, status: { in: [TripStatus.DRAFT, TripStatus.PLANNED] } },
        data: { status: TripStatus.CANCELLED, version: { increment: 1 } },
      });
      if (changed.count !== 1) throw new ConflictException('Chuyến đã thay đổi trong lúc tái tối ưu.');
      // The exclusion constraint checks assignment status independently of Trip.
      const cancelled = await tx.driverAssignment.updateMany({
        where: {
          tripId: trip.id, status: 'ASSIGNED', respondedAt: null,
          actualEndTime: null, completionEventId: null,
          OR: trip.assignments.map(({ id, driverId, version }) => ({ id, driverId, version })),
        },
        data: { status: 'CANCELLED', version: { increment: 1 } },
      });
      if (cancelled.count !== trip.assignments.length) {
        throw new ConflictException('Phân công đã thay đổi trong lúc tái tối ưu.');
      }
      await this.outbox.enqueue({
        aggregateType: 'Trip', aggregateId: trip.id, aggregateVersion: trip.version + 1,
        eventType: 'TRIP_PLAN_UPDATED', payload: { tripId: trip.id, optimizationJobId: sourceJobId ?? null },
      }, tx);
    }
    await tx.resourceReservation.updateMany({
      where: { tripId: { in: tripIds }, status: ReservationStatus.HELD },
      data: { status: ReservationStatus.RELEASED },
    });
    const released = await tx.allocation.updateMany({
      where: { id: { in: allocations.map(allocation => allocation.id) }, releasedAt: null },
      data: { status: 'RELEASED', releasedAt: new Date() },
    });
    const resetPackages = await tx.package.updateMany({
      where: { id: { in: packageIds }, status: PackageStatus.ALLOCATED },
      data: { status: PackageStatus.READY },
    });
    const resetOrders = await tx.order.updateMany({
      where: { id: { in: orderIds }, status: OrderStatus.ASSIGNED },
      data: { status: OrderStatus.CONFIRMED },
    });
    if (released.count !== allocations.length || resetPackages.count !== packageIds.length || resetOrders.count !== orderIds.length) {
      throw new ConflictException('Đơn hoặc kiện đã thay đổi trong lúc tái tối ưu.');
    }
  }

  private serviceSchedule(stops: DispatchStopWithItems[], durations: number[][], start: Date, end: Date) {
    const travel = (from: number, to: number) => {
      const seconds = durations[from]?.[to];
      if (!Number.isFinite(seconds) || seconds < 0) throw new BadRequestException('Thiếu thời gian di chuyển hợp lệ');
      return seconds * 1000;
    };
    let departure = start.getTime() + travel(0, 1);
    const schedule = stops.map(({ orderStop, order }, index) => {
      const arrival = departure + travel(index + 1, index + 2);
      const serviceStart = Math.max(arrival, order.orderedAt.getTime());
      departure = serviceStart + orderStop.serviceDurationMinutes * 60_000;
      return { plannedArrivalTime: new Date(arrival), plannedDepartureTime: new Date(departure) };
    });
    if (departure + travel(stops.length + 1, stops.length + 2) > end.getTime()) throw new BadRequestException('Khung giờ chuyến không đủ cho phục vụ và di chuyển tới điểm cuối');
    return schedule;
  }

  private async manualDrivingRestPolicy(at: Date) {
    const policies = await this.prisma.workPolicy?.findMany?.({
      where: { jurisdiction: 'VN' },
      orderBy: [{ effectiveFrom: 'desc' }, { revision: 'desc' }],
    }) ?? [];
    return resolveVietnamDrivingRestPolicy(policies, at);
  }

  private async manualServiceSchedule(
    stops: DispatchStopWithItems[],
    matrix: number[][],
    start: Date,
    end: Date,
    driverId: string,
    timezone = 'Asia/Ho_Chi_Minh',
    excludeTripId?: string,
  ) {
    const schedule = this.serviceSchedule(stops, matrix, start, end);
    const policy = await this.manualDrivingRestPolicy(start);
    if (!policy?.enabled) return schedule;
    const startMs = start.getTime();
    const weekStartMs = startOfWeekInTimeZone(start, timezone).getTime();
    const weekEndMs = startOfWeekInTimeZone(new Date(end.getTime() - 1), timezone).getTime() + calendarWeekMs;
    const dayParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(start);
    const readPart = (type: string) => Number(dayParts.find((part) => part.type === type)?.value ?? 0);
    const dayStartMs = startMs - (readPart('hour') * 3600 + readPart('minute') * 60 + readPart('second')) * 1000;
    const restMs = policy.min_inter_trip_rest_sec * 1000;
    const assignments = await this.prisma.driverAssignment?.findMany?.({
      where: {
        driverId,
        ...occupyingAssignment,
        startTime: { lt: new Date(Math.max(weekEndMs, end.getTime() + restMs)) },
        endTime: { gt: new Date(Math.min(weekStartMs, dayStartMs, startMs - restMs)) },
        ...(excludeTripId ? { tripId: { not: excludeTripId } } : {}),
        trip: { status: { in: [...ACTIVE_TRIP_STATUSES, TripStatus.COMPLETED] } },
      },
      select: {
        startTime: true,
        endTime: true,
        trip: { select: { stops: { select: { actualArrivalTime: true, actualDepartureTime: true } } } },
      },
    }) ?? [];
    if (restMs > 0 && assignments.some(assignment =>
      assignment.startTime.getTime() < end.getTime() + restMs &&
      assignment.endTime.getTime() > startMs - restMs
    )) {
      throw new BadRequestException('Tài xế chưa đủ thời gian nghỉ giữa hai chuyến');
    }
    const dailySeconds = assignments.reduce((seconds, assignment) =>
      seconds + estimateAssignmentDrivingSeconds(assignment, dayStartMs, startMs), 0);
    const drivingHistory = assignments.flatMap(assignment =>
      assignmentDrivingIntervals(assignment, weekStartMs, weekEndMs));
    const travel = Array.from({ length: stops.length + 2 }, (_, index) => matrix[index][index + 1]);
    const totalDriving = travel.reduce((sum, seconds) => sum + Math.round(seconds), 0);
    if (
      totalDriving <= policy.max_continuous_driving_sec &&
      dailySeconds + totalDriving <= policy.max_daily_driving_sec
    ) {
      const driving = travel.map((seconds, index) => {
        const departure = index <= 1 ? startMs + (index === 1 ? travel[0] * 1000 : 0)
          : schedule[index - 2].plannedDepartureTime.getTime();
        return { start: departure, end: departure + seconds * 1000 };
      });
      if (policy.max_weekly_driving_sec != null &&
          maximumCalendarDrivingSeconds([...drivingHistory, ...driving], weekStartMs) > policy.max_weekly_driving_sec) {
        throw new BadRequestException('Lịch chuyến vượt giới hạn giờ lái trong tuần từ thứ Hai đến hết Chủ nhật');
      }
      return schedule;
    }

    try {
      const { data } = await axios.post<{ stops: { arrival_sec: number; departure_sec: number }[] }>(
        `${this.optimizerUrl}/schedule-manual`,
        {
          travel_sec: travel,
          stops: stops.map(({ orderStop, order }) => ({
            earliest_sec: Math.max(0, Math.ceil((order.orderedAt.getTime() - startMs) / 1000)),
            service_sec: orderStop.serviceDurationMinutes * 60,
          })),
          latest_end_sec: (end.getTime() - startMs) / 1000,
          start_time_of_day_sec:
            (readPart('hour') % 24) * 3600 +
            readPart('minute') * 60 +
            readPart('second'),
          initial_daily_driving_sec: dailySeconds,
          driving_history_intervals_sec: drivingHistory.map(interval => [
            Math.floor((interval.start - startMs) / 1000), Math.ceil((interval.end - startMs) / 1000),
          ]),
          driving_rest_policy: { ...policy, week_start_sec: Math.ceil((weekStartMs - startMs) / 1000) },
        },
        { timeout: 10_000 },
      );
      if (data?.stops?.length !== stops.length || data.stops.some(stop =>
        !Number.isFinite(stop.arrival_sec) || !Number.isFinite(stop.departure_sec)
      )) {
        throw new Error('Optimizer trả lịch chuyến sai hợp đồng');
      }
      return data.stops.map(stop => ({
        plannedArrivalTime: new Date(startMs + stop.arrival_sec * 1000),
        plannedDepartureTime: new Date(startMs + stop.departure_sec * 1000),
      }));
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 422 &&
        typeof error.response.data?.detail === 'string') {
        throw new BadRequestException(error.response.data.detail);
      }
      throw new ServiceUnavailableException('Không kiểm tra được lịch nghỉ lái xe');
    }
  }

  private get optimizerUrl() {
    return process.env.OPTIMIZER_URL || 'http://localhost:8000';
  }

  private parsePlanningSnapshot(
    value: Prisma.JsonValue | null,
  ): TripPlanningSnapshot {
    if (!value || Array.isArray(value) || typeof value !== 'object') {
      throw new ConflictException(
        'Chuyến chưa có dữ liệu kế hoạch đã lưu. Cần lập lại phương án.',
      );
    }
    const candidate = value as Record<string, Prisma.JsonValue>;
    const orders = candidate.orders;
    const vehicle = candidate.vehicle;
    const driver = candidate.driver;
    if (
      !Array.isArray(orders) ||
      !vehicle ||
      Array.isArray(vehicle) ||
      typeof vehicle !== 'object' ||
      !driver ||
      Array.isArray(driver) ||
      typeof driver !== 'object'
    ) {
      throw new ConflictException('Planning snapshot sai cấu trúc');
    }
    const parsedOrders = orders.map((order) => {
      if (
        !order ||
        Array.isArray(order) ||
        typeof order !== 'object' ||
        typeof order.id !== 'string' ||
        typeof order.version !== 'number'
      ) {
        throw new ConflictException(
          'Planning snapshot chứa version đơn không hợp lệ',
        );
      }
      return { id: order.id, version: order.version };
    });
    if (
      parsedOrders.length === 0 ||
      typeof vehicle.id !== 'string' ||
      typeof vehicle.updatedAt !== 'string' ||
      typeof vehicle.vehicleTypeUpdatedAt !== 'string' ||
      typeof driver.id !== 'string' ||
      typeof driver.updatedAt !== 'string'
    ) {
      throw new ConflictException('Planning snapshot thiếu dữ liệu tài nguyên');
    }
    return {
      ...(candidate.companyWide === true ? { companyWide: true } : {}),
      orders: parsedOrders,
      vehicle: {
        id: vehicle.id,
        updatedAt: vehicle.updatedAt,
        vehicleTypeUpdatedAt: vehicle.vehicleTypeUpdatedAt,
      },
      driver: { id: driver.id, updatedAt: driver.updatedAt },
    };
  }

  private assertTripAccess(
    trip: { managingBranchId: string | null; vehicle: { homeBranchId: string } },
    user: Principal,
  ) {
    assertPermission(user, 'trips.read', trip.managingBranchId ?? trip.vehicle.homeBranchId);
  }

  private async validateSpatialPlan(
    vehicle: VehicleRecordWithType,
    stopsWithItems: DispatchStopWithItems[],
    schedule: ReturnType<TripsService['serviceSchedule']>,
    branchId: string,
    timezone: string,
  ) {
    const cargoByOrderId = new Map<string, ReturnType<typeof packagesToCargoUnits>>();
    for (const entry of stopsWithItems) {
      if (!cargoByOrderId.has(entry.order.id)) {
        const orderCargo = packagesToCargoUnits(
          entry.order.items,
          entry.order.customerId,
          { readyOnly: true },
        );
        cargoByOrderId.set(entry.order.id, orderCargo);
      }
    }
    const stops = stopsWithItems.map((entry, index) => {
      const cargo = cargoByOrderId.get(entry.order.id) ?? [];
      const isPickup = entry.orderStop.type === StopType.PICKUP;
      return {
        stop_id: entry.orderStop.id,
        sequence: index + 1,
        stop_type: entry.orderStop.type,
        address: entry.orderStop.address,
        latitude: entry.orderStop.latitude,
        longitude: entry.orderStop.longitude,
        items_to_load: isPickup ? cargo : [],
        items_to_unload: isPickup ? [] : cargo.map((item) => item.id),
      };
    });

    const capabilities = vehicleCapabilities(vehicle);
    const locationIds = [...new Set(stopsWithItems.flatMap(({ orderStop }) =>
      orderStop.locationId ? [orderStop.locationId] : [],
    ))];
    const locations = this.prisma.location?.findMany
      ? await this.prisma.location.findMany({ where: { OR: [
          { id: { in: locationIds } },
          { active: true, type: LocationType.CENTRAL_WAREHOUSE },
        ] } })
      : [];
    const locationById = new Map(locations.map(location => [location.id, location]));
    const warehouses = locations.filter(location => location.active && location.type === LocationType.CENTRAL_WAREHOUSE);
    const clock = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const locationsByStopId = Object.fromEntries(stopsWithItems.flatMap(({ orderStop }, index) => {
      const location = (orderStop.locationId && locationById.get(orderStop.locationId))
        || findMatchingWarehouseLocation(orderStop.latitude, orderStop.longitude, warehouses);
      if (!location) return [];
      const constraints = extractLocationConstraintFields(location);
      if (constraints.operating_windows?.length) {
        const arrival = schedule[index].plannedArrivalTime;
        const departure = schedule[index].plannedDepartureTime;
        const [hours, minutes, seconds] = clock.format(arrival).split(':').map(Number);
        const openSecond = hours * 3600 + minutes * 60 + seconds;
        const durationSeconds = Math.max(0, (departure.getTime() - arrival.getTime()) / 1000);
        const closeSecond = openSecond + durationSeconds;
        const fitsWindow = closeSecond <= 86_400
          ? constraints.operating_windows.some(window =>
              openSecond >= window.start_sec && openSecond < window.end_sec && closeSecond <= window.end_sec
            )
          : durationSeconds <= 86_400 &&
            constraints.operating_windows.some(window => openSecond >= window.start_sec && window.end_sec === 86_400) &&
            constraints.operating_windows.some(window => window.start_sec === 0 && (closeSecond - 86_400) <= window.end_sec);
        if (!fitsWindow) {
          throw new BadRequestException(`Điểm dừng ${index + 1} nằm ngoài giờ hoạt động của kho`);
        }
      }
      return [[orderStop.id, {
        id: location.id,
        name: location.name,
        latitude: location.latitude,
        longitude: location.longitude,
        ...constraints,
      }]];
    }));
    const hubGeometry = stopsWithItems.some(stop => isHubOrder(stop.order)) ? hubVehicleGeometry(vehicle.vehicleTypeRecord) : {};
    try {
      const response = await axios.post(
        `${this.optimizerUrl}/validate-spatial`,
        {
          vehicle: {
            id: vehicle.id,
            plate_number: vehicle.plateNumber,
            length_cm: capabilities.lengthCm,
            width_cm: capabilities.widthCm,
            height_cm: capabilities.heightCm,
            payload_limit_kg: capabilities.payloadCapacityKg,
            door_position: 'REAR',
            temperature_mode: capabilities.temperatureMode ?? 'DRY',
            allows_hazmat: vehicleTypeAllowsHazmat(capabilities),
            has_tail_lift: capabilities.hasTailLift ?? false,
            ...hubGeometry,
          },
          stops,
          locations_by_stop_id: locationsByStopId,
          demo_stacking: (await this.resolveBranchStackingPolicy(branchId)).policy,
        },
        { timeout: 10_000 },
      );
      if (
        !response.data ||
        typeof response.data.is_valid !== 'boolean' ||
        !Array.isArray(response.data.step_states)
      ) {
        throw new Error('Spatial validator trả response sai contract');
      }
      if (!response.data.is_valid) {
        throw new BadRequestException(
          response.data.error_message ||
            `Bố trí xếp/dỡ không hợp lệ (${response.data.violation_code || 'UNKNOWN'})`,
        );
      }
      return response.data;
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new ServiceUnavailableException(
        error.response?.data?.detail ||
          error.message ||
          'Không thể kiểm tra bố trí xếp/dỡ',
      );
    }
  }

  private get optimizationProposalSecret() {
    const secret =
      process.env.OPTIMIZATION_PROPOSAL_SECRET || process.env.JWT_SECRET;
    if (!secret) {
      throw new ServiceUnavailableException(
        'Thiếu OPTIMIZATION_PROPOSAL_SECRET hoặc JWT_SECRET để ký kết quả tối ưu',
      );
    }
    return secret;
  }

  private assertProposalResourcesCurrent(
    proposal: OptimizationProposal,
    orders: OrderWithStopsAndItems[],
    vehicles: VehicleRecordWithType[],
    drivers: DriverRecord[],
  ): void {
    const usedOrderIds = new Set(
      proposal.result.routes.flatMap((route) =>
        route.stops.map((stop) => stop.order_id),
      ),
    );
    const usedVehicleIds = new Set(
      proposal.result.routes.map((route) => route.vehicle_id),
    );
    const usedDriverIds = new Set(
      proposal.result.routes
        .map((route) => route.driver_id)
        .filter(Boolean) as string[],
    );
    if (
      orders.length !== usedOrderIds.size ||
      vehicles.length !== usedVehicleIds.size ||
      drivers.length !== usedDriverIds.size
    ) {
      throw new ConflictException(
        'Đơn hàng, xe hoặc tài xế của phương án không còn tồn tại trong chi nhánh',
      );
    }

    const orderVersions = new Map(
      proposal.resources.orders.map((item) => [item.id, item.version]),
    );
    for (const order of orders) {
      assertDispatchableOrder(order);
      if (order.status !== OrderStatus.CONFIRMED) {
        throw new ConflictException(
          `Đơn ${order.orderNumber} không còn ở trạng thái CONFIRMED`,
        );
      }
      if (orderVersions.get(order.id) !== order.version) {
        throw new ConflictException(
          `Đơn ${order.orderNumber} đã thay đổi sau khi tối ưu; hãy chạy lại`,
        );
      }
    }

    const vehicleVersions = new Map(
      proposal.resources.vehicles.map((item) => [item.id, item]),
    );
    for (const vehicle of vehicles) {
      if (vehicle.status !== VehicleStatus.AVAILABLE) {
        throw new ConflictException(
          `Xe ${vehicle.plateNumber} không còn AVAILABLE`,
        );
      }
      const expectedVehicle = vehicleVersions.get(vehicle.id);
      if (
        expectedVehicle?.updatedAt !== vehicle.updatedAt.toISOString() ||
        expectedVehicle.vehicleTypeUpdatedAt !==
          vehicle.vehicleTypeRecord.updatedAt.toISOString()
      ) {
        throw new ConflictException(
          `Xe ${vehicle.plateNumber} đã thay đổi sau khi tối ưu; hãy chạy lại`,
        );
      }
    }

    const driverVersions = new Map(
      proposal.resources.drivers.map((item) => [item.id, item.updatedAt]),
    );
    const now = new Date();
    for (const driver of drivers) {
      if (driver.status !== DriverStatus.AVAILABLE) {
        throw new ConflictException(
          `Tài xế ${driver.fullName} không còn AVAILABLE`,
        );
      }
      if (driver.licenseExpiry.getTime() <= now.getTime()) {
        throw new ConflictException(
          `Bằng lái của tài xế ${driver.fullName} đã hết hạn`,
        );
      }
      if (driverVersions.get(driver.id) !== driver.updatedAt.toISOString()) {
        throw new ConflictException(
          `Tài xế ${driver.fullName} đã thay đổi sau khi tối ưu; hãy chạy lại`,
        );
      }
    }
  }

  private buildPlannedAutomaticTrips(
    proposal: OptimizationProposal,
    orders: OrderWithStopsAndItems[],
    vehicles: VehicleRecordWithType[],
    drivers: DriverRecord[],
    warehouses: readonly (LocationConstraintSource & { latitude: number; longitude: number })[] = [],
  ): PlannedAutomaticTrip[] {
    const orderById = new Map(orders.map((order) => [order.id, order]));
    const vehicleById = new Map(
      vehicles.map((vehicle) => [vehicle.id, vehicle]),
    );
    const driverById = new Map(drivers.map((driver) => [driver.id, driver]));
    const planningEpoch = new Date(proposal.planningEpochIso);
    const globallyAssignedAllocations = new Set<string>();
    const globallyAssignedCargoLegs = new Map<string, Set<number>>();
    const transferHandoffs = proposal.result.transfer_handoffs ?? [];
    const inboundHandoffByAlloc = new Map(
      transferHandoffs.map((h) => [h.inbound_allocation_id, h]),
    );
    const outboundHandoffByAlloc = new Map(
      transferHandoffs.map((h) => [h.outbound_allocation_id, h]),
    );
    const transferredCargoSet = new Set(
      transferHandoffs.flatMap((h) => h.package_ids),
    );
    const expectedCargoByOrder = new Map(
      orders.map((order) => [
        order.id,
        new Set(
          packagesToCargoUnits(order.items, order.customerId, {
            readyOnly: true,
          }).map((item) => item.id),
        ),
      ]),
    );

    const plannedTrips = proposal.result.routes.map((route) => {
      const vehicle = vehicleById.get(route.vehicle_id);
      if (!vehicle) {
        throw new ConflictException(`Không tìm thấy xe [${route.vehicle_id}]`);
      }
      if (!route.driver_id) {
        throw new BadRequestException(
          `Tuyến xe ${vehicle.plateNumber} chưa có tài xế`,
        );
      }
      const driver = driverById.get(route.driver_id);
      if (!driver) {
        throw new ConflictException(
          `Không tìm thấy tài xế [${route.driver_id}]`,
        );
      }
      if (
        route.driver_license_class &&
        route.driver_license_class !== driver.licenseClass
      ) {
        throw new ConflictException(
          `Hạng bằng của tài xế ${driver.fullName} không còn khớp phương án`,
        );
      }
      if (
        !Number.isFinite(route.total_distance_km) ||
        route.total_distance_km < 0 ||
        !Number.isFinite(route.total_duration_minutes) ||
        route.total_duration_minutes <= 0
      ) {
        throw new BadRequestException(
          `Tuyến xe ${vehicle.plateNumber} có quãng đường hoặc thời gian không hợp lệ`,
        );
      }

      const routeAllocationCounts = new Map<
        string,
        {
          orderId: string;
          pickup: number;
          delivery: number;
          pickupSequence?: number;
          deliverySequence?: number;
          pickupCargo: Set<string>;
          deliveryCargo: Set<string>;
        }
      >();
      const seenStopIds = new Set<string>();
      const sortedStops = [...route.stops].sort(
        (left, right) => left.sequence - right.sequence,
      );
      const plannedStops: PlannedAutomaticTrip['stops'] = [];
      const routeCargoUnitIds = new Set<string>();
      const legByCargoUnitId: Record<string, number> = {};
      let previousStopLocationKey: string | null = null;

      for (let index = 0; index < sortedStops.length; index++) {
        const stop = sortedStops[index];
        if (!Number.isInteger(stop.sequence) || stop.sequence !== index + 1) {
          throw new BadRequestException(
            `Tuyến xe ${vehicle.plateNumber} có thứ tự điểm dừng không liên tục`,
          );
        }
        if (seenStopIds.has(stop.location_id)) {
          throw new BadRequestException(
            `Tuyến xe ${vehicle.plateNumber} lặp điểm dừng [${stop.location_id}]`,
          );
        }
        seenStopIds.add(stop.location_id);

        const allocationId = stop.allocation_id;
        if (!allocationId) {
          throw new BadRequestException(
            `Điểm dừng [${stop.location_id}] thiếu allocation_id`,
          );
        }
        const order = orderById.get(stop.order_id);
        if (!order) {
          throw new ConflictException(
            `Không tìm thấy đơn [${stop.order_id}] trong chi nhánh`,
          );
        }
        const inboundHandoff = inboundHandoffByAlloc.get(allocationId);
        const outboundHandoff = outboundHandoffByAlloc.get(allocationId);
        const isHubDropStop = Boolean(inboundHandoff && stop.stop_type === StopType.DELIVERY);
        const isHubLoadStop = Boolean(outboundHandoff && stop.stop_type === StopType.PICKUP);
        const isHubTransferStop = isHubDropStop || isHubLoadStop;

        const orderStop = isHubTransferStop
          ? null
          : order.stops.find((item) => item.id === stop.order_stop_id);
        if (!isHubTransferStop && (!orderStop || orderStop.type !== stop.stop_type)) {
          throw new BadRequestException(
            `Điểm dừng [${stop.location_id}] không thuộc đúng đơn hoặc sai loại thao tác`,
          );
        }
        if (
          !Number.isFinite(stop.arrival_time_sec) ||
          !Number.isFinite(stop.departure_time_sec) ||
          stop.arrival_time_sec < 0 ||
          stop.departure_time_sec < stop.arrival_time_sec
        ) {
          throw new BadRequestException(
            `Điểm dừng [${stop.location_id}] có thời gian không hợp lệ`,
          );
        }

        assertDispatchableOrder(order);
        const cargoUnitIds =
          stop.stop_type === StopType.PICKUP
            ? stop.items_loaded
            : stop.items_unloaded;
        if (new Set(cargoUnitIds).size !== cargoUnitIds.length || (stop.stop_type === StopType.PICKUP ? stop.items_unloaded : stop.items_loaded).length > 0) throw new BadRequestException('Package trùng hoặc sai thao tác tại stop');
        if (index > 0 && stop.arrival_time_sec < sortedStops[index - 1].departure_time_sec) throw new BadRequestException('Thời gian điểm dừng không đúng thứ tự');
        if (cargoUnitIds.length === 0) {
          throw new BadRequestException(
            `Điểm dừng [${stop.location_id}] không có kiện để xử lý`,
          );
        }
        const arrival = planningEpoch.getTime() + stop.arrival_time_sec * 1000;
        const actualServiceSec = stop.departure_time_sec - stop.arrival_time_sec;
        if (arrival < order.orderedAt.getTime() || (stop.service_time_sec !== undefined && stop.service_time_sec !== actualServiceSec)) {
          throw new BadRequestException('Optimizer vi phạm ngày đặt/thời lượng phục vụ đã xác nhận');
        }

        let resolvedHubId: string | null;
        let stopAddress: string;
        let stopLat: number;
        let stopLng: number;
        let stopContactName: string;
        let stopContactPhone: string;

        if (isHubTransferStop) {
          const handoff = (inboundHandoff ?? outboundHandoff)!;
          const targetHubId = stop.hub_location_id ?? handoff.warehouse_id;
          const hubWarehouse = warehouses.find((w) => w.id === targetHubId) ??
            findMatchingWarehouseLocation(stop.latitude, stop.longitude, warehouses);
          if (!hubWarehouse) {
            throw new BadRequestException(`Kho trung chuyển [${targetHubId}] không tồn tại hoặc không hoạt động`);
          }
          resolvedHubId = hubWarehouse.id;
          const whName = (hubWarehouse as { name?: string | null }).name ?? stop.location_name;
          const whAddr = (hubWarehouse as { address?: string | null }).address;
          stopAddress = whAddr ? `${whName} — ${whAddr}` : whName;
          stopLat = hubWarehouse.latitude;
          stopLng = hubWarehouse.longitude;
          stopContactName = whName || 'Kho trung chuyển';
          stopContactPhone = '';
          previousStopLocationKey = `wh:${hubWarehouse.id}`;
        } else {
          const validOrderStop = orderStop!;
          const isPickupStop = validOrderStop.type === StopType.PICKUP;
          const custodyHub = isPickupStop
            ? this.resolveOrderCustodyHubForCargo(order, cargoUnitIds)
            : null;
          const stopLocation = custodyHub
            ? (warehouses.find((w) => w.id === custodyHub.id) ??
              findMatchingWarehouseLocation(
                custodyHub.latitude,
                custodyHub.longitude,
                warehouses,
              ))
            : (validOrderStop.location ??
              (warehouses.length > 0
                ? findMatchingWarehouseLocation(
                    validOrderStop.latitude,
                    validOrderStop.longitude,
                    warehouses,
                  )
                : null));
          const orderItemsCargo = packagesToCargoUnits(order.items, order.customerId);
          const stopCargo = orderItemsCargo.filter((unit) =>
            cargoUnitIds.includes(unit.id),
          );
          const activeStopCargo = stopCargo.length > 0 ? stopCargo : orderItemsCargo;
          const stopOrderWeightKg = activeStopCargo.reduce(
            (sum, unit) => sum + unit.weight_kg,
            0,
          );
          const { expectedSec, locationKey } = expectedWarehouseStopServiceSec({
            baseServiceSec: validOrderStop.serviceDurationMinutes * 60,
            location: stopLocation,
            previousLocationKey: previousStopLocationKey,
            totalWeightKg: stopOrderWeightKg,
            packageCount: activeStopCargo.length,
          });
          previousStopLocationKey = locationKey;
          if (
            actualServiceSec !== validOrderStop.serviceDurationMinutes * 60 &&
            actualServiceSec !== expectedSec
          ) {
            throw new BadRequestException('Optimizer vi phạm ngày đặt/thời lượng phục vụ đã xác nhận');
          }
          resolvedHubId = custodyHub?.id ?? null;
          stopAddress = custodyHub
            ? `${custodyHub.name} — ${custodyHub.address}`
            : validOrderStop.address;
          stopLat = custodyHub ? custodyHub.latitude : validOrderStop.latitude;
          stopLng = custodyHub ? custodyHub.longitude : validOrderStop.longitude;
          stopContactName = validOrderStop.contactName;
          stopContactPhone = validOrderStop.contactPhone;
        }

        const expectedCargo = expectedCargoByOrder.get(order.id);
        if (
          !expectedCargo ||
          cargoUnitIds.some((cargoUnitId) => !expectedCargo.has(cargoUnitId))
        ) {
          throw new BadRequestException(
            `Điểm dừng [${stop.location_id}] chứa Package không thuộc đơn ${order.orderNumber}`,
          );
        }

        const counts = routeAllocationCounts.get(allocationId) ?? {
          orderId: order.id,
          pickup: 0,
          delivery: 0,
          pickupCargo: new Set<string>(),
          deliveryCargo: new Set<string>(),
        };
        if (counts.orderId !== order.id) {
          throw new BadRequestException(
            `Allocation [${allocationId}] tham chiếu nhiều đơn khác nhau`,
          );
        }
        if (stop.stop_type === StopType.PICKUP) {
          counts.pickup += 1;
          counts.pickupSequence = stop.sequence;
          cargoUnitIds.forEach((id) => counts.pickupCargo.add(id));
        } else {
          counts.delivery += 1;
          counts.deliverySequence = stop.sequence;
          cargoUnitIds.forEach((id) => counts.deliveryCargo.add(id));
        }
        routeAllocationCounts.set(allocationId, counts);
        plannedStops.push({
          optimizerStopId: stop.location_id,
          orderId: order.id,
          orderStopId: orderStop ? orderStop.id : null,
          cargoUnitIds,
          sequence: stop.sequence,
          stopType: stop.stop_type === 'PICKUP' ? StopType.PICKUP : StopType.DELIVERY,
          hubLocationId: resolvedHubId,
          address: stopAddress,
          latitude: stopLat,
          longitude: stopLng,
          contactName: stopContactName,
          contactPhone: stopContactPhone,
          plannedArrivalTime: new Date(
            planningEpoch.getTime() + stop.arrival_time_sec * 1000,
          ),
          plannedDepartureTime: new Date(
            planningEpoch.getTime() + stop.departure_time_sec * 1000,
          ),
        });
      }

      for (const [allocationId, counts] of routeAllocationCounts) {
        if (counts.pickup !== 1 || counts.delivery !== 1) {
          throw new BadRequestException(
            `Phần hàng [${allocationId}] phải có đúng một pickup và một delivery trong tuyến`,
          );
        }
        if (
          counts.pickupSequence === undefined ||
          counts.deliverySequence === undefined ||
          counts.pickupSequence >= counts.deliverySequence
        ) {
          throw new BadRequestException(
            `Phần hàng [${allocationId}] phải được lấy trước khi giao`,
          );
        }
        if (
          counts.pickupCargo.size !== counts.deliveryCargo.size ||
          [...counts.pickupCargo].some((id) => !counts.deliveryCargo.has(id))
        ) {
          throw new BadRequestException(
            `Phần hàng [${allocationId}] lấy và giao không cùng tập kiện`,
          );
        }
        if (globallyAssignedAllocations.has(allocationId)) {
          throw new BadRequestException(
            `Phần hàng [${allocationId}] xuất hiện trên nhiều tuyến`,
          );
        }
        globallyAssignedAllocations.add(allocationId);
        const legNumber = outboundHandoffByAlloc.has(allocationId) ? 2 : 1;
        const isTransferAlloc =
          inboundHandoffByAlloc.has(allocationId) || outboundHandoffByAlloc.has(allocationId);
        for (const cargoUnitId of counts.pickupCargo) {
          if (isTransferAlloc !== transferredCargoSet.has(cargoUnitId)) {
            throw new BadRequestException(
              `Kiện [${cargoUnitId}] không khớp cấu hình trung chuyển qua kho`,
            );
          }
          const assignedLegs = globallyAssignedCargoLegs.get(cargoUnitId) ?? new Set<number>();
          if (
            assignedLegs.has(legNumber) ||
            (!isTransferAlloc && assignedLegs.size >= 1) ||
            routeCargoUnitIds.has(cargoUnitId)
          ) {
            throw new BadRequestException(
              `Kiện [${cargoUnitId}] bị phân công vào nhiều tuyến`,
            );
          }
          assignedLegs.add(legNumber);
          globallyAssignedCargoLegs.set(cargoUnitId, assignedLegs);
          routeCargoUnitIds.add(cargoUnitId);
          legByCargoUnitId[cargoUnitId] = legNumber;
        }
      }

      const lastDepartureSeconds = Math.max(
        0,
        ...sortedStops.map((stop) => stop.departure_time_sec),
      );
      const plannedEndSeconds = Math.max(
        lastDepartureSeconds,
        route.end_time_sec,
      );

      const hubMode = [...routeAllocationCounts.values()].some(item => isHubOrder(orderById.get(item.orderId)));
      let hubDepot: PlannedAutomaticTrip['hubDepot'];
      if (hubMode) {
        if (proposal.transportMode !== 'HUB_TO_HUB') throw new ConflictException('Phương án chưa khai báo phạm vi liên kho.');
        if (!route.depot) throw new ConflictException('Phương án liên kho thiếu kho xuất phát.');
        const depotId = route.depot.id.replace(/^depot:/, '');
        const departure = { locationId: depotId, latitude: route.depot.latitude, longitude: route.depot.longitude };
        assertHubVehicleAtDepot(vehicle, departure);
        hubVehicleGeometry(vehicle.vehicleTypeRecord);
        const end = route.end_location ?? route.depot;
        if (end.id !== route.depot.id || end.latitude !== route.depot.latitude || end.longitude !== route.depot.longitude) throw new ConflictException('Phương án liên kho này chưa có bằng chứng điểm kết thúc phù hợp.');
        hubDepot = { ...route.depot, id: depotId };
      }
      return {
        ...(hubDepot ? { hubDepot } : {}),
        vehicleId: vehicle.id,
        driverId: driver.id,
        plannedStartTime: new Date(
          planningEpoch.getTime() + route.start_time_sec * 1000,
        ),
        plannedEndTime: new Date(
          planningEpoch.getTime() + plannedEndSeconds * 1000,
        ),
        totalDistanceKm: route.total_distance_km,
        totalDurationMinutes: route.total_duration_minutes,
        routeGeometry: route.route_geometry
          ? JSON.stringify(route.route_geometry)
          : null,
        spatialValidation: this.orderedRouteValidation(route),
        orderIds: Array.from(
          new Set(
            [...routeAllocationCounts.values()].map((item) => item.orderId),
          ),
        ),
        cargoUnitIds: Array.from(routeCargoUnitIds),
        ...(Object.keys(legByCargoUnitId).length ? { legByCargoUnitId } : {}),
        planningSnapshot: {
          ...(proposal.companyWide ? { companyWide: true } : {}),
          orders: Array.from(
            new Set(
              [...routeAllocationCounts.values()].map((item) => item.orderId),
            ),
          ).map((id) => {
            const resource = proposal.resources.orders.find(
              (item) => item.id === id,
            );
            if (!resource) {
              throw new ConflictException(
                `Thiếu version của đơn [${id}] trong proposal`,
              );
            }
            return { id, version: resource.version + 1 };
          }),
          vehicle: {
            id: vehicle.id,
            updatedAt: vehicle.updatedAt.toISOString(),
            vehicleTypeUpdatedAt:
              vehicle.vehicleTypeRecord.updatedAt.toISOString(),
          },
          driver: {
            id: driver.id,
            updatedAt: driver.updatedAt.toISOString(),
          },
          ...(route.stops.every(stop => stop.travel_time_sec !== undefined) &&
              (route.return_travel_time_sec !== undefined ||
                route.end_time_sec === route.stops.at(-1)?.departure_time_sec)
            ? buildTripScheduleTimeline(route, planningEpoch, 2, hubDepot ? 1 : 0) : {}),
        },
        stops: plannedStops,
      };
    });

    const assignedOrderIds = new Set(
      plannedTrips.flatMap((trip) => trip.orderIds),
    );
    if (proposal.resources.orders.some(order => !assignedOrderIds.has(order.id))) {
      throw new BadRequestException('Phương án chưa giao đủ toàn bộ đơn đã yêu cầu.');
    }
    for (const orderId of assignedOrderIds) {
      const expected = expectedCargoByOrder.get(orderId);
      if (
        !expected ||
        expected.size === 0 ||
        [...expected].some((cargoId) => {
          const legs = globallyAssignedCargoLegs.get(cargoId);
          if (!legs) return true;
          return transferredCargoSet.has(cargoId)
            ? !(legs.size === 2 && legs.has(1) && legs.has(2))
            : !(legs.size === 1 && legs.has(1));
        })
      ) {
        throw new BadRequestException(
          `Đơn [${orderId}] chưa được phân công đủ mọi kiện; không áp dụng phương án một phần`,
        );
      }
    }

    return plannedTrips;
  }

  private orderedRouteValidation(route: OptimizedRouteResult) {
    const validation = route.spatial_validation;
    const steps = validation.step_states;
    if (steps.every((step, i) => step.step_index === i + 1)) return validation;
    // Older plans mixed zero- and one-based indices across empty-truck cycles.
    // Recover the numbering only if every action matches the signed route in order.
    if (steps.length !== route.stops.length || steps.some((step, i) =>
      step.stop_id !== route.stops[i].location_id || step.stop_type !== route.stops[i].stop_type)) {
      throw new ConflictException('Thứ tự xếp dỡ không khớp các điểm dừng của chuyến.');
    }
    return { ...validation, step_states: steps.map((step, i) => ({ ...step, step_index: i + 1 })) };
  }

  private async acquireApplicationLocks(
    tx: Prisma.TransactionClient,
    vehicleIds: string[],
    driverIds: string[],
    orderIds: string[],
  ): Promise<void> {
    const keys = [
      ...vehicleIds.map((id) => ({ namespace: LOCK_NAMESPACE_VEHICLE, id })),
      ...driverIds.map((id) => ({ namespace: LOCK_NAMESPACE_DRIVER, id })),
      ...orderIds.map((id) => ({ namespace: LOCK_NAMESPACE_ORDER, id })),
    ].sort(
      (left, right) =>
        left.namespace - right.namespace || left.id.localeCompare(right.id),
    );

    if (!keys.length) return;
    // Keep the same lock order across manual, automatic and publish transactions.
    await tx.$executeRaw(Prisma.sql`
      SELECT pg_advisory_xact_lock((k.item->>'namespace')::int4, hashtext(k.item->>'id'))
      FROM jsonb_array_elements(${JSON.stringify(keys)}::jsonb) WITH ORDINALITY AS k(item, ord)
      ORDER BY k.ord`);
  }

  private async assertOrdersNotOnActiveTrip(
    tx: Prisma.TransactionClient,
    orderIds: string[],
  ): Promise<void> {
    const conflicting = await tx.stopTask.findFirst({
      where: {
        orderId: { in: orderIds },
        tripStop: { trip: { status: { in: ACTIVE_TRIP_STATUSES } } },
      },
      include: { tripStop: { include: { trip: true } }, order: true },
    });
    if (conflicting)
      throw new ConflictException(
        `Đơn ${conflicting.order?.orderNumber} đã nằm trên chuyến ${conflicting.tripStop.trip.tripNumber}`,
      );
  }

  private async assertPackagesNotOnActiveTrip(
    tx: Prisma.TransactionClient,
    packageIds: string[],
  ): Promise<void> {
    const conflicting = await tx.stopTask.findFirst({
      where: {
        packageId: { in: packageIds },
        tripStop: { trip: { status: { in: ACTIVE_TRIP_STATUSES } } },
      },
      include: {
        tripStop: { include: { trip: true } },
        package: true,
      },
    });
    if (conflicting)
      throw new ConflictException(
        `Kiện ${conflicting.package?.packageCode} đã nằm trên chuyến ${conflicting.tripStop.trip.tripNumber}`,
      );
  }

  private async assertNoResourceOverlap(tx: Prisma.TransactionClient, plans: PlannedAutomaticTrip[]) {
    if (!plans.length) return;
    const vehicleOverlap = await tx.trip.findFirst({
      where: { status: { in: ACTIVE_TRIP_STATUSES }, OR: plans.map(plan => ({
        vehicleId: plan.vehicleId, plannedStartTime: { lt: plan.plannedEndTime }, plannedEndTime: { gt: plan.plannedStartTime },
      })) },
      select: { tripNumber: true },
    });
    if (vehicleOverlap) throw new ConflictException(`Xe đã có lịch chạy chuyến ${vehicleOverlap.tripNumber} trong thời gian này`);
    const policies = await tx.workPolicy.findMany({
      where: { jurisdiction: 'VN' }, orderBy: [{ effectiveFrom: 'desc' }, { revision: 'desc' }],
    });
    const driverOverlap = await tx.driverAssignment.findFirst({
      where: {
        ...occupyingAssignment,
        trip: { status: { in: ACTIVE_TRIP_STATUSES } },
        AND: [{ OR: plans.map(plan => {
          const policy = resolveVietnamDrivingRestPolicy(policies, plan.plannedStartTime);
          const gap = policy?.enabled ? Math.max(0, policy.min_inter_trip_rest_sec) * 1000 : 0;
          return { driverId: plan.driverId, startTime: { lt: new Date(plan.plannedEndTime.getTime() + gap) },
            endTime: { gt: new Date(plan.plannedStartTime.getTime() - gap) } };
        }) }],
      },
      select: { trip: { select: { tripNumber: true } } },
    });
    if (driverOverlap) throw new ConflictException(
      `Tài xế trùng lịch hoặc chưa đủ thời gian nghỉ bắt buộc giữa các chuyến với ${driverOverlap.trip.tripNumber}`,
    );
  }

  // Only freshly inserted, distinct vehicle/driver pairs can use this path.
  // The caller holds resource, order and package locks, has checked all receipts
  // and assigned the exact packages. No pre-existing draft is eligible here.
  private async publishNewHubTrips(
    tx: Prisma.TransactionClient, created: { id: string; version: number }[], batch: AutomaticTripWrites, user: Principal,
  ) {
    const ids = created.map(trip => trip.id);
    const trips = await tx.trip.findMany({
      where: { id: { in: ids }, status: TripStatus.PLANNED, version: 1, approvedPlanVersion: null },
      select: {
        id: true, managingBranchId: true, vehicleId: true, plannedStartTime: true, plannedEndTime: true,
        planningSnapshot: true, routeGeometry: true,
        assignments: { where: { role: 'PRIMARY' }, select: { id: true, tripId: true, version: true, driverId: true } },
        stops: { orderBy: { sequence: 'asc' }, select: {
          stopType: true, plannedArrivalTime: true, plannedDepartureTime: true,
          tasks: { where: { cancelledAt: null }, select: { id: true, action: true } },
        } },
        LoadPlan: { select: { id: true, validationStatus: true, sourceTripVersion: true,
          steps: { select: { stopTaskId: true, tasks: { select: { id: true } } } } } },
      },
    });
    if (trips.length !== ids.length || !ids.length) throw new ConflictException('Kế hoạch đã thay đổi.');
    const drivers = await tx.driver.findMany({
      where: { OR: trips.map(trip => ({
        ...driverWithHubAccount(trip.managingBranchId ?? ''), id: trip.assignments[0]?.driverId ?? '',
      })) }, select: { id: true, homeBranchId: true, licenseExpiry: true },
    });
    const policy = (await this.resolveBranchStackingPolicy(null, tx)).policy;
    if (batch.plans.some(plan => plan.validatorVersion === 'spatial-demo-stacking-v1')
        && !matchesDemoStackingPolicy(policy, batch.stacking)) {
      throw new ConflictException('Cấu hình xếp chồng đã đổi. Hãy kiểm tra lại bố trí trước khi phát hành chuyến');
    }
    const shifts = await checkPublishedCalendars(tx, trips.map(trip => ({
      ...trip, driverId: trip.assignments[0]?.driverId ?? '',
    })));
    for (const trip of trips) {
      const driverId = trip.assignments[0]?.driverId;
      const driver = drivers.find(row => row.id === driverId);
      if (!trip.managingBranchId || trip.assignments.length !== 1 || !driver ||
          driver.homeBranchId !== trip.managingBranchId || driver.licenseExpiry <= trip.plannedEndTime) {
        throw new ConflictException('Tài xế hoặc quyền nhận chuyến không còn hợp lệ.');
      }
      this.checkApprovalSchedule(trip);
      const raw = trip.planningSnapshot;
      const evidence = parseDriverArrivalEvidence(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.driverArrival : null);
      const depot = batch.stops.find(stop => stop.tripId === trip.id && stop.stopType === StopType.DEPOT_START);
      if (!depot || evidence.depotLatitude !== depot.latitude || evidence.depotLongitude !== depot.longitude ||
          Date.parse(evidence.readyAt) + evidence.travelSeconds * 1000 > trip.plannedStartTime.getTime()) {
        throw new ConflictException('Bằng chứng tài xế đến kho không khớp lịch xuất phát.');
      }
      assertArrivalShift(shifts.find(row => row.id === evidence.shiftId), evidence, driverId);
      const plan = trip.LoadPlan[0] ?? null;
      this.checkLoadCoverage(plan, 1, trip.stops, true);
      batch.events.push({ aggregateType: 'Trip', aggregateId: trip.id, aggregateVersion: 1,
        eventType: 'TRIP_PLAN_APPROVED', payload: { tripId: trip.id, branchId: trip.managingBranchId } });
    }
    const approvedAt = new Date();
    const where = { id: { in: ids }, version: 1, status: TripStatus.PLANNED };
    const approved = await tx.trip.updateMany({ where: { ...where, approvedPlanVersion: null },
      data: { approvedPlanVersion: 1, approvedPlanById: user.id, approvedPlanAt: approvedAt } });
    const publishedAt = new Date();
    const published = await tx.trip.updateMany({ where: { ...where, approvedPlanVersion: 1 },
      data: { status: TripStatus.DISPATCHED, version: { increment: 1 } } });
    await this.activatePrimaryAssignments(tx, trips.flatMap(trip => trip.assignments), publishedAt, user);
    const activated = await tx.resourceReservation.updateMany({
      where: { tripId: { in: ids }, status: ReservationStatus.HELD }, data: { status: ReservationStatus.ACTIVE },
    });
    if (approved.count !== ids.length || published.count !== ids.length || activated.count !== ids.length * 2) {
      throw new ConflictException('Không thể phát hành đủ chuyến và giữ lịch tài nguyên.');
    }
    // As in findTripCostDraft, the source job is still APPLYING. New trips have no manual estimate.
    await tx.auditLog.createMany({ data: trips.map(trip => ({
      entityType: 'Trip', entityId: trip.id, action: 'TRIP_PLAN_APPROVED', performedBy: user.id, actorUserId: user.id,
      changeSummary: { version: 1, branchId: trip.managingBranchId, costEstimateVnd: null, source: 'ADMIN_OPTIMIZATION_APPLY' },
    })) });
    await this.outbox.enqueueMany(batch.events, tx);
    const publications: EnqueueOutboxEventParams[] = [];
    const stopsByTrip = new Map<string, typeof batch.stops>();
    for (const stop of batch.stops) {
      const stops = stopsByTrip.get(stop.tripId) ?? [];
      stops.push(stop);
      stopsByTrip.set(stop.tripId, stops);
    }
    for (const trip of trips) {
      publications.push({ aggregateType: 'Trip', aggregateId: trip.id, aggregateVersion: 2, eventType: 'TRIP_PUBLISHED',
        payload: { tripId: trip.id, branchId: trip.managingBranchId, publishedBy: user.id,
          publishedAt: publishedAt.toISOString(), loadPlanId: trip.LoadPlan[0].id,
          routeGeometrySha256: trip.routeGeometry ? createHash('sha256').update(trip.routeGeometry).digest('hex') : null },
      });
      // Newly inserted stops cannot have real arrival or handover evidence yet.
      publications.push(this.warehouseTripUpdate(trip.id, 2, stopsByTrip.get(trip.id) ?? []));
    }
    await this.outbox.enqueueMany(publications, tx, publishedAt);
  }

  private async allocateTripNumbers(
    tx: Prisma.TransactionClient,
    count: number,
  ): Promise<string[]> {
    return Array.from({ length: count }, () => 'TRIP-' + randomUUID().toUpperCase());
  }

  private async persistAutomaticTrip(
    tx: Prisma.TransactionClient,
    plannedTrip: PlannedAutomaticTrip,
    tripNumber: string,
    branchId: string,
    sourceJobId?: string,
    sourceCandidateNumber?: number,
    packageIdByCargoUnit?: Map<string, string>,
    batch?: AutomaticTripWrites,
  ) {
    if (!packageIdByCargoUnit) {
      throw new ConflictException(
        'Thiếu ánh xạ Package khi lưu chuyến tự động',
      );
    }
    const data = {
      tripNumber,
      vehicleId: plannedTrip.vehicleId,
      managingBranchId: branchId,
      status: TripStatus.PLANNED,
      plannedStartTime: plannedTrip.plannedStartTime,
      plannedEndTime: plannedTrip.plannedEndTime,
      totalDistanceKm: plannedTrip.totalDistanceKm,
      totalDurationMinutes: plannedTrip.totalDurationMinutes,
      routeGeometry: plannedTrip.routeGeometry,
      planningSnapshot: plannedTrip.planningSnapshot,
      notes: sourceJobId
        ? `Sinh từ optimization job ${sourceJobId}, phương án #${sourceCandidateNumber ?? 1}`
        : 'Sinh từ kết quả tối ưu tự động',
    };
    // Generate IDs before the bulk insert so all dependent rows can be staged together.
    const trip = batch ? { id: randomUUID(), version: 1 } : await tx.trip.create({
      select: { id: true, version: true }, data,
    });
    if (batch) batch.trips.push({ ...data, ...trip });

    const orders: OrderWithStopsAndItems[] = batch ? batch.orders.filter(o => plannedTrip.orderIds.includes(o.id)) : await tx.order.findMany({
      where: { id: { in: plannedTrip.orderIds } },
      include: {
        stops: true,
        items: { include: { packages: true } },
        packages: true,
      },
    });
    const allocationIdByPackageId = new Map<string, string>();
    const stopsToCreate: Prisma.TripStopCreateManyInput[] = [];
    if (plannedTrip.hubDepot) {
      if (!batch) await tx.$queryRaw`SELECT id FROM locations WHERE id=${plannedTrip.hubDepot.id} FOR SHARE`;
      const depot = batch ? batch.depots.get(plannedTrip.hubDepot.id) : await tx.location.findFirst({ where: { id: plannedTrip.hubDepot.id, active: true, type: 'CENTRAL_WAREHOUSE' } });
      if (!depot || depot.latitude !== plannedTrip.hubDepot.latitude || depot.longitude !== plannedTrip.hubDepot.longitude) throw new ConflictException('Kho xuất phát đã thay đổi.');
      for (const [sequence, stopType, time] of [[1, StopType.DEPOT_START, plannedTrip.plannedStartTime], [plannedTrip.stops.length + 2, StopType.DEPOT_END, plannedTrip.plannedEndTime]] as const) {
        stopsToCreate.push({ tripId: trip.id, sequence, stopType, locationId: depot.id, address: depot.address, latitude: depot.latitude, longitude: depot.longitude, plannedArrivalTime: time, plannedDepartureTime: time });
      }
    }
    const allocationsToCreate: Prisma.AllocationCreateManyInput[] = [];
    const cargoUnitIds = new Set(plannedTrip.cargoUnitIds);
    for (const order of orders) {
      assertDispatchableOrder(order);
      for (const item of order.items) {
        for (const pkg of item.packages.filter((pkg) => cargoUnitIds.has(pkg.id))) {
          const id = randomUUID();
          allocationsToCreate.push({
            id,
            tripId: trip.id,
            orderItemId: item.id,
            packageId: pkg.id,
            allocatedQuantity: 1,
            legNumber: plannedTrip.legByCargoUnitId?.[pkg.id] ?? 1,
            status: 'ACTIVE',
          });
          allocationIdByPackageId.set(pkg.id, id);
        }
      }
    }

    const orderById = new Map(orders.map((order) => [order.id, order]));
    const orderStopIdByOptimizerStopId = new Map<string, string>();
    const tripStopIdByOptimizerStopId = new Map<string, string>();
    const tasksToCreate: Prisma.StopTaskCreateManyInput[] = [];
    for (const stop of plannedTrip.stops) {
      const order = orderById.get(stop.orderId);
      if (!order) throw new Error(`Thiếu đơn [${stop.orderId}] khi lưu chuyến`);
      const tripStopId = randomUUID();
      stopsToCreate.push({
        id: tripStopId,
        tripId: trip.id,
        sequence: stop.sequence + (plannedTrip.hubDepot ? 1 : 0),
        locationId: order.stops.find(s => s.id === stop.orderStopId)?.locationId,
        stopType: stop.stopType,
        hubLocationId: stop.hubLocationId ?? null,
        address: stop.address,
        latitude: stop.latitude,
        longitude: stop.longitude,
        contactName: stop.contactName,
        contactPhone: stop.contactPhone,
        plannedArrivalTime: stop.plannedArrivalTime,
        plannedDepartureTime: stop.plannedDepartureTime,
      });
      for (const packageId of stop.cargoUnitIds) {
        const allocationId = allocationIdByPackageId.get(packageId);
        if (!allocationId) throw new ConflictException('Package không thuộc phần hàng của chuyến');
        tasksToCreate.push({ tripStopId, orderId: order.id, orderStopId: stop.orderStopId ?? null, packageId, allocationId, action: stop.stopType === StopType.PICKUP ? TaskAction.LOAD : TaskAction.UNLOAD, plannedQuantity: 1 });
      }
      if (stop.orderStopId) {
        orderStopIdByOptimizerStopId.set(stop.optimizerStopId, stop.orderStopId);
      }
      tripStopIdByOptimizerStopId.set(stop.optimizerStopId, tripStopId);
    }

    const tasks = tasksToCreate.map(task => ({ ...task, id: randomUUID(), orderStopId: task.orderStopId ?? null }));
    if (batch) {
      batch.stops.push(...stopsToCreate);
      batch.allocations.push(...allocationsToCreate);
      batch.tasks.push(...tasks);
    } else {
      await tx.tripStop.createMany({ data: stopsToCreate });
      await tx.allocation.createMany({ data: allocationsToCreate });
      await tx.stopTask.createMany({ data: tasksToCreate });
    }
    await this.persistValidatedLoadPlan(
      tx,
      trip.id,
      plannedTrip.vehicleId,
      orders,
      plannedTrip.spatialValidation,
      branchId,
      1,
      new Map([...packageIdByCargoUnit].filter(([id]) => plannedTrip.cargoUnitIds.includes(id))),
      orderStopIdByOptimizerStopId,
      plannedTrip.planningSnapshot.companyWide,
      1,
      tripStopIdByOptimizerStopId,
      batch ? { batch, tasks } : undefined,
    );

    const assignment = {
      tripId: trip.id, driverId: plannedTrip.driverId, role: 'PRIMARY',
      startTime: plannedTrip.plannedStartTime, endTime: plannedTrip.plannedEndTime,
    };
    const period = { tripId: trip.id, startsAt: plannedTrip.plannedStartTime,
      endsAt: plannedTrip.plannedEndTime, status: ReservationStatus.HELD };
    const reservations = [
      { ...period, vehicleId: plannedTrip.vehicleId },
      { ...period, driverId: plannedTrip.driverId },
    ];
    const event = {
      aggregateType: 'Trip', aggregateId: trip.id, aggregateVersion: trip.version,
      eventType: 'OPTIMIZATION_TRIP_APPLIED',
      payload: { tripId: trip.id, branchId, optimizationJobId: sourceJobId ?? null,
        optimizationCandidateNumber: sourceCandidateNumber ?? null },
    };
    if (batch) {
      batch.assignments.push(assignment);
      batch.reservations.push(...reservations);
      batch.events.push(event);
    } else {
      await tx.driverAssignment.create({ data: assignment });
      await tx.resourceReservation.createMany({ data: reservations });
      await this.outbox.enqueue(event, tx);
    }

    return {
      id: trip.id,
      tripNumber,
      version: trip.version,
      vehicleId: plannedTrip.vehicleId,
      driverId: plannedTrip.driverId,
      orderIds: plannedTrip.orderIds,
      plannedStartTime: plannedTrip.plannedStartTime,
      plannedEndTime: plannedTrip.plannedEndTime,
    };
  }

  private async persistValidatedLoadPlan(
    tx: Prisma.TransactionClient,
    tripId: string,
    vehicleId: string,
    orders: OrderWithStopsAndItems[],
    spatialValidation: OptimizedRouteResult['spatial_validation'],
    branchId: string,
    revision = 1,
    packageIdByCargoUnit?: Map<string, string>,
    orderStopIdByOptimizerStopId = new Map<string, string>(),
    companyWide = false,
    sourceTripVersion = 1,
    tripStopIdByOptimizerStopId = new Map<string, string>(),
    pending?: { batch: AutomaticTripWrites; tasks: { id: string; tripStopId: string; orderStopId: string | null }[] },
  ) {
    if (
      !spatialValidation.is_valid ||
      spatialValidation.step_states.length === 0
    ) {
      throw new ConflictException(
        'Không thể lưu chuyến khi chưa có Load Plan hợp lệ',
      );
    }
    const vehicle = pending ? pending.batch.vehicles.get(vehicleId) : await tx.vehicle.findUnique({
      where: { id: vehicleId },
      include: { vehicleTypeRecord: true },
    });
    if (!vehicle)
      throw new ConflictException('Xe của Load Plan không còn tồn tại');
    const resolvedPackageIdByCargoUnit =
      packageIdByCargoUnit ??
      (await this.ensurePhysicalPackageMapping(tx, orders));
    const physicalPackages = pending ? orders.flatMap(order => order.items.flatMap(item => item.packages)) : await tx.package.findMany({
      where: {
        id: { in: Array.from(new Set(resolvedPackageIdByCargoUnit.values())) },
      },
    });
    const physicalPackageById = new Map(
      physicalPackages.map((physicalPackage) => [
        physicalPackage.id,
        physicalPackage,
      ]),
    );
    const packageByCargoId = new Map([...resolvedPackageIdByCargoUnit].flatMap(([cargoId, packageId]) => {
      const pkg = physicalPackageById.get(packageId);
      return pkg ? [[cargoId, pkg] as const] : [];
    }));
    const customerByPackageId = new Map(orders.flatMap(order => order.items.flatMap(item => item.packages.map(pkg => [pkg.id, order.customerId] as const))));
    const hasStackedCargo = spatialValidation.step_states.some(state => state.placed_items.some(item => (item.z ?? 0) > 0));
    const stackingPolicy = pending ? pending.batch.stacking : (await this.resolveBranchStackingPolicy(companyWide ? null : branchId, tx)).policy;
    if (hasStackedCargo && !matchesDemoStackingPolicy(stackingPolicy, spatialValidation.demo_stacking)) {
      throw new ConflictException('Cấu hình nâng kiện đã đổi. Hãy chạy lại phương án xếp chồng');
    }
    const inputHash = createHash('sha256')
      .update(JSON.stringify(spatialValidation))
      .digest('hex');
    const planData = {
        id: randomUUID(),
        tripId,
        revision,
        sourceTripVersion,
        initialStateSnapshot: { placements: [] },
        geometrySnapshot: {
          vehicleId,
          lengthMm: this.cmToMm(vehicle.vehicleTypeRecord.lengthCm),
          widthMm: this.cmToMm(vehicle.vehicleTypeRecord.widthCm),
          heightMm: this.cmToMm(vehicle.vehicleTypeRecord.heightCm),
          doorPosition: 'REAR',
          ...(hasStackedCargo ? { demoStackingPolicy: stackingPolicy } : {}),
          spatialValidation,
        } as unknown as Prisma.InputJsonValue,
        validationStatus: LoadValidationStatus.VALID,
        validatorVersion: hasStackedCargo ? 'spatial-demo-stacking-v1' : 'spatial-validator-v1',
        inputHash,
    };
    const loadPlan = pending ? planData : await tx.loadPlan.create({ data: planData });

    const tasks = pending ? pending.tasks : await tx.stopTask.findMany({ where: { tripStop: { tripId }, cancelledAt: null }, select: { id: true, orderStopId: true, tripStopId: true } });
    const steps: Prisma.LoadPlanStepCreateManyInput[] = [];
    const placements: Prisma.LoadPlacementCreateManyInput[] = [];
    const links: Prisma.Sql[] = [];
    for (const state of spatialValidation.step_states) {
      assertDemoStackSupports(state.placed_items, packageByCargoId, customerByPackageId, this.cmToMm(vehicle.vehicleTypeRecord.heightCm), stackingPolicy);
      const targetTripStopId = tripStopIdByOptimizerStopId.get(state.stop_id);
      const matchingTasks = targetTripStopId
        ? tasks.filter(task => task.tripStopId === targetTripStopId)
        : tasks.filter(task => task.orderStopId === (orderStopIdByOptimizerStopId.get(state.stop_id) ?? state.stop_id));
      if (!matchingTasks.length) throw new ConflictException(`Spatial stop ${state.stop_id} has no tasks`);
      const resolvePackage = (id: string) => {
        const packageId = resolvedPackageIdByCargoUnit.get(id);
        if (!packageId) throw new ConflictException(`Không ánh xạ được đường thao tác của kiện [${id}]`);
        return packageId;
      };
      const mapCargoPath = (path: (typeof state.package_access_paths)[number]) => ({
        ...path,
        item_id: resolvePackage(path.item_id),
        blocker_item_ids: path.blocker_item_ids.map(resolvePackage),
      });
      const accessPaths = state.package_access_paths.map(mapCargoPath);
      const unloadPaths = state.unload_paths?.map(mapCargoPath);
      const stepId = randomUUID();
      steps.push({
        id: stepId,
        loadPlanId: loadPlan.id,
        stepNumber: state.step_index,
        operationType: state.stop_type,
        handlingPath:
          accessPaths as unknown as Prisma.InputJsonValue,
        validationResult: {
          ...state,
          ...(state.unload_sequence ? { unload_sequence: state.unload_sequence.map(resolvePackage) } : {}),
          ...(unloadPaths ? { unload_paths: unloadPaths } : {}),
        } as unknown as Prisma.InputJsonValue,
      });
      for (const task of matchingTasks) links.push(Prisma.sql`(${stepId}, ${task.id})`);
      for (const placed of state.placed_items) {
        const packageId = resolvedPackageIdByCargoUnit.get(
          placed.item_id,
        );
        if (!packageId) {
          throw new ConflictException(
            `Không ánh xạ được cargo unit ${placed.item_id} sang Package vật lý`,
          );
        }
        const physicalPackage = physicalPackageById.get(packageId);
        const placedLengthMm = this.cmToMm(placed.length_cm);
        const placedWidthMm = this.cmToMm(placed.width_cm);
        const placedHeightMm = this.cmToMm(placed.height_cm);
        const alignedMatch = Boolean(
          physicalPackage &&
            physicalPackage.lengthMm === placedLengthMm &&
            physicalPackage.widthMm === placedWidthMm,
        );
        const rotatedMatch = Boolean(
          physicalPackage &&
            physicalPackage.lengthMm === placedWidthMm &&
            physicalPackage.widthMm === placedLengthMm,
        );
        if (
          !physicalPackage ||
          (!alignedMatch && !rotatedMatch) ||
          physicalPackage.heightMm !== placedHeightMm ||
          physicalPackage.weightG !==
            BigInt(Math.round(placed.weight_kg * 1000))
        ) {
          throw new ConflictException(
            `Package của cargo unit ${placed.item_id} đã thay đổi sau khi tối ưu`,
          );
        }
        if (isFloorRotationLocked(physicalPackage.allowedOrientations) && !alignedMatch) {
          throw new ConflictException(
            `Kiện ${placed.item_id} bị khóa xoay 90 độ (LWH) nhưng kết quả bố trí đã xoay hướng`,
          );
        }
        const supportPackageId = placed.support_item_id ? resolvePackage(placed.support_item_id) : null;
        placements.push({
          loadPlanStepId: stepId,
          supportPackageId,
          packageId,
          xMm: this.cmToMm(placed.x),
          yMm: this.cmToMm(placed.y),
          zMm: this.cmToMm(placed.z ?? 0),
          orientation: alignedMatch ? 'ALIGNED_0' : 'ROTATED_90',
          effectiveLengthMm: placedLengthMm,
          effectiveWidthMm: placedWidthMm,
          effectiveHeightMm: placedHeightMm,
        });
      }
    }
    if (pending) {
      pending.batch.plans.push(planData);
      pending.batch.links.push(...links);
      pending.batch.steps.push(...steps);
      pending.batch.placements.push(...placements);
      return;
    }
    await tx.loadPlanStep.createMany({ data: steps });
    if (links.length) {
      await tx.$executeRaw(Prisma.sql`INSERT INTO "_LoadPlanStepTasks" ("A", "B") VALUES ${Prisma.join(links)}`);
    }
    // Supports must precede their upper tiers even when Prisma splits the INSERT.
    placements.sort((a, b) => (a.zMm ?? 0) - (b.zMm ?? 0));
    if (placements.length) await tx.loadPlacement.createMany({ data: placements });
  }

  private async assertHubEndpoints(start: { locationId?: string; latitude: number; longitude: number }, end: { locationId?: string; latitude: number; longitude: number }, depotId: string | null, tx?: Prisma.TransactionClient) {
    if (!start.locationId || !end.locationId || start.locationId !== depotId) throw new ConflictException('Chuyến liên kho cần kho xuất phát đúng vị trí xe và kho kết thúc rõ ràng.');
    const ids = [start.locationId, end.locationId];
    if (tx) await tx.$queryRaw(Prisma.sql`SELECT id FROM locations WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`);
    const endpoints = await (tx ?? this.prisma).location.findMany({ where: { id: { in: ids }, active: true, type: 'CENTRAL_WAREHOUSE', managingBranch: { active: true } } });
    if ([start, end].some(point => !endpoints.some(l => l.id === point.locationId && l.latitude === point.latitude && l.longitude === point.longitude))) throw new ConflictException('Điểm đầu/cuối không khớp tọa độ kho đang hoạt động.');
  }

  private async ensurePhysicalPackageMapping(
    tx: Prisma.TransactionClient,
    orders: OrderWithStopsAndItems[],
  ): Promise<Map<string, string>> {
    const current = await tx.order.findMany({
      where: { id: { in: orders.map((order) => order.id) } },
      include: { stops: true, items: { include: { packages: true } }, packages: true },
    });
    const requestedIds = new Set(
      orders.flatMap((order) => order.items.flatMap((item) => item.packages.map((pkg) => pkg.id))),
    );
    const mapping = new Map<string, string>();
    for (const order of current) {
      for (const cargo of packagesToCargoUnits(order.items)) {
        if (requestedIds.has(cargo.id)) mapping.set(cargo.id, cargo.id);
      }
    }
    return mapping;
  }

  private cmToMm(value: number): number {
    const millimeters = Math.round(value * 10);
    if (!Number.isSafeInteger(millimeters) || millimeters < 0) {
      throw new BadRequestException(
        `Giá trị hình học ${value} cm không thể đổi sang mm`,
      );
    }
    return millimeters;
  }

  private isOrderEligibleForAutomaticOptimization(
    order: OrderWithStopsAndItems,
  ): boolean {
    if (order.packageDataStatus !== 'COMPLETE' || order.items.length === 0) {
      return false;
    }
    const packages = order.items.flatMap((item) => item.packages);
    return (
      order.items.every(
        (item) =>
          item.packages.length > 0 &&
          item.packages.every(
            (pkg) =>
              pkg.status === PackageStatus.READY ||
              pkg.status === PackageStatus.DELIVERED,
          ),
      ) && packages.some((pkg) => pkg.status === PackageStatus.READY)
    );
  }

  private resolveOrderCustodyHubForCargo(
    order: OrderWithStopsAndItems,
    cargoUnitIds?: string[],
  ): CustodyLocationSummary | null {
    const idFilter = cargoUnitIds ? new Set(cargoUnitIds) : null;
    for (const item of order.items) {
      for (const pkg of item.packages) {
        if (idFilter && !idFilter.has(pkg.id)) continue;
        if (pkg.custodyLocation) {
          return pkg.custodyLocation;
        }
      }
    }
    return null;
  }

  async detachUnpickedOrders(
    tripId: string,
    dto: { orderIds: string[]; expectedVersion: number; reason?: string },
    user: Principal,
  ) {
    const now = new Date();
    const orderIds = [...new Set(dto.orderIds)];
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM trips WHERE id = ${tripId} FOR UPDATE`;
      const trip = await tx.trip.findUnique({
        where: { id: tripId },
        include: {
          vehicle: { select: { homeBranchId: true } },
          stops: {
            include: {
              tasks: {
                include: {
                  allocation: {
                    include: {
                      package: { select: { id: true, status: true } },
                      orderItem: { select: { orderId: true } },
                    },
                  },
                },
              },
            },
          },
        },
      });
      if (!trip) {
        throw new NotFoundException(`Không tìm thấy chuyến đi [${tripId}]`);
      }
      resolveBranchScope(user, trip.managingBranchId ?? trip.vehicle.homeBranchId);
      if (trip.version !== dto.expectedVersion) {
        throw new ConflictException(
          'Phiên bản chuyến đã thay đổi; hãy tải lại trước khi tách đơn.',
        );
      }
      if (
        trip.status !== TripStatus.IN_PROGRESS &&
        trip.status !== TripStatus.DISPATCHED
      ) {
        throw new ConflictException(
          'Chỉ tách đơn chưa lấy trên chuyến đang điều phối hoặc đang chạy.',
        );
      }

      if (orderIds.length > 0 && typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM orders WHERE id IN (${Prisma.join(orderIds)}) FOR UPDATE`;
      }

      const targetAllocs = await tx.allocation.findMany({
        where: {
          tripId,
          releasedAt: null,
          orderItem: { orderId: { in: orderIds } },
        },
        include: {
          package: { select: { id: true, status: true } },
          orderItem: { select: { orderId: true } },
        },
      });
      if (targetAllocs.length === 0) {
        throw new ConflictException(
          'Không tìm thấy phân bổ đang hoạt động cho các đơn được chọn.',
        );
      }
      const alreadyLoaded = targetAllocs.filter(
        (a) => a.package && a.package.status !== PackageStatus.ALLOCATED,
      );
      if (alreadyLoaded.length > 0) {
        throw new ConflictException({
          code: 'CANNOT_DETACH_LOADED_CARGO',
          message:
            'Không thể tách đơn đã bốc lên xe; hàng đã lấy phải chở về kho hoặc giao nốt.',
        });
      }

      const allocIds = targetAllocs.map((a) => a.id);
      const active = await findActiveTripStop(tx, tripId);
      const lockedStop = active ? trip.stops.find(stop => stop.id === active.id) : undefined;
      if (lockedStop?.tasks.some(task => task.allocationId && allocIds.includes(task.allocationId))) {
        throw new ConflictException('Không thể tách đơn khỏi điểm tài xế đang đi tới hoặc đang phục vụ');
      }
      const packageIds = targetAllocs
        .map((a) => a.packageId)
        .filter((pid): pid is string => Boolean(pid));

      await tx.allocation.updateMany({
        where: { id: { in: allocIds } },
        data: { status: 'RELEASED', releasedAt: now },
      });
      if (packageIds.length > 0) {
        await tx.package.updateMany({
          where: { id: { in: packageIds } },
          data: { status: PackageStatus.READY, version: { increment: 1 } },
        });
      }

      const skippedStopIds = new Set<string>();
      for (const stop of trip.stops) {
        const allTasksDetached =
          stop.tasks.length > 0 &&
          stop.tasks.every((t) => {
            const oid = t.orderId ?? t.allocation?.orderItem.orderId;
            return oid ? orderIds.includes(oid) : false;
          });
        if (allTasksDetached && stop.status === 'PENDING') {
          skippedStopIds.add(stop.id);
          await tx.tripStop.update({
            where: { id: stop.id },
            data: {
              status: 'SKIPPED',
              skipReason: 'DISPATCHER_DETACHED_TO_FREE_VEHICLE',
            },
          });
        }
      }

      for (const orderId of orderIds) {
        const orderRow = await tx.order.findUnique({
          where: { id: orderId },
          select: {
            status: true,
            items: {
              select: {
                packages: {
                  select: {
                    status: true,
                    allocations: {
                      where: { releasedAt: null },
                      select: { id: true },
                    },
                  },
                },
              },
            },
          },
        });
        if (!orderRow) continue;
        const pkgs = orderRow.items.flatMap((i) => i.packages);
        const stillAllocated = pkgs.some(
          (p) =>
            p.status === PackageStatus.LOADED ||
            p.status === PackageStatus.ALLOCATED ||
            p.allocations.length > 0,
        );
        if (!stillAllocated && pkgs.some((p) => p.status === PackageStatus.READY)) {
          await tx.order.update({
            where: { id: orderId },
            data: { status: OrderStatus.CONFIRMED, version: { increment: 1 } },
          });
          await tx.orderEvent.create({
            data: {
              orderId,
              eventType: 'ORDER_DETACHED_FOR_FREE_VEHICLE',
              fromStatus: orderRow.status,
              toStatus: OrderStatus.CONFIRMED,
              actorUserId: user.id,
              commandId: `detach:${tripId}:${orderId}:${now.getTime()}`,
              payload: {
                tripId,
                reason:
                  dto.reason?.trim() ||
                  'Điều phối viên tách đơn chưa lấy để bố trí xe rảnh',
              },
            },
          });
        }
      }

      const remainingActionStops = trip.stops.filter(
        (stop) =>
          (stop.stopType === StopType.PICKUP || stop.stopType === StopType.DELIVERY) &&
          stop.status !== 'SKIPPED' &&
          !skippedStopIds.has(stop.id),
      );
      const shouldCancelEmptyDispatched =
        trip.status === TripStatus.DISPATCHED && remainingActionStops.length === 0;
      if (shouldCancelEmptyDispatched) {
        await tx.resourceReservation?.updateMany?.({
          where: {
            tripId,
            status: { in: [ReservationStatus.HELD, ReservationStatus.ACTIVE] },
          },
          data: { status: ReservationStatus.RELEASED },
        });
        await tx.driverAssignment?.updateMany?.({
          where: {
            tripId,
            status: { in: [...ACTIVE_DRIVER_ASSIGNMENT_STATUSES] },
          },
          data: { status: 'CANCELLED', version: { increment: 1 } },
        });
      }

      const updatedTrip = await tx.trip.update({
        where: { id: tripId },
        data: {
          ...(shouldCancelEmptyDispatched ? { status: TripStatus.CANCELLED } : {}),
          version: { increment: 1 },
        },
        select: { id: true, version: true, status: true },
      });
      await this.outbox.enqueue(
        {
          aggregateType: 'Trip',
          aggregateId: trip.id,
          aggregateVersion: updatedTrip.version,
          eventType: 'TRIP_PLAN_UPDATED',
          payload: { tripId: trip.id, detachedOrderIds: orderIds },
        },
        tx,
      );
      return {
        tripId: trip.id,
        tripVersion: updatedTrip.version,
        detachedOrderIds: orderIds,
      };
    });
  }

  private buildOptimizerOrders(
    orders: OrderWithStopsAndItems[],
    planningEpoch: Date,
    horizonSeconds = INITIAL_PLANNING_DAYS * 86400,
    warehouses: readonly (LocationConstraintSource & { latitude: number; longitude: number })[] = [],
  ) {
    // A negative offset preserves the waiting time before this planning day.
    const orderedSeconds = (value: Date) => Math.floor((value.getTime() - planningEpoch.getTime()) / 1000);

    return orders.flatMap((order) => {
      assertDispatchableOrder(order);
      if (order.status !== 'CONFIRMED') throw new ConflictException('Chỉ tối ưu đơn đã xác nhận');
      const deliveryStart = Math.max(0, Math.ceil((order.orderedAt.getTime() - planningEpoch.getTime()) / 1000));
      const deliveryEnd = horizonSeconds;
      if (deliveryEnd < deliveryStart) {
        throw new ConflictException('Thời điểm đặt đơn nằm ngoài lịch đang lập');
      }

      const pickup = order.stops.find((stop) => stop.type === StopType.PICKUP);
      const delivery = order.stops.find(
        (stop) => stop.type === StopType.DELIVERY,
      );
      if (!pickup || !delivery) {
        throw new BadRequestException(
          `Đơn ${order.orderNumber} thiếu pickup hoặc delivery`,
        );
      }
      const pickupLocationSource =
        pickup.location ??
        (warehouses.length > 0
          ? findMatchingWarehouseLocation(pickup.latitude, pickup.longitude, warehouses)
          : null);
      const deliveryLocationSource =
        delivery.location ??
        (warehouses.length > 0
          ? findMatchingWarehouseLocation(delivery.latitude, delivery.longitude, warehouses)
          : null);
      let readyCargo: ReturnType<typeof packagesToCargoUnits>;
      try {
        readyCargo = packagesToCargoUnits(order.items, order.customerId, {
          readyOnly: true,
        });
      } catch (error: any) {
        throw new BadRequestException(error.message);
      }
      if (readyCargo.length === 0) {
        throw new BadRequestException(
          `Đơn ${order.orderNumber} không còn kiện READY để tối ưu`,
        );
      }

      const packageById = new Map(
        order.items.flatMap((item) => item.packages.map((p) => [p.id, p])),
      );
      const grouped = new Map<
        string,
        {
          hub: CustodyLocationSummary | null;
          items: typeof readyCargo;
          latestReturnedAtMs: number;
        }
      >();
      for (const unit of readyCargo) {
        const pkg = packageById.get(unit.id);
        const hub = pkg?.custodyLocation ?? null;
        const key = hub ? `hub:${hub.id}` : 'ORIGINAL_PICKUP';
        const bucket = grouped.get(key) ?? {
          hub,
          items: [],
          latestReturnedAtMs: 0,
        };
        bucket.items.push(unit);
        if (pkg?.returnedToHubAt) {
          bucket.latestReturnedAtMs = Math.max(
            bucket.latestReturnedAtMs,
            pkg.returnedToHubAt.getTime(),
          );
        }
        grouped.set(key, bucket);
      }

      const entries = [...grouped.entries()];
      return entries.map(([groupKey, bucket]) => {
        const optimizerOrderId =
          entries.length === 1 ? order.id : `${order.id}::${groupKey}`;
        const hub = bucket.hub;
        const hubWarehouseSource = hub
          ? (warehouses.find((w) => w.id === hub.id) ??
            findMatchingWarehouseLocation(hub.latitude, hub.longitude, warehouses))
          : null;
        const effectivePickupSource = hub ? hubWarehouseSource : pickupLocationSource;
        const pickupWarehouseId =
          effectivePickupSource?.id ?? (hub ? undefined : pickup.locationId ?? undefined);
        const pickupLocation = hub
          ? {
              id: `hub:${hub.id}:${order.id}`,
              source_location_id: pickup.id,
              ...(pickupWarehouseId ? { warehouse_location_id: pickupWarehouseId } : {}),
              name: `${hub.name} — ${hub.address}`,
              latitude: hub.latitude,
              longitude: hub.longitude,
              ...extractLocationConstraintFields(effectivePickupSource),
            }
          : {
              id: pickup.id,
              source_location_id: pickup.id,
              ...(pickupWarehouseId ? { warehouse_location_id: pickupWarehouseId } : {}),
              name: pickup.address,
              latitude: pickup.latitude,
              longitude: pickup.longitude,
              ...extractLocationConstraintFields(pickupLocationSource),
            };
        const readyBaseMs = hub
          ? Math.max(order.orderedAt.getTime(), bucket.latestReturnedAtMs)
          : order.orderedAt.getTime();

        const deliveryWarehouseId =
          deliveryLocationSource?.id ?? delivery.locationId ?? undefined;
        return {
          id: optimizerOrderId,
          ...(entries.length > 1 || hub
            ? {
                source_order_id: order.id,
                source_order_number: order.orderNumber,
              }
            : {}),
          order_number:
            entries.length === 1
              ? order.orderNumber
              : `${order.orderNumber} (${hub?.code ?? 'GỐC'})`,
          pickup_location: pickupLocation,
          delivery_location: {
            id: delivery.id,
            source_location_id: delivery.id,
            ...(deliveryWarehouseId ? { warehouse_location_id: deliveryWarehouseId } : {}),
            name: delivery.address,
            latitude: delivery.latitude,
            longitude: delivery.longitude,
            ...extractLocationConstraintFields(deliveryLocationSource),
          },
          items: bucket.items,
          pickup_window_start_sec: Math.max(
            0,
            Math.ceil((readyBaseMs - planningEpoch.getTime()) / 1000),
          ),
          pickup_window_end_sec: horizonSeconds,
          delivery_window_start_sec: deliveryStart,
          delivery_window_end_sec: deliveryEnd,
          pickup_service_time_sec: pickup.serviceDurationMinutes * 60,
          delivery_service_time_sec: delivery.serviceDurationMinutes * 60,
          time_window_basis: 'SERVICE_START' as const,
          package_contract_version: '1' as const,
          ordered_at_sec: orderedSeconds(order.orderedAt),
          order_value_vnd: Math.round(Number(order.totalAmount)),
          service_time_sec:
            Math.max(
              pickup.serviceDurationMinutes,
              delivery.serviceDurationMinutes,
            ) * 60,
        };
      });
    });
  }

  async requestDatabaseScheduleDemo(job?: { owner_id: string; request_id: string; optimize_all?: boolean }) {
    const rows = await this.prisma.scheduleDemoOrder.findMany({ orderBy: { position: 'asc' }, select: { payload: true } });
    const orders = rows.map(row => row.payload);
    let packageCount = 0;
    for (const order of orders) {
      if (!order || typeof order !== 'object' || Array.isArray(order) || !Array.isArray(order.items)) {
        throw new ServiceUnavailableException('Bộ đơn demo trên database có dữ liệu không hợp lệ.');
      }
      packageCount += order.items.length;
    }
    if (orders.length === 0 || packageCount === 0) {
      throw new ServiceUnavailableException('Bộ demo trong database chưa có đơn hoặc kiện hàng hợp lệ.');
    }
    if (job) return this.requestDriverScheduleDemo('/jobs', { ...job, database_orders: orders });
    const optimization = (await this.settingsService?.resolveEffectiveSettings(null))?.optimization ?? COMPANY_SETTING_DEFAULTS.optimization;
    return {
      dataset_name:
        orders.length === 500
          ? 'Bộ 500 đơn trên Supabase'
          : `Bộ ${orders.length} đơn · 10 kho trên Database`,
      order_count: orders.length,
      package_count: packageCount,
      stop_mode: optimization.stopMode,
      search_budget_sec:
        optimization.stopMode === 'FIXED_CEILING'
          ? deriveSearchBudgetSeconds(optimization.maxTimeSeconds)
          : 0,
      max_time_sec:
        optimization.stopMode === 'FIXED_CEILING'
          ? optimization.maxTimeSeconds
          : DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS,
    };
  }

  private async liveDayTwoOrders(scope: LiveOrderScope, known: Set<string>, horizon: number) {
    const branches = await this.prisma.branch.findMany({
      where: { active: true, ...(scope.companyWide ? {} : { id: scope.branchId }) },
      select: { id: true, timezone: true },
    });
    if (!branches.length || branches.some(b => b.timezone !== branches[0].timezone)) {
      throw new ConflictException('Phạm vi chi nhánh đã thay đổi. Hãy tối ưu lại ngày 1.');
    }
    const direct = (await hubDispatchRouteFilters(this.prisma, new Date())).direct;
    const rows = await this.prisma.order.findMany({
      where: {
        AND: [automaticHubOrderScope({ in: branches.map(b => b.id) }), newDispatchOrderWhere, direct],
        createdAt: { gt: scope.createdAfter },
      },
      include: ROLLING_ORDER_INCLUDE,
      orderBy: [{ orderedAt: 'asc' }, { id: 'asc' }],
    });
    const fresh = rows.filter(o => !known.has(o.id) && this.isOrderEligibleForAutomaticOptimization(o));
    if (!fresh.length) return [];
    const warehouses = await this.prisma.location.findMany({
      where: { active: true, type: LocationType.CENTRAL_WAREHOUSE },
      select: ROLLING_WAREHOUSE_SELECT,
    });
    return this.buildOptimizerOrders(fresh, scope.planningEpoch, horizon, warehouses);
  }

  private async buildRollingScheduleSeedRequest(storedSeed: unknown) {
    type Point = { latitude: number; longitude: number };
    type SeedRequest = {
      vehicles: (OptimizerFleetVehicle & { depot: Point; end_depot?: Point | null })[];
      demo_stacking?: unknown;
      orders: { id: string; source_order_id?: string; pickup_location: Point; delivery_location: Point }[];
    };
    const seed = storedSeed as {
      service_windows: [number, number][];
      request: SeedRequest;
      liveScope?: LiveOrderScope;
    };
    const request = seed.request;
    // Rolling dispatch serves hub-to-hub trips whose endpoint uses the departure depot.
    if (request.vehicles.some(vehicle => vehicle.end_depot != null)) {
      throw new ConflictException('Không thể mở mô phỏng với kho kết thúc riêng trong đợt này.');
    }
    const known = new Set(request.orders.map(order => order.source_order_id ?? order.id));
    const horizon = seed.service_windows.length * 86400;
    const fresh = seed.liveScope ? await this.liveDayTwoOrders(seed.liveScope, known, horizon) : [];
    const incoming = request.demo_stacking || !fresh.length
      ? fresh : splitOversizedOrdersAcrossFleet(fresh, request.vehicles);
    const orders = [...request.orders, ...incoming];
    const coordinates: [number, number][] = [];
    const byCoordinate = new Map<string, number>();
    const indexes = [
      ...request.vehicles.map(vehicle => vehicle.depot),
      ...orders.flatMap(order => [order.pickup_location, order.delivery_location]),
    ].map(point => {
      const key = rollingCoordinateKey(point);
      const known = byCoordinate.get(key);
      if (known !== undefined) return known;
      const index = coordinates.length;
      coordinates.push([point.longitude, point.latitude]);
      byCoordinate.set(key, index);
      return index;
    });
    const matrix = await this.mapboxService.getRoadMatrix(coordinates);
    return {
      ...(seed.liveScope ? { live_order_ids: incoming.map(o => o.id) } : {}),
      service_windows: seed.service_windows,
      request: {
        ...request,
        orders,
        distance_matrix_meters: matrix.distancesMeters,
        duration_matrix_seconds: matrix.durationsSeconds,
        matrix_node_indexes: indexes,
      },
    };
  }

  async openRollingScheduleDemo(
    ownerId: string, jobId: string, candidateNumber: number, storedSeed: unknown,
    result: FleetOptimizationResult,
  ) {
    const seed = await this.buildRollingScheduleSeedRequest(storedSeed);
    return this.requestDriverScheduleDemo('/rolling-seeds', {
      owner_id: ownerId, job_id: jobId, candidate_number: candidateNumber,
      ...seed, routes: result.routes,
      handoffs: result.transfer_handoffs ?? [],
    });
  }

  async requestDriverScheduleDemo(path = '', body?: Record<string, unknown>, params?: Record<string, string>) {
    const url = `${this.optimizerUrl}/demo/driver-schedule${path}`;
    // The schedule demo has no branch selector and plans across branches on day one.
    const optimization = path === '' || path === '/jobs' || path === '/replan' || path === '/replan/jobs'
      ? (await this.settingsService?.resolveEffectiveSettings(null))?.optimization ?? COMPANY_SETTING_DEFAULTS.optimization
      : undefined;
    const demoStopMode = optimization ? (optimization.stopMode ?? 'CONVERGENCE') : undefined;
    const demoPatience =
      optimization && demoStopMode === 'CONVERGENCE'
        ? optimization.earlyStopPatience > 0
          ? optimization.earlyStopPatience
          : DEFAULT_CONVERGENCE_PATIENCE
        : 0;
    const demoSafetyLimit =
      demoStopMode === 'FIXED_CEILING'
        ? (optimization?.maxTimeSeconds ?? COMPANY_SETTING_DEFAULTS.optimization.maxTimeSeconds)
        : DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS;
    const solverSettings = optimization && {
      stop_mode: demoStopMode,
      search_time_seconds: demoStopMode === 'FIXED_CEILING' ? deriveSearchBudgetSeconds(optimization.maxTimeSeconds) : null,
      max_time_seconds: demoSafetyLimit,
      safety_limit_seconds: demoSafetyLimit,
      hybrid_seed_count: optimization.hybridSeedCount,
      early_stop_patience: demoPatience,
      ...(demoStopMode === 'CONVERGENCE' ? { convergence_patience: demoPatience } : {}),
      ...(demoStopMode === 'CONVERGENCE' && optimization.convergencePatienceSeconds != null
        ? { convergence_patience_seconds: optimization.convergencePatienceSeconds }
        : {}),
      planning_mode: optimization.planningMode,
    };
    let timeout = 90_000;
    if (
      path === '/replan/jobs' ||
      ((path.startsWith('/replan/jobs/') || path.startsWith('/jobs/')) &&
        (path.endsWith('/cancel') || path.endsWith('/stop')))
    ) {
      timeout = 25_000;
    }
    if (path === '/replan' && solverSettings) timeout = (solverSettings.max_time_seconds + 90) * 1000;
    try {
      if (body) {
        const { data } = await axios.post(url, solverSettings ? { ...body, solver_settings: solverSettings } : body, { timeout });
        return data;
      }
      const { data } = await axios.get(url, { params, timeout: 25_000 });
      return optimization
        ? {
            ...data,
            stop_mode: demoStopMode,
            search_budget_sec: demoStopMode === 'FIXED_CEILING' ? deriveSearchBudgetSeconds(optimization.maxTimeSeconds) : 0,
            max_time_sec: demoSafetyLimit,
          }
        : data;
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        if (status === 400) {
          const detail: unknown = error.response?.data?.detail;
          throw new BadRequestException(typeof detail === 'string' ? detail : 'Tham số demo không hợp lệ.');
        }
        if (status === 404) {
          throw new NotFoundException(path.startsWith('/replan/jobs/')
            ? 'Lượt tối ưu lại không còn. Hãy bấm tối ưu ngày này để thử lại.'
            : 'Lượt tối ưu demo không còn. Bạn có thể bắt đầu lại.');
        }
        if (status === 409) {
          const detail: unknown = error.response?.data?.detail;
          throw new ConflictException(typeof detail === 'string' ? detail : 'Chưa tìm được lịch giao đủ cho bộ đơn mẫu này.');
        }
        if (status === 429) throw new ServiceUnavailableException('Bộ tối ưu demo đang bận. Hãy thử lại.');
        if (status === 504 || error.code === 'ECONNABORTED') {
          throw new GatewayTimeoutException('Hết thời gian tính lịch demo. Hãy thử lại.');
        }
      }
      throw new ServiceUnavailableException('Chưa kết nối được bộ tối ưu lịch demo.');
    }
  }

  async getDemoCases() {
    try {
      const [baseRes, interRes] = await Promise.all([
        axios.get(`${this.optimizerUrl}/demo/cases`, { timeout: 10000 }),
        axios
          .get(`${this.optimizerUrl}/demo/interprovincial/cases`, { timeout: 10000 })
          .catch(() => null),
      ]);
      const baseCases = Array.isArray(baseRes.data) ? baseRes.data : [];
      const interCases = Array.isArray(interRes?.data) ? interRes.data : [];
      if (!interCases.length) return baseRes.data;
      const seenIds = new Set(baseCases.map((item: any) => item?.id));
      return [
        ...baseCases,
        ...interCases.filter((item: any) => item?.id && !seenIds.has(item.id)),
      ];
    } catch (err: any) {
      throw new ServiceUnavailableException(
        `Không thể kết nối tới Optimizer Service để lấy danh sách demo: ${err.message}`,
      );
    }
  }

  async getDemoCasePayload(caseId: string) {
    try {
      const res = await axios.get(`${this.optimizerUrl}/demo/cases/${caseId}`, { timeout: 10000 });
      return res.data;
    } catch (err: any) {
      throw new ServiceUnavailableException(
        `Không thể nạp dữ liệu kịch bản demo ${caseId}: ${err.message}`,
      );
    }
  }

  private pruneDemoRunJobs() {
    const now = Date.now();
    for (const [id, entry] of this.demoRunJobs.entries()) {
      if (now - entry.createdAtMs > DEMO_JOB_RETENTION_MS) {
        this.demoRunJobs.delete(id);
      }
    }
    if (this.demoRunJobs.size > 32) {
      const oldest = [...this.demoRunJobs.entries()].sort(
        (a, b) => a[1].createdAtMs - b[1].createdAtMs,
      );
      for (const [id] of oldest.slice(0, this.demoRunJobs.size - 32)) {
        this.demoRunJobs.delete(id);
      }
    }
  }

  private async buildDemoOptimizerContext(dto: RunDemoOptimizationDto) {
    if (!dto.caseId && !dto.customRequest) {
      throw new BadRequestException('Cần cung cấp caseId hoặc customRequest để chạy demo');
    }
    const effectiveSettings = this.settingsService
      ? await this.settingsService.resolveEffectiveSettings(dto.branchId ?? null)
      : null;
    const demoStackingEnabled =
      dto.demoStackingEnabled ?? effectiveSettings?.stacking.enabled;
    const demoStackingOwnerMode =
      dto.demoStackingOwnerMode ?? effectiveSettings?.stacking.ownerMode;
    const settingsMaxTime = effectiveSettings?.optimization.maxTimeSeconds ?? COMPANY_SETTING_DEFAULTS.optimization.maxTimeSeconds;
    const settingsStopMode = effectiveSettings?.optimization.stopMode ?? 'CONVERGENCE';
    const settingsPatience =
      effectiveSettings?.optimization.earlyStopPatience && effectiveSettings.optimization.earlyStopPatience > 0
        ? effectiveSettings.optimization.earlyStopPatience
        : DEFAULT_CONVERGENCE_PATIENCE;
    const hasExplicitCallerBudget = dto.timeBudgetSeconds !== undefined && dto.timeBudgetSeconds > 0;
    const resolvedDemoStopMode: 'CONVERGENCE' | 'FIXED_CEILING' =
      hasExplicitCallerBudget || settingsStopMode === 'FIXED_CEILING'
        ? 'FIXED_CEILING'
        : 'CONVERGENCE';
    const maxTimeSeconds =
      resolvedDemoStopMode === 'FIXED_CEILING'
        ? settingsMaxTime
        : DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS;
    const derivedBudget = effectiveSettings
      ? deriveSearchBudgetSeconds(maxTimeSeconds)
      : 60;
    const resolvedBudget =
      dto.timeBudgetSeconds !== undefined
        ? dto.timeBudgetSeconds
        : resolvedDemoStopMode === 'FIXED_CEILING'
          ? derivedBudget
          : 0;
    const hasExplicitDemoBudget = resolvedDemoStopMode === 'FIXED_CEILING' && resolvedBudget > 0;
    const timeBudgetSeconds = hasExplicitDemoBudget
      ? (dto.timeBudgetSeconds !== undefined
          ? resolvedBudget
          : Math.min(resolvedBudget, maxTimeSeconds))
      : maxTimeSeconds;
    const timeoutMs = Math.max(
      60000,
      ((!hasExplicitDemoBudget ? maxTimeSeconds : timeBudgetSeconds) + 90) * 1000,
    );
    const demoLatePenaltyVnd = effectiveSettings?.costPenalty.lateDeliveryPenaltyValue ?? 0;
    const policyOverrides = effectiveSettings
      ? {
          fuel_price_per_liter_vnd: effectiveSettings.costPenalty.fuelPricePerLiter,
          monthly_working_minutes: effectiveSettings.costPenalty.monthlyWorkingMinutes,
          cargo_detour_fixed_vnd_per_km: DEFAULT_CARGO_DETOUR_FIXED_VND_PER_KM,
          cargo_detour_value_rate_per_km: DEFAULT_CARGO_DETOUR_VALUE_RATE_PER_KM,
          unassigned_order_penalty_vnd: DEFAULT_UNASSIGNED_ORDER_PENALTY_VND,
          delivery_grace_days: effectiveSettings.costPenalty.deliveryGraceDays,
          late_delivery_penalty_mode: resolveLatePenaltyModeFromVnd(demoLatePenaltyVnd),
          late_delivery_penalty_value: demoLatePenaltyVnd,
        }
      : undefined;

    const optimizerBody = {
      case_id: dto.caseId,
      demo_stacking_enabled: demoStackingEnabled,
      demo_stacking_owner_mode: demoStackingOwnerMode,
      ...(effectiveSettings?.stacking.maxTiers != null
        ? { demo_stacking_max_tiers: effectiveSettings.stacking.maxTiers }
        : {}),
      ...(effectiveSettings?.stacking.liftClearanceMm != null
        ? { demo_stacking_lift_clearance_cm: effectiveSettings.stacking.liftClearanceMm / 10 }
        : {}),
      ...(effectiveSettings?.stacking.maxTopLoadPercent != null
        ? { demo_stacking_max_top_load_percent: effectiveSettings.stacking.maxTopLoadPercent }
        : {}),
      stop_mode: resolvedDemoStopMode,
      ...(hasExplicitDemoBudget ? { time_budget_seconds: timeBudgetSeconds } : {}),
      ...(effectiveSettings || resolvedDemoStopMode === 'CONVERGENCE'
        ? {
            max_time_seconds: maxTimeSeconds,
            safety_limit_seconds: maxTimeSeconds,
          }
        : {}),
      ...(resolvedDemoStopMode === 'CONVERGENCE'
        ? {
            convergence_patience: settingsPatience,
            ...(effectiveSettings?.optimization.convergencePatienceSeconds != null
              ? { convergence_patience_seconds: effectiveSettings.optimization.convergencePatienceSeconds }
              : {}),
          }
        : {}),
      hybrid_seed_count: effectiveSettings?.optimization.hybridSeedCount ?? 0,
      ...(policyOverrides ? { policy_overrides: policyOverrides } : {}),
      custom_request: dto.customRequest,
    };

    return {
      optimizerBody,
      hasExplicitDemoBudget,
      timeBudgetSeconds,
      maxTimeSeconds,
      timeoutMs,
    };
  }

  private async finalizeDemoOptimizationBatch(
    dto: RunDemoOptimizationDto,
    batch: any,
    options: { hasExplicitDemoBudget: boolean; timeBudgetSeconds: number },
  ) {
    assertFleetOptimizationBatchResult(batch);

    // Thẩm định và sinh hình tuyến đường bộ thực tế cho từng tuyến xe
    const requireRoadGeometry = dto.caseId === 'transfer_workshop_60';
    const routeGeometryCache = new Map<string, any>();
    const enrichRouteSet = async (routes: any[]) => {
      await Promise.all(
        routes.map(async (route: any) => {
          const waypoints: [number, number][] = [];
          if (route.depot) {
            waypoints.push([route.depot.longitude, route.depot.latitude]);
          }
          (route.stops || []).forEach((stop: any) => {
            waypoints.push([stop.longitude, stop.latitude]);
          });
          const endPoint = route.end_location ?? route.depot;
          if (endPoint) {
            const last = waypoints[waypoints.length - 1];
            if (!last || last[0] !== endPoint.longitude || last[1] !== endPoint.latitude) {
              waypoints.push([endPoint.longitude, endPoint.latitude]);
            }
          }

          if (waypoints.length >= 2) {
            const cacheKey = JSON.stringify(waypoints);
            try {
              if (requireRoadGeometry || this.mapboxService.routingSource?.provider === 'VALHALLA' || process.env.MAPBOX_ACCESS_TOKEN) {
                let geometry = routeGeometryCache.get(cacheKey);
                if (!geometry) {
                  const routeDetails = await this.mapboxService.getRoute(waypoints);
                  geometry = routeDetails?.geometry;
                  if (geometry) {
                    routeGeometryCache.set(cacheKey, geometry);
                  }
                }
                if (geometry) {
                  route.route_geometry = geometry;
                } else if (requireRoadGeometry) {
                  throw new BadGatewayException('Dịch vụ tính đường chưa trả hình tuyến.');
                }
              }
            } catch (mapErr: any) {
              if (requireRoadGeometry) {
                throw new BadGatewayException('Không tải được tuyến đường bộ cho kịch bản trung chuyển.');
              }
              this.logger.warn(
                `Không lấy được hình tuyến cho demo (${dto.caseId || 'custom'}): ${mapErr?.message || mapErr}`,
              );
            }
            if (!route.route_geometry) {
              if (requireRoadGeometry) {
                throw new BadGatewayException('Dịch vụ tính đường chưa trả hình tuyến cho kịch bản trung chuyển.');
              }
              route.route_geometry = {
                type: 'LineString',
                coordinates: waypoints,
              };
            }
          }
        }),
      );
    };

    for (const candidate of batch.candidates || []) {
      if (!candidate.result?.routes) continue;
      await enrichRouteSet(candidate.result.routes);
    }

    const candidates = (batch.candidates || []).map((c: any, index: number) => {
      const costBreakdown = extractCandidateCostBreakdown(c.result);
      return {
        candidateNumber: index + 1,
        rank: c.rank ?? index + 1,
        searchStrategy: c.search_strategy || `Phương án ${index + 1}`,
        improvementSequence: index + 1,
        solverObjective:
          c.result?.planning_objective?.selection_score_vnd ??
          c.solver_objective ??
          0,
        planningSpanDays: c.result?.planning_objective?.planning_span_days ?? 1,
        driverCalendarSalaryVnd:
          c.result?.planning_objective?.driver_calendar_salary_vnd ?? 0,
        driverIdleSalaryAllocationVnd:
          c.result?.planning_objective?.driver_idle_salary_allocation_vnd ?? 0,
        operationalLatePenaltyVnd:
          c.result?.planning_objective?.operational_late_penalty_vnd ?? 0,
        departureDayWorkSec: c.result?.planning_objective?.departure_day_work_sec,
        departureDayDriverCount: c.result?.planning_objective?.departure_day_driver_count,
        departureDayDeliveries: c.result?.planning_objective?.departure_day_deliveries,
        estimatedLateOrderCount: c.result?.planning_objective?.estimated_late_order_count ?? undefined,
        estimatedLatePenaltyVnd: c.result?.planning_objective?.estimated_late_penalty_vnd ?? undefined,
        physicalVehicleCount:
          c.result?.planning_objective?.physical_vehicle_count ??
          c.result?.routes?.length ??
          0,
        activeRouteCount:
          c.result?.planning_objective?.active_route_count ??
          c.result?.routes?.length ??
          0,
        isBestFound: c.is_best_found ?? (index === 0),
        feasibilityStatus: c.result?.status ?? 'SUCCESS',
        totalCostVnd: c.result?.total_cost_vnd ?? 0,
        totalDistanceKm: c.result?.total_distance_km ?? 0,
        totalDurationMinutes: c.result?.total_duration_minutes ?? 0,
        routeCount: c.result?.routes?.length ?? 0,
        unassignedOrderCount: c.result?.unassigned_orders?.length ?? 0,
        ...(costBreakdown ? { costBreakdown } : {}),
      };
    });

    const candidateResults: Record<number, any> = {};
    (batch.candidates || []).forEach((c: any, idx: number) => {
      candidateResults[idx + 1] = c.result;
    });

    const demoJobId = `demo-${dto.caseId || 'custom'}-${Date.now()}`;
    const bestCandidate = batch.candidates?.[0]?.result ?? null;
    const comparison = batch.transfer_comparison;

    return {
      id: demoJobId,
      branchId: 'demo-branch',
      status: bestCandidate?.status === 'SUCCESS' ? 'SUCCEEDED' : (bestCandidate?.status || 'TIMEOUT'),
      schemaVersion: '1.0',
      planningEpochIso: new Date().toISOString(),
      scheduleMode: 'CURRENT_TIME',
      searchBudgetSeconds: options.hasExplicitDemoBudget ? options.timeBudgetSeconds : null,
      progress: null,
      result: bestCandidate,
      candidates,
      candidateResults,
      error: bestCandidate ? null : { code: 'NO_COMPLETE_PLAN', message: 'Chưa tìm được lịch giao đủ toàn bộ đơn và kiện.' },
      attemptCount: 1,
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      isDemo: true,
      ...(comparison ? {
        transferComparison: {
          directCostVnd: comparison.direct_cost_vnd,
          selectedCostVnd: comparison.selected_cost_vnd,
          handoffCount: comparison.handoff_count,
          transferredPackageCount: comparison.transferred_package_count,
          ...(comparison.schedule ? { schedule: comparison.schedule } : {}),
        },
      } : {}),
    };
  }

  async runDemoOptimization(dto: RunDemoOptimizationDto) {
    const ctx = await this.buildDemoOptimizerContext(dto);
    try {
      const res = await axios.post(
        `${this.optimizerUrl}/demo/run`,
        ctx.optimizerBody,
        { timeout: ctx.timeoutMs },
      );
      return await this.finalizeDemoOptimizationBatch(dto, res.data, ctx);
    } catch (err: any) {
      if (err instanceof HttpException) throw err;
      throw new ServiceUnavailableException(
        `Không thể thực thi tối ưu demo: ${err.response?.data?.detail || err.message}`,
      );
    }
  }

  async startDemoOptimizationJob(dto: RunDemoOptimizationDto, actor: Principal) {
    const ctx = await this.buildDemoOptimizerContext(dto);
    try {
      const res = await axios.post(
        `${this.optimizerUrl}/demo/run/jobs`,
        ctx.optimizerBody,
        { timeout: 30000 },
      );
      const data = res.data;
      this.pruneDemoRunJobs();
      this.demoRunJobs.set(data.id, {
        ownerId: actor.id,
        dto,
        hasExplicitDemoBudget: ctx.hasExplicitDemoBudget,
        timeBudgetSeconds: ctx.timeBudgetSeconds,
        maxTimeSeconds: ctx.maxTimeSeconds,
        createdAtMs: Date.now(),
        lastProgress: data.progress ?? null,
      });
      return {
        id: data.id,
        status: data.status,
        progress: data.progress ?? null,
      };
    } catch (err: any) {
      if (err instanceof HttpException) throw err;
      throw new ServiceUnavailableException(
        `Không thể khởi chạy tối ưu demo: ${err.response?.data?.detail || err.message}`,
      );
    }
  }

  async getDemoOptimizationJob(jobId: string, actor: Principal) {
    this.pruneDemoRunJobs();
    const entry = this.demoRunJobs.get(jobId);
    if (!entry || entry.ownerId !== actor.id) {
      throw new NotFoundException('Không tìm thấy lượt tối ưu demo');
    }

    if (entry.finalizedResult) {
      return {
        id: jobId,
        status: 'SUCCEEDED',
        progress: {
          ...(entry.lastProgress ?? {}),
          step_index: 3,
          progress_percent: 100,
          stage_title: 'Hoàn tất tối ưu kịch bản demo',
          stage_detail: 'Đã dựng xong tuyến đường bộ và sẵn sàng hiển thị kết quả.',
        },
        result: entry.finalizedResult,
      };
    }

    if (entry.finalizeError) {
      return {
        id: jobId,
        status: 'FAILED',
        progress: entry.lastProgress,
        error: entry.finalizeError,
      };
    }

    if (entry.finalizingPromise) {
      return {
        id: jobId,
        status: 'RUNNING',
        progress: {
          ...(entry.lastProgress ?? {}),
          elapsed_sec: Math.max(
            entry.lastProgress?.elapsed_sec ?? 0,
            Math.floor((Date.now() - entry.createdAtMs) / 1000),
          ),
          step_index: 3,
          progress_percent: 95,
          stage_title: 'Bước 4/4 · Dựng hình tuyến đường bộ & tổng hợp phương án',
          stage_detail: 'Đang lấy hình tuyến đường bộ thực tế và hoàn thiện bảng phương án…',
        },
      };
    }

    try {
      const res = await axios.get(`${this.optimizerUrl}/demo/run/jobs/${jobId}`, {
        timeout: 20000,
      });
      const data = res.data;
      entry.lastProgress = data.progress ?? entry.lastProgress;

      if (data.status === 'RUNNING' || data.status === 'STOP_REQUESTED' || data.status === 'CANCEL_REQUESTED') {
        return {
          id: jobId,
          status: data.status,
          progress: data.progress ?? null,
        };
      }

      if (data.status === 'CANCELLED' || data.status === 'FAILED') {
        return {
          id: jobId,
          status: data.status,
          progress: data.progress ?? null,
          error: data.error ?? null,
        };
      }

      if (data.status === 'SUCCEEDED' && data.result) {
        entry.finalizingPromise = this.finalizeDemoOptimizationBatch(
          entry.dto,
          data.result,
          {
            hasExplicitDemoBudget: entry.hasExplicitDemoBudget,
            timeBudgetSeconds: entry.timeBudgetSeconds,
          },
        )
          .then((finalized) => {
            entry.finalizedResult = finalized;
          })
          .catch((finalizeErr: any) => {
            entry.finalizeError =
              finalizeErr instanceof HttpException
                ? finalizeErr.message
                : finalizeErr?.message || 'Không thể hoàn thiện hình tuyến kết quả demo';
          })
          .finally(() => {
            entry.finalizingPromise = undefined;
          });

        // Allow very fast geometry enrichment to complete inline; otherwise stream Step 4 live.
        await Promise.race([
          entry.finalizingPromise,
          new Promise<void>((resolve) => setTimeout(resolve, 250)),
        ]);

        if (entry.finalizedResult) {
          return {
            id: jobId,
            status: 'SUCCEEDED',
            progress: {
              ...(entry.lastProgress ?? {}),
              step_index: 3,
              progress_percent: 100,
              stage_title: 'Hoàn tất tối ưu kịch bản demo',
              stage_detail: 'Đã dựng xong tuyến đường bộ và sẵn sàng hiển thị kết quả.',
            },
            result: entry.finalizedResult,
          };
        }
        if (entry.finalizeError) {
          return {
            id: jobId,
            status: 'FAILED',
            progress: entry.lastProgress,
            error: entry.finalizeError,
          };
        }

        return {
          id: jobId,
          status: 'RUNNING',
          progress: {
            ...(entry.lastProgress ?? {}),
            step_index: 3,
            progress_percent: 94,
            stage_title: 'Bước 4/4 · Dựng hình tuyến đường bộ & tổng hợp phương án',
            stage_detail: 'Đang lấy hình tuyến đường bộ thực tế và hoàn thiện bảng phương án…',
          },
        };
      }

      return {
        id: jobId,
        status: 'FAILED',
        progress: data.progress ?? null,
        error: 'Máy chủ tối ưu trả về trạng thái không hợp lệ',
      };
    } catch (err: any) {
      if (err instanceof HttpException) throw err;
      if (err?.response?.status === 404) {
        this.demoRunJobs.delete(jobId);
        throw new NotFoundException('Lượt tối ưu demo không còn tồn tại');
      }
      throw new ServiceUnavailableException(
        `Không thể đọc trạng thái tối ưu demo: ${err.response?.data?.detail || err.message}`,
      );
    }
  }

  private async solveFleetJobAsync(
    payload: Record<string, unknown>,
    options: {
      persistedJobId: string;
      attemptSignal?: AbortSignal;
      reportProgress?: OptimizationProgressReporter;
      baseProgressDetails: OptimizationProgressDetails;
      timeoutMs: number;
    },
  ): Promise<any> {
    const startRes = await axios.post(
      `${this.optimizerUrl}/optimize-fleet/jobs?max_candidates=1`,
      payload,
      {
        timeout: 30_000,
        ...(options.attemptSignal ? { signal: options.attemptSignal } : {}),
      },
    );
    const jobKey = String(startRes.data?.id ?? payload.job_id);
    const deadlineMs = options.timeoutMs > 0
      ? Date.now() + Math.max(120_000, options.timeoutMs)
      : undefined;
    let stopForwarded = false;
    let lastFingerprint = '';
    let lastReportAt = 0;
    let consecutivePollErrors = 0;

    const sleepWithAbort = (ms: number) =>
      new Promise<void>((resolve, reject) => {
        if (options.attemptSignal?.aborted) {
          reject(new OptimizationCancelledError());
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          options.attemptSignal?.removeEventListener('abort', onAbort);
          reject(new OptimizationCancelledError());
        };
        const timer = setTimeout(() => {
          options.attemptSignal?.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        options.attemptSignal?.addEventListener('abort', onAbort, { once: true });
      });

    const isTransientPollError = (error: any): boolean => {
      const code = String(error?.code ?? '');
      const status = Number(error?.response?.status ?? 0);
      const msg = String(error?.message ?? '');
      return (
        ['EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'ECONNABORTED', 'ERR_NETWORK'].includes(code) ||
        [502, 503, 504].includes(status) ||
        /ECONNRESET|socket hang up|timeout of \d+ms exceeded/i.test(msg)
      );
    };

    try {
      while (true) {
        throwIfOptimizationAborted(options.attemptSignal);
        if (deadlineMs !== undefined && Date.now() > deadlineMs) {
          void this.jobControl?.notifyPythonCancel(jobKey);
          throw new GatewayTimeoutException('Hết thời gian an toàn khi chờ bộ tối ưu hội tụ.');
        }

        if (!stopForwarded && this.jobControl?.isStopRequested(options.persistedJobId)) {
          stopForwarded = await this.jobControl.notifyPythonStop(jobKey).catch(() => false);
        }

        let pollRes: any;
        const pollAttemptTimeoutMs =
          consecutivePollErrors === 0
            ? 4_500
            : Math.min(10_000, 4_500 + consecutivePollErrors * 1_500);
        try {
          pollRes = await axios.get(
            `${this.optimizerUrl}/optimize-fleet/jobs/${encodeURIComponent(jobKey)}`,
            {
              timeout:
                deadlineMs === undefined
                  ? pollAttemptTimeoutMs
                  : Math.max(1, Math.min(pollAttemptTimeoutMs, deadlineMs - Date.now())),
              headers: { Connection: 'close' },
              ...(options.attemptSignal ? { signal: options.attemptSignal } : {}),
            },
          );
          consecutivePollErrors = 0;
        } catch (pollErr: any) {
          if (isOptimizationAbortError(pollErr, options.attemptSignal)) {
            throw pollErr;
          }
          consecutivePollErrors += 1;
          if (
            isTransientPollError(pollErr) &&
            consecutivePollErrors <= 8 &&
            (deadlineMs === undefined || Date.now() + 300 < deadlineMs)
          ) {
            this.logger.warn(
              `Transient poll error for optimizer job ${jobKey} (${consecutivePollErrors}/8): ${pollErr?.code || pollErr?.message}`,
            );
            await sleepWithAbort(Math.min(4_000, 300 * 2 ** (consecutivePollErrors - 1)));
            continue;
          }
          throw new OptimizerTrackingLostException(
            pollErr?.response?.status === 404
              ? 'Máy chủ tối ưu không còn lưu lượt đang chạy. Hệ thống không tự chạy lại.'
              : 'Không thể lấy tiến độ từ máy chủ tối ưu. Hệ thống không tự chạy lại.',
            { cause: pollErr },
          );
        }
        const data = pollRes.data ?? {};
        const conv = data.progress && typeof data.progress === 'object' ? data.progress : undefined;
        if (options.reportProgress && conv) {
          const mappedDetails: OptimizationProgressDetails = {
            ...options.baseProgressDetails,
            phase: typeof conv.phase === 'string' ? conv.phase : undefined,
            elapsedSec: typeof conv.elapsed_sec === 'number' ? conv.elapsed_sec : undefined,
            isSinglePass: Boolean(conv.is_single_pass),
            minExploreSec: typeof conv.min_explore_sec === 'number' ? conv.min_explore_sec : undefined,
            stagnantSec: typeof conv.stagnant_sec === 'number' ? conv.stagnant_sec : undefined,
            patienceSec: typeof conv.patience_sec === 'number' ? conv.patience_sec : undefined,
            safetyLimitSec:
              typeof conv.safety_limit_sec === 'number' ? conv.safety_limit_sec : undefined,
            activeRoutes: typeof conv.active_routes === 'number' ? conv.active_routes : undefined,
            cycle: typeof conv.cycle === 'number' ? conv.cycle : undefined,
            minCycles: typeof conv.min_cycles === 'number' ? conv.min_cycles : undefined,
            stagnantCycles: typeof conv.stagnant_cycles === 'number' ? conv.stagnant_cycles : undefined,
            patience: typeof conv.patience === 'number' ? conv.patience : undefined,
            restartCount: typeof conv.restart_count === 'number' ? conv.restart_count : undefined,
            maxRestarts: typeof conv.max_restarts === 'number' ? conv.max_restarts : undefined,
            bestScore: typeof conv.best_score === 'number' ? conv.best_score : null,
            ...operatingCostProgress(conv),
            servedCount: typeof conv.served_count === 'number' ? conv.served_count : undefined,
            candidateCount: typeof conv.candidate_count === 'number' ? conv.candidate_count : undefined,
            lastImprovedAt: typeof conv.last_improved_at === 'number' ? conv.last_improved_at : null,
            lastImprovedSecAgo:
              typeof conv.last_improved_sec_ago === 'number' ? conv.last_improved_sec_ago : null,
            hasVerifiedSolution: Boolean(conv.has_verified_solution),
            lastResetReason:
              typeof conv.last_reset_reason === 'string' ? conv.last_reset_reason : null,
            stopReason: typeof conv.stop_reason === 'string' ? conv.stop_reason : null,
            stopRequested:
              stopForwarded ||
              data.status === 'STOP_REQUESTED' ||
              Boolean(this.jobControl?.isStopRequested(options.persistedJobId)),
            scoreHistory: Array.isArray(conv.score_history) ? conv.score_history : undefined,
          };
          const fingerprint = [
            data.status, mappedDetails.phase, mappedDetails.cycle, mappedDetails.bestScore,
            mappedDetails.servedCount, mappedDetails.bestOperatingCostVnd,
            mappedDetails.bestCostWithLateness?.totalVnd, mappedDetails.bestCostWithLateness?.latePenaltyVnd,
            mappedDetails.initialOperatingCostVnd, mappedDetails.lowestOperatingCostVnd,
            mappedDetails.lastResetReason,
            Math.floor(mappedDetails.stagnantSec ?? 0), mappedDetails.activeRoutes, mappedDetails.stopRequested,
            mappedDetails.hasVerifiedSolution, mappedDetails.patienceSec,
          ].join('|');
          const nowMs = Date.now();
          if (fingerprint !== lastFingerprint || nowMs - lastReportAt >= 1500) {
            lastFingerprint = fingerprint;
            lastReportAt = nowMs;
            await options.reportProgress({
              stage: 'SEARCHING_SOLUTIONS',
              details: mappedDetails,
            });
          }
        }

        if (data.status === 'SUCCEEDED' && data.result) {
          return data.result;
        }
        if (data.status === 'CANCELLED') {
          throw new OptimizationCancelledError();
        }
        if (data.status === 'FAILED') {
          throw new OptimizerExecutionFailedException(
            'Bộ tối ưu gặp lỗi khi xử lý phương án. Lượt này đã dừng và không tự chạy lại.',
            { cause: new Error(typeof data.error === 'string' ? data.error : 'Optimizer failed') },
          );
        }

        await sleepWithAbort(700);
      }
    } finally {
      if (options.attemptSignal?.aborted) {
        void this.jobControl?.notifyPythonCancel(jobKey);
      }
    }
  }

  async stopDemoOptimizationJob(jobId: string, actor: Principal) {
    const entry = this.demoRunJobs.get(jobId);
    if (!entry || entry.ownerId !== actor.id) {
      throw new NotFoundException('Không tìm thấy lượt tối ưu demo');
    }
    try {
      const res = await axios.post(
        `${this.optimizerUrl}/demo/run/jobs/${jobId}/stop`,
        undefined,
        { timeout: 10000 },
      );
      entry.lastProgress = res.data?.progress ?? entry.lastProgress;
      return {
        id: jobId,
        status: res.data?.status ?? 'STOP_REQUESTED',
        progress: res.data?.progress ?? entry.lastProgress,
      };
    } catch (err: any) {
      if (err instanceof HttpException) throw err;
      if (err?.response?.status === 409) {
        const detail = err.response?.data?.detail;
        throw new ConflictException(
          typeof detail === 'string'
            ? detail
            : 'Chưa có phương án hợp lệ đã kiểm định để dừng và lấy kết quả.',
        );
      }
      throw new ServiceUnavailableException(
        `Không thể dừng lấy nghiệm cho lượt tối ưu demo: ${err.response?.data?.detail || err.message}`,
      );
    }
  }

  async cancelDemoOptimizationJob(jobId: string, actor: Principal) {
    const entry = this.demoRunJobs.get(jobId);
    if (!entry || entry.ownerId !== actor.id) {
      throw new NotFoundException('Không tìm thấy lượt tối ưu demo');
    }
    try {
      const res = await axios.post(
        `${this.optimizerUrl}/demo/run/jobs/${jobId}/cancel`,
        undefined,
        { timeout: 10000 },
      );
      entry.lastProgress = res.data?.progress ?? entry.lastProgress;
      return {
        id: jobId,
        status: res.data?.status ?? 'CANCEL_REQUESTED',
        progress: res.data?.progress ?? entry.lastProgress,
      };
    } catch (err: any) {
      if (err instanceof HttpException) throw err;
      throw new ServiceUnavailableException(
        `Không thể dừng lượt tối ưu demo: ${err.response?.data?.detail || err.message}`,
      );
    }
  }
}
