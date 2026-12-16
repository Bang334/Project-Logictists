"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
var TripsService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.TripsService = void 0;
const order_contract_1 = require("../orders/order-contract");
const package_orientations_1 = require("../orders/package-orientations");
const access_1 = require("../auth/access");
const resource_access_service_1 = require("../auth/resource-access.service");
const zones_service_1 = require("../zones/zones.service");
const geo_utils_1 = require("../zones/geo.utils");
const common_1 = require("@nestjs/common");
const axios_1 = require("axios");
const crypto_1 = require("crypto");
const prisma_service_1 = require("../prisma/prisma.service");
const mapbox_service_1 = require("../mapbox/mapbox.service");
const optimization_job_control_service_1 = require("./optimization-job-control.service");
const trips_validator_1 = require("./trips.validator");
const client_1 = require("@prisma/client");
const optimizer_payload_1 = require("./optimizer-payload");
const remaining_trip_plans_1 = require("./remaining-trip-plans");
const active_trip_stop_1 = require("./active-trip-stop");
const active_trip_suffix_1 = require("./active-trip-suffix");
const demo_stacking_1 = require("./demo-stacking");
const settings_service_1 = require("../settings/settings.service");
const settings_types_1 = require("../settings/settings.types");
const settings_helpers_1 = require("../settings/settings.helpers");
const optimization_budget_1 = require("./optimization-budget");
const optimizer_contract_1 = require("./optimizer-contract");
const branch_scope_1 = require("../auth/branch-scope");
const optimization_proposal_1 = require("./optimization-proposal");
const run_automatic_optimization_dto_1 = require("./dto/run-automatic-optimization.dto");
const service_day_1 = require("./service-day");
const outbox_service_1 = require("../common/services/outbox.service");
const vehicle_planning_start_1 = require("./vehicle-planning-start");
const interprovincial_policy_1 = require("./interprovincial-policy");
const rolling_dispatch_1 = require("./rolling-dispatch");
const vehicle_capabilities_1 = require("../vehicles/vehicle-capabilities");
const ACTIVE_TRIP_STATUSES = [
    client_1.TripStatus.PLANNED,
    client_1.TripStatus.DISPATCHED,
    client_1.TripStatus.IN_PROGRESS,
];
const OPTIMIZATION_PROPOSAL_TTL_MS = 30 * 60 * 1000;
const INITIAL_PLANNING_DAYS = 7;
const LOCK_NAMESPACE_VEHICLE = 4101;
const LOCK_NAMESPACE_DRIVER = 4102;
const LOCK_NAMESPACE_ORDER = 4103;
const LOCK_NAMESPACE_TRIP_COMMAND = 4105;
let TripsService = TripsService_1 = class TripsService {
    constructor(prisma, mapboxService, outbox, access, settingsService, jobControl, zonesService) {
        this.prisma = prisma;
        this.mapboxService = mapboxService;
        this.outbox = outbox;
        this.access = access;
        this.settingsService = settingsService;
        this.jobControl = jobControl;
        this.zonesService = zonesService;
        this.logger = new common_1.Logger(TripsService_1.name);
    }
    assertDriverCanOperateVehicle(driver, vehicle) {
        const licenseClass = driver.licenseClass ?? 'C';
        const payloadKg = Number(vehicle.vehicleTypeRecord?.payloadCapacityKg ??
            vehicle.payloadCapacityKg ??
            0);
        const vehicleTypeName = vehicle.vehicleTypeRecord?.name ?? '';
        if (!(0, interprovincial_policy_1.canDriverDriveVehicle)(licenseClass, payloadKg, vehicleTypeName)) {
            throw new common_1.BadRequestException(`Tài xế ${driver.fullName ?? ''} (hạng ${licenseClass}) không đủ điều kiện điều khiển xe ${vehicle.plateNumber ?? ''}!`);
        }
    }
    async resolveBranchStackingPolicy(branchId, db) {
        if (this.settingsService) {
            return this.settingsService.resolveStackingPolicy(branchId, db ?? this.prisma);
        }
        const policy = (0, demo_stacking_1.readDemoStackingPolicy)(process.env);
        return {
            enabled: Boolean(policy),
            policy,
            ownerMode: (policy?.owner_mode ?? 'SAME_CUSTOMER'),
            maxTiers: policy?.max_tiers ?? 2,
            liftClearanceMm: Math.round((policy?.lift_clearance_cm ?? 5) * 10),
            maxTopLoadPercent: policy?.max_top_load_percent ?? 30,
            policyVersion: 'env:fallback',
        };
    }
    async resolveManualStackingPolicy(branchId, db) {
        const stacking = await this.resolveBranchStackingPolicy(branchId, db);
        if (!stacking.policy || !this.settingsService?.resolveEffectiveSettings) {
            return stacking.policy;
        }
        const effective = await this.settingsService.resolveEffectiveSettings(branchId, db ?? this.prisma);
        const opt = effective.optimization;
        if (!opt.enforceWeightBalance &&
            opt.maxLateralImbalancePercent == null &&
            opt.maxLongitudinalImbalancePercent == null) {
            return stacking.policy;
        }
        return {
            ...stacking.policy,
            enforce_weight_balance: Boolean(opt.enforceWeightBalance),
            ...(opt.maxLateralImbalancePercent != null
                ? { max_lateral_imbalance_percent: opt.maxLateralImbalancePercent }
                : {}),
            ...(opt.maxLongitudinalImbalancePercent != null
                ? { max_longitudinal_imbalance_percent: opt.maxLongitudinalImbalancePercent }
                : {}),
        };
    }
    async findAll(user, status, branchId) {
        const trips = await this.prisma.trip.findMany({
            where: {
                ...(status ? { status } : {}),
                ...(0, access_1.tripFilter)(user, 'trips.read', branchId),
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
            vehicle: (0, vehicle_capabilities_1.flattenVehicleType)(trip.vehicle),
        }));
    }
    async findOne(id, user) {
        const trip = await this.prisma.trip.findFirst({
            where: { id, ...(0, access_1.tripFilter)(user) },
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
            throw new common_1.NotFoundException(`Không tìm thấy chuyến đi [${id}]`);
        }
        return { ...trip, vehicle: (0, vehicle_capabilities_1.flattenVehicleType)(trip.vehicle), stops: trip.stops.map(stop => ({ ...stop, tasks: stop.tasks.map(task => ({ ...task, allocation: task.allocation ? { ...task.allocation, package: task.allocation.package ? { ...task.allocation.package, weightG: task.allocation.package.weightG.toString() } : null } : null })) })) };
    }
    async findOneAuthorized(id, user) {
        const trip = await this.findOne(id, user);
        this.assertTripAccess(trip, user);
        return trip;
    }
    async getLoadPlan(tripId, user) {
        const trip = await this.findOne(tripId, user);
        const scopeBranch = trip.managingBranchId ?? trip.vehicle.homeBranchId;
        if ((0, access_1.hasPermission)(user, 'driver.assignments.read', scopeBranch)) {
            const assigned = await this.prisma.driverAssignment.findFirst({
                where: {
                    tripId,
                    status: { in: ['OFFERED', 'ACCEPTED'] },
                    driver: { userId: user.id },
                },
                select: { id: true },
            });
            if (!assigned) {
                throw new common_1.ForbiddenException('Bạn không được phân công vào chuyến này');
            }
        }
        else {
            this.assertTripAccess(trip, user);
        }
        const loadPlan = await this.prisma.loadPlan.findFirst({
            where: { tripId },
            orderBy: { revision: 'desc' },
            include: {
                steps: {
                    orderBy: { stepNumber: 'asc' },
                    include: {
                        tasks: { select: { id: true, orderId: true, packageId: true, orderStopId: true, action: true } },
                        placements: {
                            include: { package: true },
                            orderBy: { packageId: 'asc' },
                        },
                    },
                },
            },
        });
        if (!loadPlan) {
            throw new common_1.NotFoundException(`Chuyến ${trip.tripNumber} chưa có Load Plan`);
        }
        return loadPlan;
    }
    async create(dto, user) {
        const branchId = (0, access_1.requireBranch)(user, 'trips.plan', dto.branchId);
        await this.access.tripInputs(user, branchId, dto);
        const commandHash = (0, crypto_1.createHash)('sha256')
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
                throw new common_1.ConflictException('Idempotency key đã được dùng với nội dung tạo chuyến khác');
            }
            const result = existingCommand.result;
            if (existingCommand.status === 'COMPLETED' && typeof result?.tripId === 'string') {
                return this.findOne(result.tripId, user);
            }
            throw new common_1.ConflictException('Lệnh tạo chuyến với idempotency key này đang xử lý');
        }
        const plannedStart = new Date(dto.plannedStartTime);
        const plannedEnd = new Date(dto.plannedEndTime);
        if (plannedStart >= plannedEnd) {
            throw new common_1.BadRequestException("Thời gian bắt đầu chuyến đi phải trước thời gian kết thúc");
        }
        const vehicle = await this.prisma.vehicle.findFirst({
            where: { id: dto.vehicleId, status: client_1.VehicleStatus.AVAILABLE },
            include: {
                homeBranch: true,
                homeDepotLocation: { select: vehicle_planning_start_1.VEHICLE_HOME_DEPOT_SELECT },
                vehicleTypeRecord: true,
            },
        });
        if (!vehicle) {
            throw new common_1.NotFoundException(`Không tìm thấy xe [${dto.vehicleId}]`);
        }
        (0, branch_scope_1.resolveBranchScope)(user, vehicle.homeBranchId);
        const planningStart = (0, vehicle_planning_start_1.resolveVehiclePlanningStart)(vehicle);
        const vehicleOverlap = await this.prisma.trip.findFirst({
            where: {
                vehicleId: dto.vehicleId,
                status: {
                    in: [
                        client_1.TripStatus.PLANNED,
                        client_1.TripStatus.DISPATCHED,
                        client_1.TripStatus.IN_PROGRESS,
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
            throw new common_1.ConflictException(`Xe ${vehicle.plateNumber} đã được phân công cho chuyến ${vehicleOverlap.tripNumber} trong khung giờ này! (BR06)`);
        }
        const driver = await this.prisma.driver.findFirst({
            where: {
                id: dto.driverId,
                homeBranchId: vehicle.homeBranchId,
                status: client_1.DriverStatus.AVAILABLE,
            },
        });
        if (!driver) {
            throw new common_1.NotFoundException(`Không tìm thấy tài xế [${dto.driverId}]`);
        }
        if (driver.licenseExpiry <= new Date()) {
            throw new common_1.BadRequestException(`Bằng lái của tài xế ${driver.fullName} đã hết hạn!`);
        }
        if (driver.licenseExpiry <= plannedEnd) {
            throw new common_1.BadRequestException(`Bằng lái của tài xế ${driver.fullName} hết hạn trước khi kết thúc chuyến!`);
        }
        this.assertDriverCanOperateVehicle(driver, vehicle);
        const driverOverlap = await this.prisma.driverAssignment.findFirst({
            where: {
                driverId: dto.driverId,
                trip: {
                    status: {
                        in: [
                            client_1.TripStatus.PLANNED,
                            client_1.TripStatus.DISPATCHED,
                            client_1.TripStatus.IN_PROGRESS,
                        ],
                    },
                },
                startTime: { lt: plannedEnd },
                endTime: { gt: plannedStart },
            },
            include: { trip: true },
        });
        if (driverOverlap) {
            throw new common_1.ConflictException(`Tài xế ${driver.fullName} đã có lịch chạy chuyến ${driverOverlap.trip.tripNumber} trong khoảng thời gian này! (BR06)`);
        }
        const orders = await this.prisma.order.findMany({
            where: {
                id: { in: dto.orderIds },
                branchId: vehicle.homeBranchId,
                status: client_1.OrderStatus.CONFIRMED,
            },
            include: {
                stops: { orderBy: { sequence: 'asc' } },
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
            },
        });
        if (orders.length !== dto.orderIds.length) {
            throw new common_1.BadRequestException("Một số đơn hàng không tồn tại trong hệ thống");
        }
        for (const order of orders) {
            (0, order_contract_1.assertDispatchableOrder)(order);
            if (order.status !== 'CONFIRMED')
                throw new common_1.ConflictException('Chỉ điều phối đơn đã xác nhận');
        }
        if (dto.orderedStopIds && (new Set(dto.orderedStopIds).size !== orders.length * 2 || dto.orderedStopIds.length !== orders.length * 2))
            throw new common_1.BadRequestException('Phải chọn đủ mỗi điểm lấy/giao đúng một lần');
        const hubLocationIdByOrderStopId = new Map();
        const projectManualStop = (stop, order) => {
            if (stop.type === client_1.StopType.PICKUP) {
                const readyIds = order.items.flatMap((i) => i.packages
                    .filter((p) => p.status === client_1.PackageStatus.READY)
                    .map((p) => p.id));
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
        const stopWithItemsList = [];
        if (dto.orderedStopIds && dto.orderedStopIds.length > 0) {
            const requiredStopIds = orders.flatMap((order) => order.stops.map((stop) => stop.id));
            if (dto.orderedStopIds.length !== requiredStopIds.length ||
                new Set(dto.orderedStopIds).size !== dto.orderedStopIds.length ||
                dto.orderedStopIds.some((id) => !requiredStopIds.includes(id))) {
                throw new common_1.BadRequestException('orderedStopIds phải chứa đúng mỗi pickup/delivery một lần');
            }
            for (const stopId of dto.orderedStopIds) {
                for (const order of orders) {
                    const match = order.stops.find((s) => s.id === stopId);
                    if (match) {
                        stopWithItemsList.push(projectManualStop(match, order));
                        break;
                    }
                }
            }
        }
        else {
            const pickups = [];
            const deliveries = [];
            for (const order of orders) {
                for (const stop of order.stops) {
                    if (stop.type === client_1.StopType.PICKUP) {
                        pickups.push(projectManualStop(stop, order));
                    }
                    else {
                        deliveries.push(projectManualStop(stop, order));
                    }
                }
            }
            stopWithItemsList.push(...pickups, ...deliveries);
        }
        trips_validator_1.TripsValidator.validatePickupBeforeDelivery(stopWithItemsList);
        trips_validator_1.TripsValidator.calculateAndValidateLoad(vehicle, stopWithItemsList);
        const routeCoords = [
            [planningStart.longitude, planningStart.latitude],
            [dto.startLocation.longitude, dto.startLocation.latitude],
            ...stopWithItemsList.map((s) => [s.orderStop.longitude, s.orderStop.latitude]),
            [dto.endLocation.longitude, dto.endLocation.latitude],
        ];
        const [routeResult, roadMatrix] = await Promise.all([
            this.mapboxService.getRoute(routeCoords), this.mapboxService.getRoadMatrix(routeCoords),
        ]);
        const schedule = await this.manualServiceSchedule(stopWithItemsList, roadMatrix.durationsSeconds, plannedStart, plannedEnd, dto.driverId, vehicle.homeBranch?.timezone);
        await this.assertManualCurfews(vehicle, stopWithItemsList, schedule, plannedStart, plannedEnd);
        const spatialValidation = await this.validateSpatialPlan(vehicle, stopWithItemsList, schedule);
        const requiredDurationMinutes = routeResult.durationMinutes +
            stopWithItemsList.reduce((sum, item) => sum + item.orderStop.serviceDurationMinutes, 0);
        if (plannedStart.getTime() + requiredDurationMinutes * 60_000 >
            plannedEnd.getTime()) {
            throw new common_1.BadRequestException('Khung giờ chuyến không đủ cho thời gian chạy đường bộ và phục vụ tại các điểm dừng');
        }
        const createdTripId = await this.prisma.$transaction(async (tx) => {
            await tx.$executeRaw `SELECT pg_advisory_xact_lock(${LOCK_NAMESPACE_TRIP_COMMAND}::int4, hashtext(${`${user.id}:CREATE_TRIP:${dto.idempotencyKey}`})::int4)`;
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
                    throw new common_1.ConflictException('Idempotency key đã được dùng với nội dung tạo chuyến khác');
                }
                const result = command.result;
                if (command.status === 'COMPLETED' && typeof result?.tripId === 'string') {
                    return result.tripId;
                }
                throw new common_1.ConflictException('Lệnh tạo chuyến trước đang xử lý');
            }
            await this.acquireApplicationLocks(tx, [dto.vehicleId], [dto.driverId], dto.orderIds);
            await tx.$queryRaw(client_1.Prisma.sql `SELECT id FROM orders WHERE id IN (${client_1.Prisma.join(dto.orderIds)}) ORDER BY id FOR UPDATE`);
            await this.access.tripInputs(user, branchId, dto, tx);
            await this.assertOrdersNotOnActiveTrip(tx, dto.orderIds);
            const [currentVehicle, currentDriver, currentOrders, lockedVehicleOverlap, lockedDriverOverlap,] = await Promise.all([
                tx.vehicle.findFirst({
                    where: {
                        id: dto.vehicleId,
                        homeBranchId: vehicle.homeBranchId,
                        status: client_1.VehicleStatus.AVAILABLE,
                    },
                    include: { vehicleTypeRecord: true },
                }),
                tx.driver.findFirst({
                    where: {
                        id: dto.driverId,
                        homeBranchId: vehicle.homeBranchId,
                        status: client_1.DriverStatus.AVAILABLE,
                        licenseExpiry: { gt: plannedEnd },
                    },
                }),
                tx.order.findMany({
                    where: {
                        id: { in: dto.orderIds },
                        branchId: vehicle.homeBranchId,
                        status: client_1.OrderStatus.CONFIRMED,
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
                        trip: { status: { in: ACTIVE_TRIP_STATUSES } },
                        startTime: { lt: plannedEnd },
                        endTime: { gt: plannedStart },
                    },
                    include: { trip: { select: { tripNumber: true } } },
                }),
            ]);
            if (!currentVehicle || !currentDriver || currentOrders.length !== dto.orderIds.length) {
                throw new common_1.ConflictException('Xe hoặc tài xế không còn khả dụng trong chi nhánh');
            }
            if (currentVehicle.updatedAt.getTime() !== vehicle.updatedAt.getTime() ||
                currentVehicle.vehicleTypeRecord.updatedAt.getTime() !==
                    vehicle.vehicleTypeRecord.updatedAt.getTime()) {
                throw new common_1.ConflictException('Xe hoặc cấu hình loại xe đã thay đổi sau khi kiểm tra tuyến; hãy lập lại phương án');
            }
            const originalOrderVersions = new Map(orders.map((order) => [order.id, order.version]));
            if (currentOrders.some((order) => originalOrderVersions.get(order.id) !== order.version)) {
                throw new common_1.ConflictException('Một số đơn đã thay đổi sau khi kiểm tra tuyến; hãy lập lại phương án');
            }
            if (lockedVehicleOverlap || lockedDriverOverlap) {
                throw new common_1.ConflictException(`Lịch xe/tài xế đã thay đổi trong lúc tạo chuyến`);
            }
            const [tripNumber] = await this.allocateTripNumbers(tx, 1);
            const trip = await tx.trip.create({
                data: {
                    tripNumber,
                    managingBranchId: branchId,
                    vehicleId: dto.vehicleId,
                    status: client_1.TripStatus.PLANNED,
                    plannedStartTime: plannedStart,
                    plannedEndTime: plannedEnd,
                    totalDistanceKm: routeResult.distanceKm,
                    totalDurationMinutes: routeResult.durationMinutes,
                    routeGeometry: routeResult.geometry
                        ? JSON.stringify(routeResult.geometry)
                        : null,
                    planningSnapshot: {
                        orders: currentOrders.map((order) => ({
                            id: order.id,
                            version: order.version + 1,
                        })),
                        vehicle: {
                            id: currentVehicle.id,
                            updatedAt: currentVehicle.updatedAt.toISOString(),
                            vehicleTypeUpdatedAt: currentVehicle.vehicleTypeRecord.updatedAt.toISOString(),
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
            await tx.tripStop.create({
                data: {
                    tripId: trip.id,
                    sequence: 1,
                    stopType: client_1.StopType.DEPOT_START,
                    address: dto.startLocation.address,
                    latitude: dto.startLocation.latitude,
                    longitude: dto.startLocation.longitude,
                },
            });
            for (let i = 0; i < stopWithItemsList.length; i++) {
                const item = stopWithItemsList[i];
                const isPickup = item.orderStop.type === client_1.StopType.PICKUP;
                if (item.orderStop.latitude === undefined || item.orderStop.longitude === undefined) {
                    throw new common_1.BadRequestException('Điểm dừng thiếu tọa độ');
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
                        latitude: item.orderStop.latitude,
                        longitude: item.orderStop.longitude,
                        contactName: item.orderStop.contactName,
                        contactPhone: item.orderStop.contactPhone,
                        ...schedule[i],
                    },
                });
                for (const line of item.order.items) {
                    for (const pkg of line.packages.filter((p) => p.status === client_1.PackageStatus.READY)) {
                        let allocation = await tx.allocation.findFirst({ where: { tripId: trip.id, packageId: pkg.id } });
                        if (!allocation)
                            allocation = await tx.allocation.create({ data: { tripId: trip.id, orderItemId: line.id, packageId: pkg.id, allocatedQuantity: 1, status: 'ACTIVE' } });
                        await tx.stopTask.create({ data: { tripStopId: tripStop.id, allocationId: allocation.id, orderId: item.order.id, packageId: pkg.id, orderStopId: item.orderStop.id, action: isPickup ? client_1.TaskAction.LOAD : client_1.TaskAction.UNLOAD, plannedQuantity: 1 } });
                    }
                }
            }
            const manualReadyPackageIds = orders.flatMap((order) => order.items.flatMap((line) => line.packages
                .filter((pkg) => pkg.status === client_1.PackageStatus.READY)
                .map((pkg) => pkg.id)));
            if (manualReadyPackageIds.length > 0) {
                await tx.package.updateMany({
                    where: {
                        id: { in: manualReadyPackageIds },
                        status: client_1.PackageStatus.READY,
                    },
                    data: { status: 'ALLOCATED', version: { increment: 1 } },
                });
            }
            await tx.tripStop.create({
                data: {
                    tripId: trip.id,
                    sequence: stopWithItemsList.length + 2,
                    stopType: client_1.StopType.DEPOT_END,
                    address: dto.endLocation.address,
                    latitude: dto.endLocation.latitude,
                    longitude: dto.endLocation.longitude,
                },
            });
            await this.persistValidatedLoadPlan(tx, trip.id, dto.vehicleId, orders, spatialValidation);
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
                        status: client_1.ReservationStatus.HELD,
                    },
                    {
                        tripId: trip.id,
                        driverId: dto.driverId,
                        startsAt: plannedStart,
                        endsAt: plannedEnd,
                        status: client_1.ReservationStatus.HELD,
                    },
                ],
            });
            const updatedOrders = await tx.order.updateMany({
                where: {
                    id: { in: dto.orderIds },
                    branchId: vehicle.homeBranchId,
                    status: client_1.OrderStatus.CONFIRMED,
                },
                data: { status: client_1.OrderStatus.ASSIGNED, version: { increment: 1 } },
            });
            if (updatedOrders.count !== dto.orderIds.length) {
                throw new common_1.ConflictException('Một số đơn không còn CONFIRMED hoặc đã thay đổi chi nhánh');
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
            await this.outbox.enqueue({
                aggregateType: 'Trip',
                aggregateId: trip.id,
                aggregateVersion: trip.version,
                eventType: 'TRIP_CREATED',
                payload: { tripId: trip.id, branchId: vehicle.homeBranchId },
            }, tx);
            return trip.id;
        });
        return this.findOne(createdTripId, user);
    }
    async updatePlan(id, dto, user) {
        const existing = await this.findOne(id, user);
        this.assertTripAccess(existing, user);
        if (existing.status !== client_1.TripStatus.DRAFT &&
            existing.status !== client_1.TripStatus.PLANNED) {
            throw new common_1.ConflictException('Chỉ được chỉnh kế hoạch của chuyến DRAFT/PLANNED');
        }
        if (existing.version !== dto.expectedVersion) {
            throw new common_1.ConflictException('Trip Plan đã thay đổi; hãy tải lại trước khi sửa');
        }
        const plannedStart = new Date(dto.plannedStartTime);
        const plannedEnd = new Date(dto.plannedEndTime);
        if (plannedStart >= plannedEnd) {
            throw new common_1.BadRequestException('Thời gian bắt đầu phải trước thời gian kết thúc');
        }
        const branchId = existing.managingBranchId ?? existing.vehicle.homeBranchId;
        (0, branch_scope_1.resolveBranchScope)(user, branchId);
        const orderIds = Array.from(new Set(existing.stops.flatMap((stop) => stop.tasks
            .map((task) => task.orderId)
            .filter((orderId) => typeof orderId === 'string'))));
        const [vehicle, driver, fullOrders] = await Promise.all([
            this.prisma.vehicle.findFirst({
                where: {
                    id: dto.vehicleId,
                    homeBranchId: branchId,
                    status: client_1.VehicleStatus.AVAILABLE,
                },
                include: {
                    homeBranch: true,
                    homeDepotLocation: { select: vehicle_planning_start_1.VEHICLE_HOME_DEPOT_SELECT },
                    vehicleTypeRecord: true,
                },
            }),
            this.prisma.driver.findFirst({
                where: {
                    id: dto.driverId,
                    homeBranchId: branchId,
                    status: client_1.DriverStatus.AVAILABLE,
                    licenseExpiry: { gt: plannedEnd },
                },
            }),
            this.prisma.order.findMany({
                where: { id: { in: orderIds }, branchId, status: client_1.OrderStatus.ASSIGNED },
                include: { stops: true, items: { include: { packages: true } }, packages: true },
            }),
        ]);
        if (!vehicle || !driver || fullOrders.length !== orderIds.length) {
            throw new common_1.ConflictException('Xe, tài xế hoặc đơn không còn hợp lệ để sửa kế hoạch');
        }
        this.assertDriverCanOperateVehicle(driver, vehicle);
        const packageIds = new Set(existing.stops.flatMap(stop => stop.tasks.flatMap(task => task.packageId ? [task.packageId] : [])));
        const orders = fullOrders.map(order => {
            const items = order.items.flatMap(item => {
                const packages = item.packages.filter(pkg => packageIds.has(pkg.id));
                return packages.length ? [{ ...item, packages, quantity: packages.length }] : [];
            });
            if (!items.length)
                throw new common_1.ConflictException('Trip cần đối soát Package trước khi sửa kế hoạch');
            return { ...order, items };
        });
        const planningStart = (0, vehicle_planning_start_1.resolveVehiclePlanningStart)(vehicle);
        const requiredStopIds = orders.flatMap((order) => order.stops.map((stop) => stop.id));
        if (dto.orderedStopIds.length !== requiredStopIds.length ||
            new Set(dto.orderedStopIds).size !== requiredStopIds.length ||
            dto.orderedStopIds.some((stopId) => !requiredStopIds.includes(stopId))) {
            throw new common_1.BadRequestException('orderedStopIds phải chứa đúng mỗi pickup/delivery một lần');
        }
        const stopWithItems = dto.orderedStopIds.map((stopId) => {
            for (const order of orders) {
                const orderStop = order.stops.find((stop) => stop.id === stopId);
                if (orderStop)
                    return { orderStop, order };
            }
            throw new common_1.BadRequestException(`Không tìm thấy điểm dừng [${stopId}]`);
        });
        trips_validator_1.TripsValidator.validatePickupBeforeDelivery(stopWithItems);
        trips_validator_1.TripsValidator.calculateAndValidateLoad(vehicle, stopWithItems);
        const routeCoordinates = [
            [planningStart.longitude, planningStart.latitude],
            [dto.startLocation.longitude, dto.startLocation.latitude],
            ...stopWithItems.map((item) => [item.orderStop.longitude, item.orderStop.latitude]),
            [dto.endLocation.longitude, dto.endLocation.latitude],
        ];
        const [route, matrix] = await Promise.all([this.mapboxService.getRoute(routeCoordinates), this.mapboxService.getRoadMatrix(routeCoordinates)]);
        const schedule = await this.manualServiceSchedule(stopWithItems, matrix.durationsSeconds, plannedStart, plannedEnd, dto.driverId, vehicle.homeBranch?.timezone, id);
        await this.assertManualCurfews(vehicle, stopWithItems, schedule, plannedStart, plannedEnd);
        const spatial = await this.validateSpatialPlan(vehicle, stopWithItems, schedule);
        const requiredDurationMinutes = route.durationMinutes +
            stopWithItems.reduce((sum, item) => sum + item.orderStop.serviceDurationMinutes, 0);
        if (plannedStart.getTime() + requiredDurationMinutes * 60_000 > plannedEnd.getTime()) {
            throw new common_1.BadRequestException('Khung giờ mới không đủ cho tuyến và thời gian phục vụ');
        }
        await this.prisma.$transaction(async (tx) => {
            await tx.$executeRaw `SELECT pg_advisory_xact_lock(${LOCK_NAMESPACE_TRIP_COMMAND}::int4, hashtext(${`UPDATE_TRIP:${id}`})::int4)`;
            await this.acquireApplicationLocks(tx, [dto.vehicleId], [dto.driverId], orderIds);
            const [currentTrip, currentVehicle, currentDriver, currentOrders] = await Promise.all([
                tx.trip.findUnique({ where: { id }, select: { version: true, status: true } }),
                tx.vehicle.findFirst({
                    where: { id: dto.vehicleId, homeBranchId: branchId, status: client_1.VehicleStatus.AVAILABLE },
                    include: { vehicleTypeRecord: true },
                }),
                tx.driver.findFirst({
                    where: {
                        id: dto.driverId,
                        homeBranchId: branchId,
                        status: client_1.DriverStatus.AVAILABLE,
                        licenseExpiry: { gt: plannedEnd },
                    },
                }),
                tx.order.findMany({
                    where: { id: { in: orderIds }, branchId, status: client_1.OrderStatus.ASSIGNED },
                    select: { id: true, version: true },
                }),
            ]);
            if (!currentTrip ||
                currentTrip.version !== dto.expectedVersion ||
                (currentTrip.status !== client_1.TripStatus.DRAFT &&
                    currentTrip.status !== client_1.TripStatus.PLANNED) ||
                !currentVehicle ||
                !currentDriver ||
                currentOrders.length !== orderIds.length) {
                throw new common_1.ConflictException('Trip Plan hoặc tài nguyên đã thay đổi trong lúc sửa');
            }
            if (currentVehicle.updatedAt.getTime() !== vehicle.updatedAt.getTime() ||
                currentVehicle.vehicleTypeRecord.updatedAt.getTime() !==
                    vehicle.vehicleTypeRecord.updatedAt.getTime()) {
                throw new common_1.ConflictException('Xe hoặc cấu hình loại xe đã thay đổi trong lúc sửa chuyến; hãy thử lại');
            }
            const originalVersions = new Map(orders.map((order) => [order.id, order.version]));
            if (currentOrders.some((order) => originalVersions.get(order.id) !== order.version)) {
                throw new common_1.ConflictException('Đơn hàng đã thay đổi trong lúc sửa Trip Plan');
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
                        trip: { status: { in: ACTIVE_TRIP_STATUSES } },
                        startTime: { lt: plannedEnd },
                        endTime: { gt: plannedStart },
                    },
                }),
            ]);
            if (vehicleOverlap || driverOverlap) {
                throw new common_1.ConflictException('Lịch xe hoặc tài xế bị trùng với chuyến khác');
            }
            const tripStopIdByOrderStopId = new Map();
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
            const startStop = existing.stops.find((stop) => stop.stopType === client_1.StopType.DEPOT_START);
            const endStop = existing.stops.find((stop) => stop.stopType === client_1.StopType.DEPOT_END);
            if (startStop) {
                await tx.tripStop.update({
                    where: { id: startStop.id },
                    data: { sequence: 1, ...dto.startLocation },
                });
            }
            else {
                await tx.tripStop.create({
                    data: {
                        tripId: id,
                        sequence: 1,
                        stopType: client_1.StopType.DEPOT_START,
                        ...dto.startLocation,
                    },
                });
            }
            for (let index = 0; index < dto.orderedStopIds.length; index++) {
                const tripStopId = tripStopIdByOrderStopId.get(dto.orderedStopIds[index]);
                if (!tripStopId)
                    throw new common_1.ConflictException('Trip Stop không còn khớp Order Stop');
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
            }
            else {
                await tx.tripStop.create({
                    data: {
                        tripId: id,
                        sequence: dto.orderedStopIds.length + 2,
                        stopType: client_1.StopType.DEPOT_END,
                        ...dto.endLocation,
                    },
                });
            }
            const latestLoadPlan = await tx.loadPlan.findFirst({
                where: { tripId: id },
                orderBy: { revision: 'desc' },
                select: { revision: true },
            });
            await this.persistValidatedLoadPlan(tx, id, dto.vehicleId, orders, spatial, (latestLoadPlan?.revision ?? 0) + 1);
            await tx.driverAssignment.updateMany({
                where: { tripId: id, role: 'PRIMARY' },
                data: {
                    driverId: dto.driverId,
                    startTime: plannedStart,
                    endTime: plannedEnd,
                },
            });
            await tx.resourceReservation.deleteMany({ where: { tripId: id } });
            await tx.resourceReservation.createMany({
                data: [
                    {
                        tripId: id,
                        vehicleId: dto.vehicleId,
                        startsAt: plannedStart,
                        endsAt: plannedEnd,
                        status: client_1.ReservationStatus.HELD,
                    },
                    {
                        tripId: id,
                        driverId: dto.driverId,
                        startsAt: plannedStart,
                        endsAt: plannedEnd,
                        status: client_1.ReservationStatus.HELD,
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
                    planningSnapshot: {
                        orders: currentOrders,
                        vehicle: {
                            id: currentVehicle.id,
                            updatedAt: currentVehicle.updatedAt.toISOString(),
                            vehicleTypeUpdatedAt: currentVehicle.vehicleTypeRecord.updatedAt.toISOString(),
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
                throw new common_1.ConflictException('Trip Plan đã bị request khác cập nhật');
            }
            await this.outbox.enqueue({
                aggregateType: 'Trip',
                aggregateId: id,
                aggregateVersion: dto.expectedVersion + 1,
                eventType: 'TRIP_PLAN_UPDATED',
                payload: { tripId: id, branchId, updatedBy: user.id },
            }, tx);
        });
        return this.findOne(id, user);
    }
    async publish(id, dto, user) {
        return this.prisma.$transaction(async (tx) => {
            await tx.$executeRaw `SELECT pg_advisory_xact_lock(${LOCK_NAMESPACE_TRIP_COMMAND}::int4, hashtext(${`PUBLISH_TRIP:${id}`})::int4)`;
            const trip = await tx.trip.findUnique({
                where: { id },
                include: {
                    vehicle: { include: { vehicleTypeRecord: true } },
                    assignments: { include: { driver: true } },
                    stops: {
                        orderBy: { sequence: 'asc' },
                        include: { tasks: true },
                    },
                },
            });
            if (!trip) {
                throw new common_1.NotFoundException(`Không tìm thấy chuyến đi [${id}]`);
            }
            this.assertTripAccess(trip, user);
            if (trip.status !== client_1.TripStatus.PLANNED &&
                trip.status !== client_1.TripStatus.DRAFT) {
                throw new common_1.BadRequestException(`Chuyến đi ở trạng thái [${trip.status}] không thể phát hành`);
            }
            if (trip.version !== dto.expectedVersion) {
                throw new common_1.ConflictException(`Chuyến đi đã thay đổi (version ${trip.version}); hãy tải lại trước khi phát hành`);
            }
            if (!trip.assignments.some((assignment) => assignment.role === 'PRIMARY')) {
                throw new common_1.ConflictException('Chuyến đi chưa có tài xế PRIMARY nên không thể phát hành');
            }
            const primaryAssignment = trip.assignments.find((assignment) => assignment.role === 'PRIMARY');
            if (trip.vehicle.status !== client_1.VehicleStatus.AVAILABLE ||
                !primaryAssignment ||
                primaryAssignment.driver.status !== client_1.DriverStatus.AVAILABLE ||
                primaryAssignment.driver.licenseExpiry <= trip.plannedEndTime) {
                throw new common_1.ConflictException('Xe hoặc tài xế không còn khả dụng cho toàn bộ khoảng thời gian chuyến');
            }
            const planningSnapshot = this.parsePlanningSnapshot(trip.planningSnapshot);
            if (planningSnapshot.companyWide)
                (0, access_1.assertCompanyPermission)(user, 'trips.publish');
            if (planningSnapshot.vehicle.id !== trip.vehicleId ||
                planningSnapshot.driver.id !== primaryAssignment.driverId) {
                throw new common_1.ConflictException('Planning snapshot không khớp xe hoặc tài xế của chuyến');
            }
            const orderIds = planningSnapshot.orders.map((order) => order.id);
            await this.acquireApplicationLocks(tx, [trip.vehicleId], [primaryAssignment.driverId], orderIds);
            const [currentOrders, currentVehicle, currentDriver, vehicleOverlap, driverOverlap] = await Promise.all([
                tx.order.findMany({
                    where: { id: { in: orderIds } },
                    select: { id: true, version: true, status: true },
                }),
                tx.vehicle.findUnique({
                    where: { id: trip.vehicleId },
                    include: { vehicleTypeRecord: true },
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
                        tripId: { not: id },
                        trip: { status: { in: ACTIVE_TRIP_STATUSES } },
                        startTime: { lt: trip.plannedEndTime },
                        endTime: { gt: trip.plannedStartTime },
                    },
                    select: { tripId: true },
                }),
            ]);
            const expectedOrderVersions = new Map(planningSnapshot.orders.map((order) => [order.id, order.version]));
            if (currentOrders.length !== planningSnapshot.orders.length ||
                currentOrders.some((order) => order.status !== client_1.OrderStatus.ASSIGNED ||
                    expectedOrderVersions.get(order.id) !== order.version) ||
                !currentVehicle ||
                currentVehicle.status !== client_1.VehicleStatus.AVAILABLE ||
                currentVehicle.updatedAt.toISOString() !== planningSnapshot.vehicle.updatedAt ||
                currentVehicle.vehicleTypeRecord.updatedAt.toISOString() !==
                    planningSnapshot.vehicle.vehicleTypeUpdatedAt ||
                !currentDriver ||
                currentDriver.status !== client_1.DriverStatus.AVAILABLE ||
                currentDriver.licenseExpiry <= trip.plannedEndTime ||
                currentDriver.updatedAt.toISOString() !== planningSnapshot.driver.updatedAt) {
                throw new common_1.ConflictException('Đơn hàng, xe hoặc tài xế đã thay đổi sau khi lập kế hoạch');
            }
            if (vehicleOverlap || driverOverlap) {
                throw new common_1.ConflictException('Lịch xe hoặc tài xế đã bị trùng trước khi phát hành chuyến');
            }
            const reservations = await tx.resourceReservation.findMany({
                where: {
                    tripId: id,
                    status: { in: [client_1.ReservationStatus.HELD, client_1.ReservationStatus.ACTIVE] },
                    startsAt: trip.plannedStartTime,
                    endsAt: trip.plannedEndTime,
                },
            });
            const hasVehicleReservation = reservations.some((reservation) => reservation.vehicleId === trip.vehicleId);
            const hasDriverReservation = reservations.some((reservation) => reservation.driverId === primaryAssignment?.driverId);
            if (!hasVehicleReservation || !hasDriverReservation) {
                throw new common_1.ConflictException('Chuyến đi thiếu reservation hợp lệ cho xe hoặc tài xế');
            }
            const loadPlan = await tx.loadPlan.findFirst({
                where: { tripId: id },
                orderBy: { revision: 'desc' },
                include: { steps: { select: { stopTaskId: true, tasks: { select: { id: true } } } } },
            });
            if (!loadPlan || loadPlan.validationStatus !== client_1.LoadValidationStatus.VALID) {
                throw new common_1.ConflictException('Chuyến đi chưa có Load Plan hợp lệ nên không thể phát hành');
            }
            if (loadPlan.validatorVersion === 'spatial-demo-stacking-v1') {
                const currentPolicy = (await this.resolveBranchStackingPolicy(planningSnapshot.companyWide ? null : trip.managingBranchId ?? trip.vehicle.homeBranchId, tx)).policy;
                const geometry = loadPlan.geometrySnapshot;
                const saved = geometry && typeof geometry === 'object' && !Array.isArray(geometry) ? geometry.demoStackingPolicy : null;
                if (!(0, demo_stacking_1.matchesDemoStackingPolicy)(currentPolicy, saved)) {
                    throw new common_1.ConflictException('Cấu hình xếp chồng đã đổi. Hãy kiểm tra lại bố trí trước khi phát hành chuyến');
                }
            }
            const requiredTaskIds = new Set(trip.stops.flatMap((stop) => stop.tasks.map((task) => task.id)));
            const plannedTaskIds = new Set(loadPlan.steps
                .flatMap((step) => [step.stopTaskId, ...(step.tasks ?? []).map(task => task.id)])
                .filter((taskId) => typeof taskId === 'string'));
            if (requiredTaskIds.size === 0 ||
                plannedTaskIds.size !== requiredTaskIds.size ||
                [...requiredTaskIds].some((taskId) => !plannedTaskIds.has(taskId))) {
                throw new common_1.ConflictException('Load Plan không bao phủ đầy đủ các thao tác xếp/dỡ của chuyến');
            }
            const updated = await tx.trip.updateMany({
                where: { id, version: dto.expectedVersion, status: trip.status },
                data: { status: client_1.TripStatus.DISPATCHED, version: { increment: 1 } },
            });
            if (updated.count !== 1) {
                throw new common_1.ConflictException('Chuyến đi đã được thay đổi bởi request khác; hãy tải lại');
            }
            const activatedReservations = await tx.resourceReservation.updateMany({
                where: {
                    tripId: id,
                    status: client_1.ReservationStatus.HELD,
                },
                data: { status: client_1.ReservationStatus.ACTIVE },
            });
            if (activatedReservations.count > 0 && activatedReservations.count !== 2) {
                throw new common_1.ConflictException('Không thể kích hoạt đầy đủ reservation xe và tài xế');
            }
            await this.outbox.enqueue({
                aggregateType: 'Trip',
                aggregateId: id,
                aggregateVersion: dto.expectedVersion + 1,
                eventType: 'TRIP_PUBLISHED',
                payload: {
                    tripId: id,
                    branchId: trip.managingBranchId ?? trip.vehicle.homeBranchId,
                    publishedBy: user.id,
                    loadPlanId: loadPlan.id,
                },
            }, tx);
            return {
                ...trip,
                status: client_1.TripStatus.DISPATCHED,
                version: dto.expectedVersion + 1,
            };
        });
    }
    async getLoadProfile(id, user) {
        const trip = await this.findOne(id, user);
        const retained = await this.prisma.deliveryResult.findFirst({
            where: {
                result: 'RETAINED_ON_VEHICLE',
                package: { status: 'LOADED' },
                deliveryAttempt: { tripStop: { tripId: id } },
            },
            select: { id: true },
        });
        if (retained)
            throw new common_1.ConflictException({
                code: 'LOAD_PLAN_REVIEW_REQUIRED',
                message: 'Có kiện giao chưa thành công còn trên xe. Biểu đồ tải theo kế hoạch cần điều phối lại.',
            });
        let weightG = 0n, volumeMm3 = 0n, maxWeightG = 0n, maxVolumeMm3 = 0n;
        const loadProfile = trip.stops.map((stop, stopIndex) => {
            let deltaG = 0n, deltaMm3 = 0n;
            for (const task of stop.tasks) {
                const pkg = task.allocation?.package ?? task.package;
                if (!pkg)
                    throw new common_1.ConflictException({ code: 'LEGACY_LOAD_REVIEW_REQUIRED', message: 'Phân công cũ chưa có số đo từng kiện; cần đối soát để tính tải, không tự chia tổng dòng' });
                const sign = task.action === 'LOAD' ? 1n : -1n;
                deltaG += sign * BigInt(pkg.weightG);
                deltaMm3 += sign * BigInt(pkg.lengthMm) * BigInt(pkg.widthMm) * BigInt(pkg.heightMm);
            }
            weightG += deltaG;
            volumeMm3 += deltaMm3;
            if (weightG > maxWeightG)
                maxWeightG = weightG;
            if (volumeMm3 > maxVolumeMm3)
                maxVolumeMm3 = volumeMm3;
            const currentWeightKg = Number(weightG) / 1000, currentVolumeM3 = Number(volumeMm3) / 1e9;
            return { stopIndex: stopIndex + 1, stopAddress: stop.address, stopType: stop.stopType, action: stop.stopType === 'PICKUP' ? 'LOAD' : 'UNLOAD', deltaWeightKg: Number(deltaG) / 1000, deltaVolumeM3: Number(deltaMm3) / 1e9, currentWeightKg, currentVolumeM3, weightUtilizationPercent: currentWeightKg / trip.vehicle.payloadCapacityKg * 100, volumeUtilizationPercent: currentVolumeM3 / trip.vehicle.volumeCapacityM3 * 100 };
        });
        const errors = maxWeightG > BigInt(Math.round(trip.vehicle.payloadCapacityKg * 1000)) || maxVolumeMm3 > BigInt(Math.round(trip.vehicle.volumeCapacityM3 * 1e9)) ? ['Tải vượt giới hạn xe'] : [];
        return { isValid: !errors.length, errors, loadProfile, maxWeightKg: Number(maxWeightG) / 1000, maxVolumeM3: Number(maxVolumeMm3) / 1e9 };
    }
    async runOptimization(body, user) {
        const branchId = (0, access_1.requireBranch)(user, 'trips.plan', body.branchId);
        await this.access.tripInputs(user, branchId, body);
        if (new Set(body.orderIds).size !== body.orderIds.length) {
            throw new common_1.BadRequestException("Danh sách orderIds không được chứa ID trùng");
        }
        const vehicle = await this.prisma.vehicle.findUnique({
            where: { id: body.vehicleId },
            include: {
                homeBranch: true,
                homeDepotLocation: { select: vehicle_planning_start_1.VEHICLE_HOME_DEPOT_SELECT },
                endDepotLocation: { select: vehicle_planning_start_1.VEHICLE_HOME_DEPOT_SELECT },
                vehicleTypeRecord: true,
            },
        });
        if (!vehicle) {
            throw new common_1.NotFoundException("Không tìm thấy xe");
        }
        const planningStart = (0, vehicle_planning_start_1.resolveVehiclePlanningStart)(vehicle);
        const endDepot = vehicle.endDepotLocation?.active ? vehicle.endDepotLocation : null;
        const [orders, warehouses] = await Promise.all([
            this.prisma.order.findMany({
                where: { id: { in: body.orderIds }, orderType: 'B2B_TRANSPORT' },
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
                    where: { active: true, type: client_1.LocationType.CENTRAL_WAREHOUSE },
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
            throw new common_1.BadRequestException("Một số đơn hàng tối ưu không tồn tại");
        }
        const orderedOrders = body.orderIds.map((id) => orders.find((order) => order.id === id));
        const planningEpoch = (0, service_day_1.getPlanningEpoch)(orderedOrders.map(order => order.orderedAt), vehicle.homeBranch.timezone);
        const activeZones = this.zonesService
            ? await this.zonesService.findActiveByBranch(vehicle.homeBranchId)
            : [];
        const drivingRestPolicy = await this.manualDrivingRestPolicy(planningEpoch);
        const optimizerOrders = this.buildOptimizerOrders(orderedOrders, planningEpoch, INITIAL_PLANNING_DAYS * 86400, activeZones, vehicle.homeBranch.timezone, warehouses);
        const matrixCoordinates = [
            [planningStart.longitude, planningStart.latitude],
            ...optimizerOrders.flatMap((order) => [
                [order.pickup_location.longitude, order.pickup_location.latitude],
                [
                    order.delivery_location.longitude,
                    order.delivery_location.latitude,
                ],
            ]),
        ];
        const orderLocations = optimizerOrders.flatMap(order => [order.pickup_location, order.delivery_location]);
        if (endDepot && endDepot.id !== planningStart.locationId &&
            !orderLocations.some(location => [location.id, location.source_location_id, location.warehouse_location_id].includes(endDepot.id)) && !matrixCoordinates.some(([longitude, latitude]) => longitude.toFixed(6) === endDepot.longitude.toFixed(6) &&
            latitude.toFixed(6) === endDepot.latitude.toFixed(6))) {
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
                allows_hazmat: (0, vehicle_capabilities_1.vehicleTypeAllowsHazmat)(vehicle.vehicleTypeRecord),
                has_tail_lift: vehicle.vehicleTypeRecord.hasTailLift ?? false,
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
            return_to_depot: vehicle.returnToDepot ?? true,
            ...(endDepot ? { end_depot: {
                    id: `end_depot:${endDepot.id}`,
                    source_location_id: endDepot.id,
                    warehouse_location_id: endDepot.id,
                    name: endDepot.name,
                    latitude: endDepot.latitude,
                    longitude: endDepot.longitude,
                    ...(0, interprovincial_policy_1.extractLocationConstraintFields)(endDepot),
                } } : {}),
            ...(drivingRestPolicy ? { driving_rest_policy: drivingRestPolicy } : {}),
            demo_stacking: await this.resolveManualStackingPolicy(branchId),
            max_time_seconds: 5,
            distance_matrix_meters: matrix.distancesMeters,
            duration_matrix_seconds: matrix.durationsSeconds,
        };
        try {
            const res = await axios_1.default.post(`${this.optimizerUrl}/optimize`, payload, { timeout: 10000 });
            if (res.data?.package_contract_version !== '1')
                throw new Error('Optimizer chưa hỗ trợ hợp đồng Package v1');
            if (!res.data || typeof res.data.job_id !== 'string' || !Array.isArray(res.data.stops)) {
                throw new Error('Optimization Engine trả response sai contract');
            }
            return res.data;
        }
        catch (error) {
            throw new common_1.BadRequestException(error.response?.data?.detail ||
                error.message ||
                "Lỗi khi gọi Optimization Engine");
        }
    }
    async executeAutomaticOptimization(user, dto, persistedJobId, reportProgress) {
        const signal = persistedJobId ? this.jobControl?.getSignal(persistedJobId) : undefined;
        (0, optimization_job_control_service_1.throwIfOptimizationAborted)(signal);
        const requestedBranchId = typeof dto === 'string' ? dto : dto?.branchId;
        const scheduleMode = typeof dto === 'object' ? dto?.scheduleMode : undefined;
        const customStartTimeStr = typeof dto === 'object' ? dto?.customStartTime : undefined;
        const searchBudgetSeconds = typeof dto === 'object' ? dto?.searchBudgetSeconds : undefined;
        const companyWide = typeof dto === 'object' && dto.companyWide === true;
        if (companyWide) {
            (0, access_1.assertCompanyPermission)(user, 'trips.plan');
        }
        const companyBranches = companyWide
            ? await this.prisma.branch.findMany({ where: { active: true }, orderBy: { id: 'asc' } })
            : [];
        if (companyWide && companyBranches.length === 0)
            throw new common_1.NotFoundException('Không có chi nhánh đang hoạt động');
        const anchor = companyBranches.find(item => item.id === requestedBranchId) ?? companyBranches[0];
        const branchId = companyWide ? requestedBranchId ?? anchor.id : (0, branch_scope_1.resolveBranchScope)(user, requestedBranchId);
        if (companyWide && companyBranches.some(item => item.timezone !== anchor.timezone)) {
            throw new common_1.BadRequestException('Các chi nhánh cần cùng múi giờ để tối ưu chung trong một lịch.');
        }
        const branchScope = companyWide ? { in: companyBranches.map(item => item.id) } : branchId;
        const zonesService = this.zonesService;
        const rollingDispatch = typeof dto === 'object' && dto.rollingDispatch === true;
        const reoptimizeRemaining = typeof dto === 'object' && dto.reoptimizeRemaining === true;
        const replacementFrom = new Date(Math.max(Date.now(), Date.parse(customStartTimeStr ?? '') || 0));
        const activeSuffixes = reoptimizeRemaining && persistedJobId
            ? await (0, active_trip_suffix_1.prepareActiveTripSuffixes)(this.prisma, branchScope, user, replacementFrom, this.mapboxService, this.optimizerUrl, signal)
            : { plans: [], unavailableCount: 0 };
        const activeSuffixSummary = {
            plans: activeSuffixes.plans.map(plan => ({ tripNumber: plan.tripNumber, anchorAddress: plan.anchorAddress,
                deliveryStopCount: plan.steps.length, savedDistanceKm: plan.savedDistanceKm })),
            unavailableCount: activeSuffixes.unavailableCount,
        };
        const activeProposalFields = activeSuffixes.plans.length ? { activeTripSuffixes: activeSuffixes.plans } : {};
        const activeResultFields = activeSuffixes.plans.length || activeSuffixes.unavailableCount
            ? { active_trip_suffixes: activeSuffixSummary } : {};
        const activeOnly = (diagnostics = []) => {
            const proposal = {
                branchId, ...(companyWide ? { companyWide: true } : {}), ...activeProposalFields,
                planningEpochIso: replacementFrom.toISOString(), expiresAt: new Date(Date.now() + OPTIMIZATION_PROPOSAL_TTL_MS).toISOString(),
                resources: { orders: [], vehicles: [], drivers: [] },
                result: { job_id: persistedJobId ?? (0, crypto_1.randomUUID)(), status: 'SUCCESS', routes: [], unassigned_orders: [],
                    total_distance_km: 0, total_duration_minutes: 0, total_cost_vnd: 0, diagnostics, ...activeResultFields },
            };
            const candidate = { proposal, signature: (0, optimization_proposal_1.signOptimizationProposal)(proposal, this.optimizationProposalSecret),
                rank: 1, improvementSequence: 1, searchStrategy: 'Sắp lại điểm giao sau điểm đang phục vụ', solverObjective: 0, isBestFound: true };
            return { best: candidate, candidates: [candidate] };
        };
        let replacementTrips = reoptimizeRemaining
            ? await (0, remaining_trip_plans_1.findReplaceableTripPlans)(this.prisma, branchScope, replacementFrom)
            : [];
        const replacementOrderIds = new Set(replacementTrips.flatMap(trip => trip.allocations.map(allocation => allocation.orderItem.orderId)));
        const [branch, availableVehicles, availableDrivers, candidateOrders, workPolicies, activeWarehouses] = await Promise.all([
            anchor ?? this.prisma.branch.findFirst({ where: { id: branchId, active: true } }),
            this.prisma.vehicle.findMany({
                where: {
                    homeBranchId: branchScope,
                    status: 'AVAILABLE',
                    homeDepotLocationId: { not: null },
                },
                include: {
                    homeBranch: true,
                    homeDepotLocation: { select: vehicle_planning_start_1.VEHICLE_HOME_DEPOT_SELECT },
                    endDepotLocation: { select: vehicle_planning_start_1.VEHICLE_HOME_DEPOT_SELECT },
                    vehicleTypeRecord: true,
                },
                orderBy: { plateNumber: 'asc' },
            }),
            this.prisma.driver.findMany({
                where: {
                    homeBranchId: branchScope,
                    status: 'AVAILABLE',
                    licenseExpiry: { gt: new Date() },
                },
                include: {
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
                    branchId: branchScope,
                    orderType: 'B2B_TRANSPORT',
                    ...(reoptimizeRemaining ? {
                        OR: [
                            { status: client_1.OrderStatus.CONFIRMED },
                            { status: client_1.OrderStatus.ASSIGNED, id: { in: [...replacementOrderIds] } },
                        ],
                    } : { status: client_1.OrderStatus.CONFIRMED }),
                },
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
                orderBy: [{ orderedAt: 'asc' }, { id: 'asc' }],
            }),
            this.prisma.workPolicy?.findMany
                ? this.prisma.workPolicy.findMany({
                    where: { jurisdiction: 'VN' },
                    orderBy: [{ effectiveFrom: 'desc' }, { revision: 'desc' }],
                })
                : Promise.resolve([]),
            this.prisma.location?.findMany
                ? this.prisma.location.findMany({
                    where: { active: true, type: client_1.LocationType.CENTRAL_WAREHOUSE },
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
                        operatingWindows: true,
                        handlingSecPerTon: true,
                        handlingSecPerPackage: true,
                        capabilities: true,
                        transferReceivingProfile: true,
                    },
                })
                : Promise.resolve([]),
        ]);
        const lockedTrips = replacementTrips.length ? await this.prisma.trip.findMany({
            where: {
                status: { in: [client_1.TripStatus.DISPATCHED, client_1.TripStatus.IN_PROGRESS] },
                OR: [
                    { vehicleId: { in: availableVehicles.map(vehicle => vehicle.id) } },
                    { assignments: { some: { driverId: { in: availableDrivers.map(driver => driver.id) } } } },
                ],
            },
            select: { vehicleId: true, assignments: { select: { driverId: true } } },
        }) : [];
        const lockedVehicles = new Set(lockedTrips.map(trip => trip.vehicleId));
        const lockedDrivers = new Set(lockedTrips.flatMap(trip => trip.assignments.map(assignment => assignment.driverId)));
        const vehicles = availableVehicles.filter(vehicle => !lockedVehicles.has(vehicle.id));
        const drivers = availableDrivers.filter(driver => !lockedDrivers.has(driver.id));
        const warehouseIds = new Set(activeWarehouses.map(warehouse => warehouse.id));
        let readyOrders = candidateOrders.map(order => {
            if (!replacementOrderIds.has(order.id))
                return order;
            return {
                ...order, status: client_1.OrderStatus.CONFIRMED,
                items: order.items.map(item => ({
                    ...item,
                    packages: item.packages.map(pkg => pkg.status === client_1.PackageStatus.ALLOCATED
                        ? { ...pkg, status: client_1.PackageStatus.READY }
                        : pkg),
                })),
            };
        }).filter(order => {
            if (!this.isOrderEligibleForAutomaticOptimization(order))
                return false;
            if (!rollingDispatch)
                return true;
            const pickup = order.stops.find(stop => stop.type === client_1.StopType.PICKUP);
            const delivery = order.stops.find(stop => stop.type === client_1.StopType.DELIVERY);
            const isWarehouse = (stop) => !!stop &&
                ((stop.locationId !== null && warehouseIds.has(stop.locationId)) ||
                    (!stop.locationId && !!(0, interprovincial_policy_1.findMatchingWarehouseLocation)(stop.latitude, stop.longitude, activeWarehouses)));
            return isWarehouse(pickup) && isWarehouse(delivery);
        });
        if (!rollingDispatch && readyOrders.filter(order => replacementOrderIds.has(order.id)).length !== replacementOrderIds.size) {
            throw new common_1.ConflictException('Đơn của chuyến cần tái tối ưu đã thay đổi. Hãy chạy lại.');
        }
        let orders = readyOrders;
        const savedRollingJob = rollingDispatch && persistedJobId
            ? await this.prisma.optimizationJob.findUnique({ where: { id: persistedJobId }, select: { requestSnapshot: true } })
            : null;
        const savedSnapshot = savedRollingJob?.requestSnapshot;
        let rollingPool;
        let savedRollingCandidates;
        if (savedSnapshot && typeof savedSnapshot === 'object' && !Array.isArray(savedSnapshot) &&
            savedSnapshot.rollingPool && typeof savedSnapshot.rollingPool === 'object' && !Array.isArray(savedSnapshot.rollingPool)) {
            const { readyOrderCount, estimatedOrderCount, candidates } = savedSnapshot.rollingPool;
            if (typeof readyOrderCount !== 'number' || typeof estimatedOrderCount !== 'number' || !Array.isArray(candidates)) {
                throw new common_1.ConflictException('Snapshot ứng viên cuốn chiếu không hợp lệ.');
            }
            savedRollingCandidates = candidates;
            rollingPool = { readyOrderCount, estimatedOrderCount, candidates: [] };
        }
        if (!branch)
            throw new common_1.NotFoundException('Không tìm thấy chi nhánh đang hoạt động');
        if (activeSuffixes.plans.length && (!vehicles.length || !drivers.length || !orders.length))
            return activeOnly();
        if (vehicles.length === 0)
            throw new common_1.BadRequestException('Không có xe khả dụng đã được gán kho đỗ trong chi nhánh');
        if (drivers.length === 0)
            throw new common_1.BadRequestException('Không có tài xế khả dụng trong chi nhánh');
        if (orders.length === 0)
            throw new common_1.BadRequestException(rollingDispatch ? 'Không có đơn chuyển giữa hai kho đã sẵn sàng.' : 'Không có đơn CONFIRMED để tối ưu');
        const effectiveSettings = typeof this.settingsService?.resolveEffectiveSettings === 'function'
            ? await this.settingsService.resolveEffectiveSettings(companyWide ? null : branchId)
            : null;
        const effectiveWorkStartTime = effectiveSettings?.costPenalty.workStartTime ?? branch.workStartTime;
        const effectiveWorkEndTime = effectiveSettings?.costPenalty.workEndTime ?? branch.workEndTime;
        const candidateVehicles = vehicles
            .map((vehicle) => ({
            ...vehicle,
            planningStart: (0, vehicle_planning_start_1.resolveVehiclePlanningStart)(vehicle),
        }));
        const resolvedSearchBudget = searchBudgetSeconds;
        const effectiveMaxTimeSeconds = effectiveSettings?.optimization.maxTimeSeconds ?? 120;
        const planningOrders = rollingDispatch ? orders.slice(0, rolling_dispatch_1.MAX_ROLLING_CANDIDATES) : orders;
        const totalItemCount = planningOrders.reduce((sum, order) => sum +
            order.items.reduce((itemSum, item) => itemSum + Math.max(1, item.packages?.length ?? item.quantity ?? 1), 0), 0);
        const budgetPlan = (0, optimization_budget_1.resolveAutomaticOptimizationBudget)({
            orderCount: planningOrders.length,
            itemCount: totalItemCount,
            physicalVehicleCount: Math.max(1, Math.min(candidateVehicles.length, drivers.length)),
            virtualVehicleCount: candidateVehicles.length * INITIAL_PLANNING_DAYS,
            maxTimeSeconds: effectiveMaxTimeSeconds,
            requestedSearchBudgetSeconds: resolvedSearchBudget,
        });
        const boundedSearchBudgetSeconds = budgetPlan.searchTimeSeconds;
        const preparationMinutes = effectiveSettings?.optimization.dispatchPreparationMinutes ??
            settings_types_1.COMPANY_SETTING_DEFAULTS.optimization.dispatchPreparationMinutes;
        const estimatedSolverSeconds = budgetPlan.estimatedSolverSeconds;
        const routingOverheadSeconds = 60;
        const now = new Date();
        let planningEpoch;
        let effectiveStartTime;
        const hasOvernightDrivers = drivers.some((driver) => Boolean(driver.allowsOvernight));
        const allowOvernightCustomStart = Boolean(customStartTimeStr && hasOvernightDrivers);
        if (customStartTimeStr) {
            const requestedStart = Date.parse(customStartTimeStr);
            if (!Number.isFinite(requestedStart)) {
                throw new common_1.BadRequestException('customStartTime không hợp lệ');
            }
            const earliest = (0, service_day_1.currentDispatchEarliest)(now, preparationMinutes, estimatedSolverSeconds + routingOverheadSeconds);
            try {
                ({ planningEpoch, effectiveStartTime } = (0, service_day_1.resolveCurrentDispatchStart)(new Date(Math.max(requestedStart, earliest.getTime())), branch.timezone, effectiveWorkStartTime, effectiveWorkEndTime, allowOvernightCustomStart));
            }
            catch (error) {
                throw new common_1.BadRequestException(error?.message || 'Không thể lập lịch trong ca');
            }
        }
        else if (scheduleMode === run_automatic_optimization_dto_1.AutomaticDispatchScheduleMode.NEXT_DAY) {
            planningEpoch = (0, service_day_1.getNextDayPlanningEpoch)(orders.map(order => order.orderedAt), branch.timezone, now);
        }
        else if (scheduleMode === run_automatic_optimization_dto_1.AutomaticDispatchScheduleMode.CURRENT_TIME) {
            const earliest = (0, service_day_1.currentDispatchEarliest)(now, preparationMinutes, estimatedSolverSeconds + routingOverheadSeconds);
            try {
                ({ planningEpoch, effectiveStartTime } = (0, service_day_1.resolveCurrentDispatchStart)(earliest, branch.timezone, effectiveWorkStartTime, effectiveWorkEndTime));
            }
            catch (error) {
                throw new common_1.BadRequestException(error?.message || 'Không thể lập lịch trong ca');
            }
        }
        else {
            planningEpoch = (0, service_day_1.getFullServiceDayPlanningEpoch)(orders.map(order => order.orderedAt), branch.timezone, effectiveWorkStartTime, now);
        }
        if (rollingDispatch && replacementTrips.length) {
            const [first] = (0, service_day_1.buildServiceDayWindows)(planningEpoch, branch.timezone, effectiveWorkStartTime, effectiveWorkEndTime, 1, { scheduleMode, effectiveStartTime, allowStartAfterWorkEnd: allowOvernightCustomStart });
            const eligibleOrders = new Set(readyOrders.map(order => order.id));
            const initiallyAssigned = new Set(replacementOrderIds);
            replacementTrips = (0, remaining_trip_plans_1.retainCompleteTripReplacements)(replacementTrips, trip => trip.plannedStartTime >= first.startsAt && trip.plannedStartTime < first.endsAt &&
                trip.allocations.every(allocation => eligibleOrders.has(allocation.orderItem.orderId)));
            replacementOrderIds.clear();
            for (const trip of replacementTrips) {
                for (const allocation of trip.allocations)
                    replacementOrderIds.add(allocation.orderItem.orderId);
            }
            readyOrders = readyOrders.filter(order => !initiallyAssigned.has(order.id) || replacementOrderIds.has(order.id));
            orders = readyOrders;
        }
        const replacementTripIds = replacementTrips.map(trip => trip.id);
        if (rollingPool && savedRollingCandidates && savedSnapshot && typeof savedSnapshot === 'object' && !Array.isArray(savedSnapshot)) {
            const savedTrips = savedSnapshot.replacementTrips ?? [];
            const versions = new Map(replacementTrips.map(({ id, version }) => [id, version]));
            if (!Array.isArray(savedTrips) || savedTrips.length !== versions.size || savedTrips.some(trip => !trip || typeof trip !== 'object' || Array.isArray(trip) ||
                typeof trip.id !== 'string' || !versions.has(trip.id) || versions.get(trip.id) !== trip.version)) {
                throw new common_1.ConflictException('Lịch cần tái tối ưu đã thay đổi. Hãy chạy đợt mới.');
            }
            const byId = new Map(readyOrders.map(order => [order.id, order]));
            orders = savedRollingCandidates.map(row => {
                const entry = row && typeof row === 'object' && !Array.isArray(row) && 'id' in row && 'version' in row ? row : null;
                const order = typeof entry?.id === 'string' ? byId.get(entry.id) : undefined;
                if (!order || order.version !== entry?.version)
                    throw new common_1.ConflictException('Danh sách ứng viên đã thay đổi. Hãy chạy đợt mới.');
                return order;
            });
            rollingPool.candidates = orders.map(({ id, version }) => ({ id, version }));
        }
        if (!orders.length)
            throw new common_1.ConflictException('Ca đã chọn không có đơn chuyển kho đủ điều kiện.');
        const weekStart = (0, interprovincial_policy_1.startOfWeekInTimeZone)(planningEpoch, branch.timezone);
        const historyCutoff = effectiveStartTime ?? planningEpoch;
        const drivingRestPolicy = (0, interprovincial_policy_1.resolveVietnamDrivingRestPolicy)(workPolicies, planningEpoch);
        const restMs = drivingRestPolicy?.enabled
            ? drivingRestPolicy.min_inter_trip_rest_sec * 1000
            : 0;
        const rawPriorDriverAssignments = drivers.length > 0 && this.prisma.driverAssignment?.findMany
            ? await this.prisma.driverAssignment.findMany({
                where: {
                    driverId: { in: drivers.map((driver) => driver.id) },
                    startTime: { lt: historyCutoff },
                    endTime: { gt: new Date(Math.min(weekStart.getTime(), historyCutoff.getTime() - restMs)) },
                    trip: {
                        status: {
                            in: [...ACTIVE_TRIP_STATUSES, client_1.TripStatus.COMPLETED],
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
        const priorWeeklyDrivingSecByDriver = new Map();
        if (Array.isArray(rawPriorDriverAssignments)) {
            const epochMs = historyCutoff.getTime();
            const weekStartMs = weekStart.getTime();
            for (const row of rawPriorDriverAssignments) {
                const addedSec = (0, interprovincial_policy_1.estimateAssignmentDrivingSeconds)(row, weekStartMs, epochMs);
                priorWeeklyDrivingSecByDriver.set(row.driverId, (priorWeeklyDrivingSecByDriver.get(row.driverId) ?? 0) + addedSec);
            }
        }
        const baseVehicles = candidateVehicles.map((vehicle) => {
            const endDepotLoc = vehicle.endDepotLocation && vehicle.endDepotLocation.active
                ? vehicle.endDepotLocation
                : null;
            const allowsHazmat = (0, vehicle_capabilities_1.vehicleTypeAllowsHazmat)(vehicle.vehicleTypeRecord);
            return {
                id: vehicle.id,
                source_vehicle_id: vehicle.id,
                ...(companyWide ? { crew_branch_id: vehicle.homeBranchId } : {}),
                plate_number: vehicle.plateNumber,
                model: vehicle.model,
                vehicle_type: vehicle.vehicleTypeRecord.name,
                length_cm: vehicle.vehicleTypeRecord.lengthCm,
                width_cm: vehicle.vehicleTypeRecord.widthCm,
                height_cm: vehicle.vehicleTypeRecord.heightCm,
                payload_limit_kg: vehicle.vehicleTypeRecord.payloadCapacityKg,
                door_position: 'REAR',
                temperature_mode: vehicle.vehicleTypeRecord.temperatureMode ?? 'DRY',
                ...(allowsHazmat ? { allows_hazmat: true } : {}),
                has_tail_lift: vehicle.vehicleTypeRecord.hasTailLift ?? false,
                toll_factor: Number(vehicle.vehicleTypeRecord.tollFactor ?? 1),
                return_to_depot: vehicle.returnToDepot ?? true,
                ...(endDepotLoc
                    ? {
                        end_depot: {
                            id: `end_depot:${endDepotLoc.id}`,
                            source_location_id: endDepotLoc.id,
                            warehouse_location_id: endDepotLoc.id,
                            name: endDepotLoc.name,
                            latitude: endDepotLoc.latitude,
                            longitude: endDepotLoc.longitude,
                            ...(0, interprovincial_policy_1.extractLocationConstraintFields)(endDepotLoc),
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
                fuel_consumption_liters_per_100_km: Number(vehicle.vehicleTypeRecord.fuelConsumptionLitersPer100Km),
                load_fuel_surcharge_percent_at_full_payload: Number(vehicle.vehicleTypeRecord.loadFuelSurchargePercentAtFullPayload),
                fixed_operating_cost_vnd: Number(vehicle.vehicleTypeRecord.fixedOperatingCostPerTrip),
            };
        });
        const baseDrivers = drivers.map((driver) => {
            const homeProvince = driver.homeProvinceCode ?? driver.homeLocation?.provinceCode ?? null;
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
                status: { in: [client_1.ReservationStatus.HELD, client_1.ReservationStatus.ACTIVE, client_1.ReservationStatus.COMMITTED] },
                ...(reoptimizeRemaining ? { tripId: { notIn: replacementTripIds } } : {}),
                OR: [{ vehicle: { homeBranchId: branchScope } }, { driver: { homeBranchId: branchScope } }],
            } });
        const heldResources = [
            ...existingReservations,
            ...(Array.isArray(rawPriorDriverAssignments) ? rawPriorDriverAssignments : []).map(row => ({
                vehicleId: null, driverId: row.driverId, startsAt: row.startTime, endsAt: row.endTime,
            })),
        ];
        const freePrefixEnd = (id, day, kind, windowEndOverride) => (0, service_day_1.availableBeforeBooking)(day, heldResources.filter(hold => hold[kind] === id), kind === 'driverId' ? restMs : 0, windowEndOverride);
        const demoStacking = effectiveSettings
            ? (0, settings_helpers_1.toResolvedStackingPolicy)(effectiveSettings.stacking)
            : (0, demo_stacking_1.readDemoStackingPolicy)(process.env);
        let searchDeadline;
        let cachedCoreMatrix;
        const runHorizon = async (dayCount, remainingSeconds, useRemainingBudget = false) => {
            let serviceDays;
            try {
                serviceDays = (0, service_day_1.buildServiceDayWindows)(planningEpoch, branch.timezone, effectiveWorkStartTime, effectiveWorkEndTime, dayCount, {
                    scheduleMode,
                    effectiveStartTime,
                    allowStartAfterWorkEnd: allowOvernightCustomStart,
                });
            }
            catch (error) {
                throw new common_1.BadRequestException(error.message || 'Không thể tạo cửa sổ thời gian điều phối');
            }
            const horizonEndsAt = serviceDays[serviceDays.length - 1].endsAt;
            const horizonSeconds = Math.max(dayCount * 86400, serviceDays[serviceDays.length - 1].endSec);
            const activeZones = zonesService
                ? companyWide
                    ? (await Promise.all(companyBranches.map(item => zonesService.findActiveByBranch(item.id)))).flat()
                    : await zonesService.findActiveByBranch(branchId)
                : [];
            const optimizerOrders = this.buildOptimizerOrders(orders, planningEpoch, horizonSeconds, activeZones, branch.timezone, activeWarehouses);
            const departureDays = rollingDispatch ? serviceDays.slice(0, 1) : serviceDays;
            const driverSlots = departureDays.flatMap(day => {
                const slotWeek = (0, interprovincial_policy_1.startOfWeekInTimeZone)(day.startsAt, branch.timezone);
                const calendarWeekIndex = Math.round((slotWeek.getTime() - weekStart.getTime()) / (7 * 86_400_000));
                return baseDrivers.flatMap(driver => {
                    const driverWindowEnd = driver.allows_overnight ? horizonEndsAt : undefined;
                    const availableEndSec = freePrefixEnd(driver.source_driver_id, day, 'driverId', driverWindowEnd);
                    if (availableEndSec <= day.startSec)
                        return [];
                    return [{
                            ...driver,
                            id: `${driver.source_driver_id}::day:${day.serviceDayIndex}`,
                            service_day_index: day.serviceDayIndex,
                            calendar_week_index: calendarWeekIndex,
                            available_end_sec: availableEndSec,
                            initial_weekly_driving_sec: calendarWeekIndex === 0
                                ? priorWeeklyDrivingSecByDriver.get(driver.source_driver_id) ?? 0
                                : 0,
                        }];
                });
            });
            const resolvedLatePenaltyVnd = effectiveSettings?.costPenalty.lateDeliveryPenaltyValue ??
                (0, settings_helpers_1.extractFixedLatePenaltyVnd)(branch.lateDeliveryPenaltyMode, branch.lateDeliveryPenaltyValue, 0);
            const snapshot = {
                vehicles: departureDays.flatMap(day => {
                    const dayDriverSlots = driverSlots.filter(slot => slot.service_day_index === day.serviceDayIndex);
                    return baseVehicles.flatMap(vehicle => {
                        const vehicleDayEndSec = freePrefixEnd(vehicle.source_vehicle_id, day, 'vehicleId');
                        const returnsToStart = vehicle.end_depot
                            ? vehicle.end_depot.source_location_id === vehicle.depot.source_location_id
                            : vehicle.return_to_depot;
                        if (vehicleDayEndSec < day.endSec && !returnsToStart)
                            return [];
                        const compatibleDrivers = dayDriverSlots.filter(driver => (0, interprovincial_policy_1.isDriverCompatibleWithVehicleSlot)({ driver, vehicle }));
                        const maxCompatibleDriverEndSec = compatibleDrivers.reduce((best, driver) => Math.max(best, driver.available_end_sec), 0);
                        const canExtendOvernight = maxCompatibleDriverEndSec > day.endSec && vehicleDayEndSec >= day.endSec;
                        const vehicleMaxEndSec = canExtendOvernight
                            ? freePrefixEnd(vehicle.source_vehicle_id, day, 'vehicleId', horizonEndsAt)
                            : vehicleDayEndSec;
                        const availableEndSec = Math.min(vehicleMaxEndSec, maxCompatibleDriverEndSec);
                        if (availableEndSec <= day.startSec)
                            return [];
                        return [{
                                ...vehicle,
                                id: `${vehicle.source_vehicle_id}::day:${day.serviceDayIndex}`,
                                service_day_index: day.serviceDayIndex,
                                available_start_sec: day.startSec,
                                available_end_sec: availableEndSec,
                            }];
                    });
                }),
                drivers: driverSlots,
                calendar_work_minutes_by_day: Object.fromEntries(serviceDays.map(day => [
                    day.serviceDayIndex, Math.max(0, (day.endSec - day.startSec) / 60),
                ])),
                orders: optimizerOrders,
                policy: {
                    fuel_price_per_liter_vnd: effectiveSettings?.costPenalty.fuelPricePerLiter ?? Number(branch.fuelPricePerLiter),
                    monthly_working_minutes: effectiveSettings?.costPenalty.monthlyWorkingMinutes ?? branch.monthlyWorkingMinutes,
                    cargo_detour_fixed_vnd_per_km: settings_types_1.DEFAULT_CARGO_DETOUR_FIXED_VND_PER_KM,
                    cargo_detour_value_rate_per_km: settings_types_1.DEFAULT_CARGO_DETOUR_VALUE_RATE_PER_KM,
                    unassigned_order_penalty_vnd: settings_types_1.DEFAULT_UNASSIGNED_ORDER_PENALTY_VND,
                    delivery_grace_days: effectiveSettings?.costPenalty.deliveryGraceDays ?? branch.deliveryGraceDays,
                    late_delivery_penalty_mode: (0, settings_types_1.resolveLatePenaltyModeFromVnd)(resolvedLatePenaltyVnd),
                    late_delivery_penalty_value: resolvedLatePenaltyVnd,
                    enforce_weight_balance: effectiveSettings?.optimization.enforceWeightBalance ?? false,
                    weight_balance_penalty_vnd_per_percent: 0,
                    max_lateral_imbalance_percent: effectiveSettings?.optimization.maxLateralImbalancePercent ?? null,
                    max_longitudinal_imbalance_percent: effectiveSettings?.optimization.maxLongitudinalImbalancePercent ?? null,
                    ...(drivingRestPolicy ? { driving_rest_policy: drivingRestPolicy } : {}),
                },
                planning_epoch_iso: planningEpoch.toISOString(),
                max_time_seconds: remainingSeconds,
                ...(effectiveSettings?.optimization.hybridSeedCount
                    ? { hybrid_seed_count: effectiveSettings.optimization.hybridSeedCount }
                    : {}),
                ...(useRemainingBudget
                    ? { search_time_seconds: remainingSeconds }
                    : boundedSearchBudgetSeconds !== undefined
                        ? { search_time_seconds: Math.min(remainingSeconds, boundedSearchBudgetSeconds) }
                        : {}),
            };
            if (!snapshot.vehicles.length || !snapshot.drivers.length)
                return null;
            if (rollingDispatch) {
                const firstDayEnd = departureDays[0].endSec;
                if (!rollingPool) {
                    const effectiveRollingSearchSec = boundedSearchBudgetSeconds ?? (0, settings_types_1.deriveSearchBudgetSeconds)(effectiveMaxTimeSeconds);
                    const rollingMaxPackages = Math.min(4_000, Math.max(600, Math.floor(effectiveRollingSearchSec * 17)));
                    const sizing = (0, rolling_dispatch_1.sizeRollingDispatch)(optimizerOrders, snapshot.vehicles, snapshot.drivers, replacementOrderIds, {
                        maxPackages: rollingMaxPackages,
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
                    });
                    const selected = new Set(sizing.orderIds);
                    if ([...replacementOrderIds].some(id => !selected.has(id))) {
                        throw new common_1.ConflictException('Ca hoặc giới hạn dữ liệu không đủ để xếp lại toàn bộ đơn đã có lịch. Lịch hiện hành vẫn có hiệu lực.');
                    }
                    orders = orders.filter(order => selected.has(order.id));
                    if (!orders.length) {
                        throw new common_1.ConflictException(sizing.estimatedOrderCount === 0
                            ? 'Ca đã chọn không có cặp xe và tài xế tương thích còn giờ làm việc.'
                            : 'Đơn đầu vượt giới hạn dữ liệu của một đợt cuốn chiếu. Hãy kiểm tra số kiện và điểm đường.');
                    }
                    rollingPool = {
                        readyOrderCount: readyOrders.length,
                        estimatedOrderCount: sizing.estimatedOrderCount,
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
                snapshot.orders = snapshot.orders.filter(order => selection.has(order.source_order_id ?? order.id))
                    .map(order => ({ ...order, pickup_window_end_sec: Math.min(order.pickup_window_end_sec, firstDayEnd) }));
            }
            if (!demoStacking)
                snapshot.orders = (0, optimizer_payload_1.splitOversizedOrdersAcrossFleet)(snapshot.orders, baseVehicles);
            if (rollingDispatch && !useRemainingBudget) {
                snapshot.search_time_seconds = (0, optimization_budget_1.resolveAutomaticOptimizationBudget)({
                    orderCount: orders.length,
                    itemCount: snapshot.orders.reduce((sum, order) => sum + order.items.length, 0),
                    physicalVehicleCount: Math.min(snapshot.vehicles.length, snapshot.drivers.length),
                    virtualVehicleCount: snapshot.vehicles.length,
                    maxTimeSeconds: effectiveMaxTimeSeconds,
                    requestedSearchBudgetSeconds: resolvedSearchBudget,
                }).searchTimeSeconds;
            }
            const vehicleCount = snapshot.vehicles.length;
            const orderCount = orders.length;
            const routingProvider = this.mapboxService.routingSource?.provider;
            const progressDetails = {
                orderCount,
                packageCount: snapshot.orders.reduce((total, order) => total + order.items.length, 0),
                physicalVehicleCount: candidateVehicles.length,
                driverCount: drivers.length,
                serviceSlotCount: vehicleCount,
                ...(routingProvider ? { routingProvider } : {}),
                ...(snapshot.search_time_seconds !== undefined ? { searchBudgetSeconds: snapshot.search_time_seconds } : {}),
                maxSolverSeconds: snapshot.max_time_seconds,
            };
            await reportProgress?.({
                stage: 'BUILDING_MATRIX',
                details: progressDetails,
            });
            const coordinates = [];
            const coordinateIndexes = new Map();
            const addCoordinate = (longitude, latitude) => {
                const key = JSON.stringify([longitude, latitude]);
                const existing = coordinateIndexes.get(key);
                if (existing !== undefined)
                    return existing;
                const index = coordinates.length;
                coordinates.push([longitude, latitude]);
                coordinateIndexes.set(key, index);
                return index;
            };
            const knownLocationKeys = new Set();
            const indexes = snapshot.vehicles.map(({ depot }) => {
                knownLocationKeys.add(depot.id);
                if (depot.source_location_id)
                    knownLocationKeys.add(depot.source_location_id);
                if (depot.warehouse_location_id) {
                    knownLocationKeys.add(String(depot.warehouse_location_id));
                }
                return addCoordinate(depot.longitude, depot.latitude);
            });
            for (const order of snapshot.orders) {
                for (const point of [order.pickup_location, order.delivery_location]) {
                    knownLocationKeys.add(point.id);
                    if (point.source_location_id)
                        knownLocationKeys.add(point.source_location_id);
                    if (point.warehouse_location_id)
                        knownLocationKeys.add(point.warehouse_location_id);
                    indexes.push(addCoordinate(point.longitude, point.latitude));
                }
            }
            const knownRoundedCoords = new Set(coordinates.map(([lng, lat]) => `${lat.toFixed(6)}:${lng.toFixed(6)}`));
            const extraEndKeys = new Set();
            for (const vehicle of snapshot.vehicles) {
                const endDepot = vehicle.end_depot;
                if (!endDepot)
                    continue;
                const endKey = endDepot.warehouse_location_id ??
                    endDepot.source_location_id ??
                    endDepot.id;
                const coordKey = `${endDepot.latitude.toFixed(6)}:${endDepot.longitude.toFixed(6)}`;
                if (!knownLocationKeys.has(endDepot.id) &&
                    !knownLocationKeys.has(endKey) &&
                    !knownRoundedCoords.has(coordKey) &&
                    !extraEndKeys.has(endKey)) {
                    extraEndKeys.add(endKey);
                    knownLocationKeys.add(endKey);
                    knownRoundedCoords.add(coordKey);
                    indexes.push(addCoordinate(endDepot.longitude, endDepot.latitude));
                }
            }
            const coreKey = JSON.stringify(coordinates);
            const matrixOptions = signal ? { signal } : undefined;
            if (cachedCoreMatrix?.key !== coreKey) {
                (0, optimization_job_control_service_1.throwIfOptimizationAborted)(signal);
                const matrix = await this.mapboxService.getRoadMatrix(coordinates.slice(), matrixOptions);
                cachedCoreMatrix = { key: coreKey, matrix, queriedAt: new Date() };
            }
            const { matrix, queriedAt: matrixQueriedAt } = cachedCoreMatrix;
            const payload = {
                job_id: persistedJobId ?? `request-${(0, crypto_1.randomUUID)()}`,
                vehicles: snapshot.vehicles,
                drivers: snapshot.drivers,
                calendar_work_minutes_by_day: snapshot.calendar_work_minutes_by_day,
                orders: snapshot.orders,
                policy: snapshot.policy,
                demo_stacking: demoStacking,
                ...(rollingDispatch ? { rolling_next_dispatch_sec: serviceDays[1].startSec } : {}),
                ...(rollingDispatch && replacementOrderIds.size
                    ? { rolling_required_order_ids: [...replacementOrderIds] }
                    : {}),
                max_time_seconds: snapshot.max_time_seconds,
                ...(snapshot.hybrid_seed_count !== undefined ? { hybrid_seed_count: snapshot.hybrid_seed_count } : {}),
                ...(snapshot.search_time_seconds !== undefined
                    ? { search_time_seconds: snapshot.search_time_seconds }
                    : {}),
                distance_matrix_meters: matrix.distancesMeters,
                duration_matrix_seconds: matrix.durationsSeconds,
                ...(indexes.length === coordinates.length ? {} : { matrix_node_indexes: indexes }),
            };
            if (persistedJobId) {
                const requestSnapshot = {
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
                    optimizerPayload: {
                        ...payload,
                        distance_matrix_meters: undefined,
                        duration_matrix_seconds: undefined,
                        matrixSummary: {
                            uniqueCoordinateCount: matrix.distancesMeters.length,
                            expandedNodeCount: indexes.length,
                        },
                    },
                };
                await this.prisma.optimizationJob.update({
                    where: { id: persistedJobId },
                    data: {
                        policyVersion: effectiveSettings?.policyVersion ?? null,
                        requestSnapshot: requestSnapshot,
                        ...(!rollingDispatch ? { requestHash: (0, crypto_1.createHash)('sha256').update(JSON.stringify(requestSnapshot)).digest('hex') } : {}),
                    },
                });
            }
            await reportProgress?.({
                stage: 'SEARCHING_SOLUTIONS',
                details: progressDetails,
            });
            (0, optimization_job_control_service_1.throwIfOptimizationAborted)(signal);
            let rankedResults;
            searchDeadline ??= Date.now() + effectiveMaxTimeSeconds * 1000;
            try {
                const response = await axios_1.default.post(`${this.optimizerUrl}/optimize-fleet/candidates`, payload, {
                    timeout: Math.max(120000, (Math.max(snapshot.max_time_seconds, snapshot.search_time_seconds ?? budgetPlan.estimatedSolverSeconds) +
                        (orders.length >= 50 ? 240 : 120)) *
                        1000),
                    ...(signal ? { signal } : {}),
                });
                (0, optimizer_contract_1.assertFleetOptimizationBatchResult)(response.data, rollingDispatch);
                if (!response.data.candidates.length) {
                    return { timedOut: response.data.no_plan_status === 'TIMEOUT' };
                }
                rankedResults = response.data.candidates;
                if (rankedResults.some(candidate => candidate.result.package_contract_version !== '1')) {
                    throw new optimization_job_control_service_1.OptimizerCompatibilityException();
                }
            }
            catch (error) {
                if ((0, optimization_job_control_service_1.isOptimizationAbortError)(error, signal)) {
                    throw new optimization_job_control_service_1.OptimizationCancelledError();
                }
                if (error instanceof optimization_job_control_service_1.OptimizerCompatibilityException)
                    throw error;
                const detail = error.response?.data?.detail;
                if (error.response?.status === 422 && Array.isArray(detail) &&
                    detail.some(issue => issue?.type === 'extra_forbidden' &&
                        Array.isArray(issue.loc) &&
                        ['crew_branch_id', 'matrix_node_indexes', 'rolling_next_dispatch_sec', 'rolling_required_order_ids'].includes(issue.loc.at(-1)))) {
                    throw new optimization_job_control_service_1.OptimizerCompatibilityException();
                }
                const detailMsg = Array.isArray(detail)
                    ? detail.map((d) => `${d.loc?.join('.')}: ${d.msg}`).join('; ')
                    : typeof detail === 'string'
                        ? detail
                        : null;
                const message = detailMsg ||
                    error.response?.data?.message ||
                    error.message ||
                    'Không thể nhận chuỗi nghiệm từ Optimization Engine';
                const isHttpTimeout = error?.code === 'ECONNABORTED' ||
                    error?.code === 'ETIMEDOUT' ||
                    error?.response?.status === 504 ||
                    /timeout of \d+ms exceeded/i.test(String(error?.message ?? ''));
                if (isHttpTimeout) {
                    throw new common_1.GatewayTimeoutException(message);
                }
                throw new common_1.ServiceUnavailableException(message);
            }
            return { rankedResults, snapshot, progressDetails };
        };
        const preparationDeadline = Date.now() + effectiveMaxTimeSeconds * 1000;
        let dayCount = INITIAL_PLANNING_DAYS;
        let attempt = await runHorizon(dayCount, effectiveMaxTimeSeconds);
        if (rollingDispatch && (!attempt || 'timedOut' in attempt)) {
            if (activeSuffixes.plans.length)
                return activeOnly(['Chưa tìm được phương án giao đủ cho các đơn chuyển kho trong ca đã chọn.']);
            if (attempt?.timedOut)
                throw new common_1.GatewayTimeoutException('Hết thời gian kiểm chứng phương án trong ca đã chọn.');
            if (replacementOrderIds.size) {
                throw new common_1.ConflictException('Chưa tìm được lịch đủ đơn đã có lịch trong ca đã chọn. Lịch hiện hành vẫn có hiệu lực.');
            }
            throw new common_1.ConflictException('Chưa tìm được lịch khả thi cho các đơn chuyển kho trong ca đã chọn.');
        }
        let retriedTimedOutHorizon = false;
        while (!attempt || 'timedOut' in attempt) {
            const remainingSeconds = Math.floor(((searchDeadline ?? preparationDeadline) - Date.now()) / 1000);
            const timedOutCompanyBatch = companyWide && orders.length >= 50 && attempt?.timedOut === true;
            if (remainingSeconds < 2 ||
                (timedOutCompanyBatch && (retriedTimedOutHorizon || !budgetPlan.canRetryOnRemainingBudget))) {
                if (activeSuffixes.plans.length)
                    return activeOnly(['Chưa tìm được phương án giao đủ cho các đơn chờ trong thời gian tìm kiếm.']);
                throw new common_1.GatewayTimeoutException('Chưa tìm được lịch giao đủ toàn bộ đơn và kiện trong thời gian tìm kiếm.');
            }
            if (timedOutCompanyBatch) {
                retriedTimedOutHorizon = true;
                attempt = await runHorizon(dayCount, remainingSeconds, true);
            }
            else {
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
        const expiresAt = new Date(Date.now() + OPTIMIZATION_PROPOSAL_TTL_MS).toISOString();
        const routeDetailsCache = new Map();
        const cloneRouteGeometry = (geometry) => {
            if (!geometry || typeof geometry !== 'object') {
                return geometry;
            }
            const record = geometry;
            return {
                ...record,
                ...(Array.isArray(record.coordinates)
                    ? {
                        coordinates: record.coordinates.map((pt) => Array.isArray(pt) ? [...pt] : pt),
                    }
                    : {}),
                ...(Array.isArray(record.waypoint_indices)
                    ? {
                        waypoint_indices: [...record.waypoint_indices],
                    }
                    : {}),
            };
        };
        const getDeduplicatedRoute = async (routeCoordinates) => {
            (0, optimization_job_control_service_1.throwIfOptimizationAborted)(signal);
            const cacheKey = routeCoordinates
                .map(([lng, lat]) => `${lng.toFixed(6)},${lat.toFixed(6)}`)
                .join(';');
            let pending = routeDetailsCache.get(cacheKey);
            if (!pending) {
                pending = (signal
                    ? this.mapboxService.getRoute(routeCoordinates, { signal })
                    : this.mapboxService.getRoute(routeCoordinates)).catch((err) => {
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
        const candidates = [];
        for (const candidate of rankedResults) {
            const result = { ...candidate.result };
            const deferred = new Set(result.unassigned_orders.map(order => order.order_id));
            const scheduledOrders = rollingPool ? orders.filter(order => !deferred.has(order.id)) : orders;
            const scheduledIds = new Set(scheduledOrders.map(order => order.id));
            if ([...replacementOrderIds].some(id => !scheduledIds.has(id))) {
                throw new common_1.ServiceUnavailableException('Optimizer chưa bố trí đủ đơn của các chuyến cần thay.');
            }
            if (rollingPool && (deferred.size !== result.unassigned_orders.length ||
                scheduledOrders.length + deferred.size !== orders.length || !scheduledOrders.length)) {
                throw new common_1.ServiceUnavailableException('Optimizer trả danh sách đơn chờ không khớp với tập ứng viên.');
            }
            const pendingPickup = new Map(scheduledOrders.flatMap(order => order.items.flatMap(item => item.packages.filter(pkg => !rollingPool || pkg.status === client_1.PackageStatus.READY)
                .map(pkg => [pkg.id, order.id]))));
            const pendingDelivery = new Map(pendingPickup);
            const inboundTransferAllocs = new Set((result.transfer_handoffs ?? []).map(h => h.inbound_allocation_id));
            const outboundTransferAllocs = new Set((result.transfer_handoffs ?? []).map(h => h.outbound_allocation_id));
            const pendingHubDrop = new Map();
            const pendingHubLoad = new Map();
            for (const h of result.transfer_handoffs ?? []) {
                if (!scheduledIds.has(h.order_id)) {
                    throw new common_1.ServiceUnavailableException('Optimizer trả trung chuyển cho đơn ngoài tập đã xếp.');
                }
                for (const pkgId of h.package_ids) {
                    if (pendingPickup.get(pkgId) !== h.order_id || pendingHubDrop.has(pkgId)) {
                        throw new common_1.ServiceUnavailableException('Optimizer trả kiện trung chuyển không hợp lệ.');
                    }
                    pendingHubDrop.set(pkgId, h.order_id);
                    pendingHubLoad.set(pkgId, h.order_id);
                }
            }
            for (const route of result.routes) {
                for (const stop of route.stops) {
                    if (rollingPool && (!scheduledIds.has(stop.order_id) || route.service_day_index !== 0)) {
                        throw new common_1.ServiceUnavailableException('Optimizer trả đơn hoặc ca nằm ngoài phương án chuyển kho.');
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
                        if (pending.get(id) !== stop.order_id)
                            throw new common_1.ServiceUnavailableException('Optimizer trả kiện trùng hoặc sai đơn.');
                        pending.delete(id);
                    }
                }
            }
            if (pendingPickup.size || pendingDelivery.size || pendingHubDrop.size || pendingHubLoad.size) {
                throw new common_1.ServiceUnavailableException('Optimizer trả phương án chưa đủ kiện.');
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
            await Promise.all(result.routes.map(async (route) => {
                const vehicle = snapshot.vehicles.find((item) => item.id === route.route_id);
                if (!vehicle)
                    throw new Error(`Optimizer trả route_id lạ: ${route.route_id}`);
                const lastStop = route.stops[route.stops.length - 1];
                const routeEnd = route.end_location !== undefined
                    ? route.end_location
                    : vehicle.return_to_depot === false
                        ? null
                        : vehicle.depot;
                const shouldAppendEnd = Boolean(routeEnd) &&
                    (!lastStop ||
                        Math.abs(routeEnd.latitude - lastStop.latitude) > 1e-6 ||
                        Math.abs(routeEnd.longitude - lastStop.longitude) > 1e-6);
                const routeCoordinates = [
                    [vehicle.depot.longitude, vehicle.depot.latitude],
                    ...route.stops.map((stop) => [stop.longitude, stop.latitude]),
                    ...(shouldAppendEnd
                        ? [[routeEnd.longitude, routeEnd.latitude]]
                        : []),
                ];
                const routeDetails = await getDeduplicatedRoute(routeCoordinates);
                if (companyWide) {
                    const physicalVehicle = candidateVehicles.find(item => item.id === route.vehicle_id);
                    if (!physicalVehicle)
                        throw new common_1.ServiceUnavailableException('Optimizer trả xe ngoài danh sách ứng viên');
                    route.managing_branch_id = physicalVehicle.homeBranchId;
                }
                route.depot = vehicle.depot;
                route.route_geometry = routeDetails.geometry;
            }));
            const proposal = {
                branchId,
                ...(companyWide ? { companyWide: true } : {}),
                ...(replacementTrips.length ? {
                    replacementTrips: replacementTrips.map(({ id, version }) => ({ id, version })),
                } : {}),
                planningEpochIso: planningEpoch.toISOString(),
                scheduleMode: scheduleMode ?? undefined,
                expiresAt,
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
                signature: (0, optimization_proposal_1.signOptimizationProposal)(proposal, this.optimizationProposalSecret),
                rank: candidate.rank,
                searchStrategy: candidate.search_strategy,
                solverObjective: candidate.solver_objective,
                isBestFound: candidate.is_best_found,
            });
        }
        return {
            best: candidates[0],
            candidates,
        };
    }
    async applyAutomaticOptimization(dto, user, sourceJobId, sourceCandidateNumber) {
        try {
            (0, optimization_proposal_1.assertOptimizationProposal)(dto.proposal);
        }
        catch (error) {
            throw new common_1.BadRequestException(error.message || 'Proposal tối ưu không hợp lệ');
        }
        const proposal = dto.proposal;
        if ((proposal.replacementTrips?.length || proposal.activeTripSuffixes?.length) && !sourceJobId) {
            throw new common_1.BadRequestException('Hãy áp dụng phương án tái tối ưu từ job đã lưu.');
        }
        const companyWide = proposal.companyWide === true;
        if (companyWide) {
            (0, access_1.assertCompanyPermission)(user, 'trips.plan');
            if (!sourceJobId)
                throw new common_1.BadRequestException('Hãy áp dụng phương án toàn công ty từ job đã lưu');
        }
        const branchId = (0, branch_scope_1.resolveBranchScope)(user, proposal.branchId);
        if (branchId !== proposal.branchId) {
            throw new common_1.ForbiddenException('Không có quyền áp dụng kế hoạch ngoài chi nhánh');
        }
        if (!(0, optimization_proposal_1.verifyOptimizationProposalSignature)(proposal, dto.signature, this.optimizationProposalSecret)) {
            throw new common_1.ForbiddenException('Kết quả tối ưu đã bị thay đổi hoặc chữ ký không hợp lệ');
        }
        if (Date.parse(proposal.expiresAt) <= Date.now()) {
            throw new common_1.ConflictException('Kết quả tối ưu đã hết hạn; hãy chạy tối ưu lại');
        }
        if (proposal.result.status !== 'SUCCESS' || proposal.result.unassigned_orders.length > 0) {
            throw new common_1.BadRequestException(`Không thể áp dụng kết quả ở trạng thái [${proposal.result.status}]`);
        }
        if (!proposal.result.routes.length && !proposal.activeTripSuffixes?.length) {
            throw new common_1.BadRequestException('Kết quả tối ưu không có tuyến nào để áp dụng');
        }
        const orderIds = Array.from(new Set(proposal.result.routes.flatMap((route) => route.stops.map((stop) => stop.order_id))));
        const vehicleIds = Array.from(new Set(proposal.result.routes.map((route) => route.vehicle_id)));
        const driverIds = Array.from(new Set(proposal.result.routes
            .map((route) => route.driver_id)
            .filter(Boolean)));
        if (proposal.result.routes.length && (orderIds.length === 0 ||
            driverIds.length === 0 ||
            vehicleIds.length === 0 ||
            proposal.result.routes.some((route) => !route.driver_id))) {
            throw new common_1.BadRequestException('Mỗi tuyến phải có xe, tài xế và ít nhất một đơn hàng');
        }
        const preparationMinutes = proposal.scheduleMode === run_automatic_optimization_dto_1.AutomaticDispatchScheduleMode.CURRENT_TIME
            ? (typeof this.settingsService?.resolveEffectiveSettings === 'function'
                ? (await this.settingsService.resolveEffectiveSettings(companyWide ? null : branchId))?.optimization
                    .dispatchPreparationMinutes
                : undefined) ?? settings_types_1.COMPANY_SETTING_DEFAULTS.optimization.dispatchPreparationMinutes
            : undefined;
        const applied = await this.prisma.$transaction(async (tx) => {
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
                    throw new common_1.ConflictException('Optimization job đang được áp dụng, đã áp dụng hoặc không còn hợp lệ');
                }
            }
            if (proposal.replacementTrips?.length) {
                const replacementScope = companyWide
                    ? { in: (await tx.branch.findMany({ where: { active: true }, select: { id: true } })).map(branch => branch.id) }
                    : branchId;
                await this.releaseReplacedTripPlans(tx, proposal, replacementScope, orderIds, vehicleIds, driverIds, user, sourceJobId);
            }
            else {
                await this.acquireApplicationLocks(tx, vehicleIds, driverIds, orderIds);
            }
            let pendingActiveTripCount = 0;
            let skippedActiveTripCount = 0;
            if (sourceJobId && proposal.activeTripSuffixes?.length) {
                const activeScope = companyWide
                    ? { in: (await tx.branch.findMany({ where: { active: true }, select: { id: true } })).map(branch => branch.id) }
                    : branchId;
                for (const plan of proposal.activeTripSuffixes ?? []) {
                    if (await (0, active_trip_suffix_1.approveActiveTripSuffix)(tx, plan, activeScope, user, sourceJobId)) {
                        pendingActiveTripCount++;
                    }
                    else {
                        skippedActiveTripCount++;
                    }
                }
                if (!pendingActiveTripCount && !proposal.result.routes.length) {
                    throw new common_1.ConflictException('Điểm đang phục vụ đã thay đổi. Hãy chạy tối ưu lại.');
                }
            }
            if (orderIds.length) {
                await tx.$queryRaw(client_1.Prisma.sql `SELECT id FROM orders WHERE id IN (${client_1.Prisma.join(orderIds)}) ORDER BY id FOR UPDATE`);
            }
            for (const route of proposal.result.routes) {
                await this.access.tripInputs(user, branchId, {
                    vehicleId: route.vehicle_id,
                    driverId: route.driver_id || undefined,
                    orderIds: [...new Set(route.stops.map(stop => stop.order_id))],
                    orderedStopIds: route.stops
                        .filter(stop => !stop.hub_location_id)
                        .map(stop => stop.order_stop_id),
                    hubLocationIds: route.stops
                        .map(stop => stop.hub_location_id)
                        .filter((id) => Boolean(id)),
                }, tx, companyWide);
            }
            const [orders, vehicles, drivers, warehouses] = await Promise.all([
                tx.order.findMany({
                    where: { id: { in: orderIds }, ...(companyWide ? {} : { branchId }) },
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
                        packages: true,
                    },
                }),
                tx.vehicle.findMany({
                    where: { id: { in: vehicleIds }, ...(companyWide ? {} : { homeBranchId: branchId }) },
                    include: { vehicleTypeRecord: true },
                }),
                tx.driver.findMany({
                    where: { id: { in: driverIds }, ...(companyWide ? {} : { homeBranchId: branchId }) },
                }),
                tx.location?.findMany
                    ? tx.location.findMany({
                        where: { active: true, type: client_1.LocationType.CENTRAL_WAREHOUSE },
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
                            operatingWindows: true,
                            handlingSecPerTon: true,
                            handlingSecPerPackage: true,
                            transferReceivingProfile: true,
                        },
                    })
                    : Promise.resolve([]),
            ]);
            this.assertProposalResourcesCurrent(proposal, orders, vehicles, drivers);
            const plannedTrips = this.buildPlannedAutomaticTrips(proposal, orders, vehicles, drivers, warehouses);
            const packageIdByCargoUnit = await this.ensurePhysicalPackageMapping(tx, orders);
            const transferredPkgIds = new Set((proposal.result.transfer_handoffs ?? []).flatMap((h) => h.package_ids.map((cid) => packageIdByCargoUnit.get(cid) ?? cid)));
            const seenPackageLegs = new Map();
            const packageIds = [];
            for (const trip of plannedTrips) {
                for (const cargoUnitId of trip.cargoUnitIds) {
                    const packageId = packageIdByCargoUnit.get(cargoUnitId);
                    if (!packageId) {
                        throw new common_1.ConflictException(`Không ánh xạ được kiện [${cargoUnitId}] sang Package vật lý`);
                    }
                    const leg = trip.legByCargoUnitId?.[cargoUnitId] ?? 1;
                    const seenLegs = seenPackageLegs.get(packageId) ?? new Set();
                    if (seenLegs.has(leg) || (!transferredPkgIds.has(packageId) && seenLegs.size >= 1)) {
                        throw new common_1.ConflictException('Một Package vật lý bị phân công trùng chặng trong phương án');
                    }
                    seenLegs.add(leg);
                    seenPackageLegs.set(packageId, seenLegs);
                    packageIds.push(packageId);
                }
            }
            const uniquePackageIds = [...new Set(packageIds)];
            await this.assertPackagesNotOnActiveTrip(tx, uniquePackageIds);
            for (const trip of plannedTrips) {
                await this.assertNoResourceOverlap(tx, trip);
            }
            if (preparationMinutes !== undefined) {
                const earliest = (0, service_day_1.currentDispatchEarliest)(new Date(), preparationMinutes);
                if (plannedTrips.some(trip => trip.plannedStartTime < earliest)) {
                    const departure = new Intl.DateTimeFormat('vi-VN', {
                        timeZone: 'Asia/Ho_Chi_Minh',
                        dateStyle: 'short',
                        timeStyle: 'short',
                    }).format(earliest);
                    throw new common_1.ConflictException(`Lịch cần đủ thời gian chuẩn bị. Giờ xuất phát sớm nhất là ${departure} (giờ Việt Nam). Hãy chạy tối ưu lại.`);
                }
            }
            const managingBranchByVehicle = new Map(vehicles.map(vehicle => [vehicle.id, vehicle.homeBranchId]));
            const tripNumbers = await this.allocateTripNumbers(tx, plannedTrips.length);
            const createdTrips = [];
            for (let index = 0; index < plannedTrips.length; index++) {
                const managingBranchId = companyWide ? managingBranchByVehicle.get(plannedTrips[index].vehicleId) : branchId;
                if (!managingBranchId)
                    throw new common_1.ConflictException('Thiếu chi nhánh quản lý của chuyến');
                createdTrips.push(await this.persistAutomaticTrip(tx, plannedTrips[index], tripNumbers[index], managingBranchId, sourceJobId, sourceCandidateNumber, packageIdByCargoUnit));
            }
            const allocatedPackages = await tx.package.updateMany({
                where: {
                    id: { in: uniquePackageIds },
                    status: client_1.PackageStatus.READY,
                },
                data: {
                    status: client_1.PackageStatus.ALLOCATED,
                    version: { increment: 1 },
                },
            });
            if (allocatedPackages.count !== uniquePackageIds.length) {
                throw new common_1.ConflictException('Trạng thái kiện đã thay đổi hoặc kiện đã được phân công; toàn bộ thao tác được rollback');
            }
            const updatedOrders = await tx.order.updateMany({
                where: {
                    id: { in: orderIds },
                    status: client_1.OrderStatus.CONFIRMED,
                },
                data: { status: client_1.OrderStatus.ASSIGNED, version: { increment: 1 } },
            });
            if (updatedOrders.count !== orderIds.length) {
                throw new common_1.ConflictException('Trạng thái đơn đã thay đổi trong lúc áp dụng; toàn bộ thao tác được rollback');
            }
            if (sourceJobId) {
                const finalizedJob = await tx.optimizationJob.updateMany({
                    where: {
                        id: sourceJobId,
                        branchId,
                        status: 'APPLYING',
                    },
                    data: {
                        status: 'APPLIED',
                        completedAt: new Date(),
                    },
                });
                if (finalizedJob.count !== 1) {
                    throw new common_1.ConflictException('Optimization job đã thay đổi trong lúc áp dụng; toàn bộ Trip sẽ được rollback');
                }
            }
            return { trips: createdTrips, pendingActiveTripCount, skippedActiveTripCount };
        }, { maxWait: 5000, timeout: 20000 });
        return {
            appliedAt: new Date().toISOString(),
            trips: applied.trips,
            ...(applied.pendingActiveTripCount ? { pendingActiveTripCount: applied.pendingActiveTripCount } : {}),
            ...(applied.skippedActiveTripCount ? { skippedActiveTripCount: applied.skippedActiveTripCount } : {}),
        };
    }
    async releaseReplacedTripPlans(tx, proposal, scope, scheduledOrderIds, vehicleIds, driverIds, user, sourceJobId) {
        const refs = proposal.replacementTrips ?? [];
        const refsById = new Map(refs.map(trip => [trip.id, trip.version]));
        const tripIds = [...refsById.keys()];
        const initial = await (0, remaining_trip_plans_1.findReplaceableTripPlans)(tx, scope, new Date(), tripIds);
        await this.acquireApplicationLocks(tx, [...new Set([...vehicleIds, ...initial.map(trip => trip.vehicleId)])], [...new Set([...driverIds, ...initial.flatMap(trip => trip.assignments.map(assignment => assignment.driverId))])], scheduledOrderIds);
        await tx.$queryRaw(client_1.Prisma.sql `SELECT id FROM trips WHERE id IN (${client_1.Prisma.join(tripIds)}) ORDER BY id FOR UPDATE`);
        const trips = await (0, remaining_trip_plans_1.findReplaceableTripPlans)(tx, scope, new Date(), tripIds);
        if (initial.length !== refs.length || trips.length !== refs.length ||
            trips.some(trip => refsById.get(trip.id) !== trip.version ||
                initial.find(row => row.id === trip.id)?.version !== trip.version)) {
            throw new common_1.ConflictException('Một chuyến đã đổi phiên bản, đến giờ chạy hoặc đã phát hành. Hãy tái tối ưu lại.');
        }
        const newlyCommitted = await tx.trip.findFirst({
            where: {
                status: { in: [client_1.TripStatus.DISPATCHED, client_1.TripStatus.IN_PROGRESS] },
                OR: [
                    { vehicleId: { in: vehicleIds } },
                    { assignments: { some: { driverId: { in: driverIds } } } },
                ],
            },
            select: { id: true },
        });
        if (newlyCommitted) {
            throw new common_1.ConflictException('Xe hoặc tài xế đã có chuyến phát hành. Hãy tái tối ưu lại.');
        }
        const scheduled = new Set(scheduledOrderIds);
        const allocations = trips.flatMap(trip => trip.allocations);
        const orderIds = [...new Set(allocations.map(allocation => allocation.orderItem.orderId))];
        if (orderIds.some(id => !scheduled.has(id))) {
            throw new common_1.ConflictException('Phương án phải bố trí lại đủ đơn của các chuyến được thay thế.');
        }
        const packageIds = allocations.flatMap(allocation => allocation.packageId ? [allocation.packageId] : []);
        if (packageIds.length !== allocations.length || new Set(packageIds).size !== packageIds.length) {
            throw new common_1.ConflictException('Kiện của chuyến cần tái tối ưu chưa được đối soát.');
        }
        for (const trip of trips) {
            if (!trip.managingBranchId)
                throw new common_1.ConflictException('Chuyến thiếu chi nhánh quản lý.');
            for (const assignment of trip.assignments) {
                await this.access.tripInputs(user, trip.managingBranchId, {
                    vehicleId: trip.vehicleId, driverId: assignment.driverId,
                    orderIds: [...new Set(trip.allocations.map(allocation => allocation.orderItem.orderId))],
                }, tx, proposal.companyWide);
            }
            const changed = await tx.trip.updateMany({
                where: { id: trip.id, version: trip.version, status: { in: [client_1.TripStatus.DRAFT, client_1.TripStatus.PLANNED] } },
                data: { status: client_1.TripStatus.CANCELLED, version: { increment: 1 } },
            });
            if (changed.count !== 1)
                throw new common_1.ConflictException('Chuyến đã thay đổi trong lúc tái tối ưu.');
            await this.outbox.enqueue({
                aggregateType: 'Trip', aggregateId: trip.id, aggregateVersion: trip.version + 1,
                eventType: 'TRIP_PLAN_UPDATED', payload: { tripId: trip.id, optimizationJobId: sourceJobId ?? null },
            }, tx);
        }
        await tx.resourceReservation.updateMany({
            where: { tripId: { in: tripIds }, status: client_1.ReservationStatus.HELD },
            data: { status: client_1.ReservationStatus.RELEASED },
        });
        const released = await tx.allocation.updateMany({
            where: { id: { in: allocations.map(allocation => allocation.id) }, releasedAt: null },
            data: { status: 'RELEASED', releasedAt: new Date() },
        });
        const resetPackages = await tx.package.updateMany({
            where: { id: { in: packageIds }, status: client_1.PackageStatus.ALLOCATED },
            data: { status: client_1.PackageStatus.READY },
        });
        const resetOrders = await tx.order.updateMany({
            where: { id: { in: orderIds }, status: client_1.OrderStatus.ASSIGNED },
            data: { status: client_1.OrderStatus.CONFIRMED },
        });
        if (released.count !== allocations.length || resetPackages.count !== packageIds.length || resetOrders.count !== orderIds.length) {
            throw new common_1.ConflictException('Đơn hoặc kiện đã thay đổi trong lúc tái tối ưu.');
        }
    }
    serviceSchedule(stops, durations, start, end) {
        const travel = (from, to) => {
            const seconds = durations[from]?.[to];
            if (!Number.isFinite(seconds) || seconds < 0)
                throw new common_1.BadRequestException('Thiếu thời gian di chuyển hợp lệ');
            return seconds * 1000;
        };
        let departure = start.getTime() + travel(0, 1);
        const schedule = stops.map(({ orderStop, order }, index) => {
            const arrival = departure + travel(index + 1, index + 2);
            const serviceStart = Math.max(arrival, order.orderedAt.getTime());
            departure = serviceStart + orderStop.serviceDurationMinutes * 60_000;
            return { plannedArrivalTime: new Date(arrival), plannedDepartureTime: new Date(departure) };
        });
        if (departure + travel(stops.length + 1, stops.length + 2) > end.getTime())
            throw new common_1.BadRequestException('Khung giờ chuyến không đủ cho phục vụ và di chuyển tới điểm cuối');
        return schedule;
    }
    async assertManualCurfews(vehicle, stops, schedule, start, end) {
        const zones = await this.zonesService?.findActiveByBranch(vehicle.homeBranchId) ?? [];
        if (!zones.length)
            return;
        const days = (end.getTime() - start.getTime()) / 86_400_000;
        for (const [index, { orderStop }] of stops.entries()) {
            const arrival = (schedule[index].plannedArrivalTime.getTime() - start.getTime()) / 1000;
            const departure = (schedule[index].plannedDepartureTime.getTime() - start.getTime()) / 1000;
            const windows = (0, geo_utils_1.expandZoneCurfewsRelativeToEpoch)(zones, orderStop.latitude, orderStop.longitude, start, days, vehicle.homeBranch.timezone);
            if (windows.some(window => vehicle.vehicleTypeRecord.payloadCapacityKg > window.max_payload_kg + 1e-6 &&
                arrival < window.end_sec &&
                (departure > arrival ? departure > window.start_sec : arrival >= window.start_sec))) {
                throw new common_1.BadRequestException(`Điểm dừng ${index + 1} nằm trong giờ cấm tải của xe`);
            }
        }
    }
    async manualDrivingRestPolicy(at) {
        const policies = await this.prisma.workPolicy?.findMany?.({
            where: { jurisdiction: 'VN' },
            orderBy: [{ effectiveFrom: 'desc' }, { revision: 'desc' }],
        }) ?? [];
        return (0, interprovincial_policy_1.resolveVietnamDrivingRestPolicy)(policies, at);
    }
    async manualServiceSchedule(stops, matrix, start, end, driverId, timezone = 'Asia/Ho_Chi_Minh', excludeTripId) {
        const schedule = this.serviceSchedule(stops, matrix, start, end);
        const policy = await this.manualDrivingRestPolicy(start);
        if (!policy?.enabled)
            return schedule;
        const startMs = start.getTime();
        const weekStartMs = (0, interprovincial_policy_1.startOfWeekInTimeZone)(start, timezone).getTime();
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
        const readPart = (type) => Number(dayParts.find((part) => part.type === type)?.value ?? 0);
        const dayStartMs = startMs - (readPart('hour') * 3600 + readPart('minute') * 60 + readPart('second')) * 1000;
        const restMs = policy.min_inter_trip_rest_sec * 1000;
        const prior = await this.prisma.driverAssignment?.findMany?.({
            where: {
                driverId,
                startTime: { lt: start },
                endTime: { gt: new Date(Math.min(weekStartMs, dayStartMs, startMs - restMs)) },
                ...(excludeTripId ? { tripId: { not: excludeTripId } } : {}),
                trip: { status: { in: [...ACTIVE_TRIP_STATUSES, client_1.TripStatus.COMPLETED] } },
            },
            select: {
                startTime: true,
                endTime: true,
                trip: { select: { stops: { select: { actualArrivalTime: true, actualDepartureTime: true } } } },
            },
        }) ?? [];
        if (restMs > 0 && prior.some(assignment => assignment.endTime.getTime() > startMs - restMs)) {
            throw new common_1.BadRequestException('Tài xế chưa đủ thời gian nghỉ giữa hai chuyến');
        }
        const dailySeconds = prior.reduce((seconds, assignment) => seconds + (0, interprovincial_policy_1.estimateAssignmentDrivingSeconds)(assignment, dayStartMs, startMs), 0);
        const weeklySeconds = prior.reduce((seconds, assignment) => seconds + (0, interprovincial_policy_1.estimateAssignmentDrivingSeconds)(assignment, weekStartMs, startMs), 0);
        const travel = Array.from({ length: stops.length + 2 }, (_, index) => matrix[index][index + 1]);
        const totalDriving = travel.reduce((sum, seconds) => sum + Math.round(seconds), 0);
        if (policy.max_weekly_driving_sec != null && weeklySeconds + totalDriving > policy.max_weekly_driving_sec) {
            throw new common_1.BadRequestException('Lịch chuyến vượt giới hạn giờ lái trong tuần');
        }
        if (totalDriving <= policy.max_continuous_driving_sec &&
            dailySeconds + totalDriving <= policy.max_daily_driving_sec)
            return schedule;
        try {
            const { data } = await axios_1.default.post(`${this.optimizerUrl}/schedule-manual`, {
                travel_sec: travel,
                stops: stops.map(({ orderStop, order }) => ({
                    earliest_sec: Math.max(0, Math.ceil((order.orderedAt.getTime() - startMs) / 1000)),
                    service_sec: orderStop.serviceDurationMinutes * 60,
                })),
                latest_end_sec: (end.getTime() - startMs) / 1000,
                start_time_of_day_sec: (readPart('hour') % 24) * 3600 +
                    readPart('minute') * 60 +
                    readPart('second'),
                initial_daily_driving_sec: dailySeconds,
                initial_weekly_driving_sec: weeklySeconds,
                driving_rest_policy: policy,
            }, { timeout: 10_000 });
            if (data?.stops?.length !== stops.length || data.stops.some(stop => !Number.isFinite(stop.arrival_sec) || !Number.isFinite(stop.departure_sec))) {
                throw new Error('Optimizer trả lịch chuyến sai hợp đồng');
            }
            return data.stops.map(stop => ({
                plannedArrivalTime: new Date(startMs + stop.arrival_sec * 1000),
                plannedDepartureTime: new Date(startMs + stop.departure_sec * 1000),
            }));
        }
        catch (error) {
            if (axios_1.default.isAxiosError(error) && error.response?.status === 422 &&
                typeof error.response.data?.detail === 'string') {
                throw new common_1.BadRequestException(error.response.data.detail);
            }
            throw new common_1.ServiceUnavailableException('Không kiểm tra được lịch nghỉ lái xe');
        }
    }
    get optimizerUrl() {
        return process.env.OPTIMIZER_URL || 'http://localhost:8000';
    }
    parsePlanningSnapshot(value) {
        if (!value || Array.isArray(value) || typeof value !== 'object') {
            throw new common_1.ConflictException('Chuyến chưa có planning snapshot; cần lập lại phương án trước khi publish');
        }
        const candidate = value;
        const orders = candidate.orders;
        const vehicle = candidate.vehicle;
        const driver = candidate.driver;
        if (!Array.isArray(orders) ||
            !vehicle ||
            Array.isArray(vehicle) ||
            typeof vehicle !== 'object' ||
            !driver ||
            Array.isArray(driver) ||
            typeof driver !== 'object') {
            throw new common_1.ConflictException('Planning snapshot sai cấu trúc');
        }
        const parsedOrders = orders.map((order) => {
            if (!order ||
                Array.isArray(order) ||
                typeof order !== 'object' ||
                typeof order.id !== 'string' ||
                typeof order.version !== 'number') {
                throw new common_1.ConflictException('Planning snapshot chứa version đơn không hợp lệ');
            }
            return { id: order.id, version: order.version };
        });
        if (parsedOrders.length === 0 ||
            typeof vehicle.id !== 'string' ||
            typeof vehicle.updatedAt !== 'string' ||
            typeof vehicle.vehicleTypeUpdatedAt !== 'string' ||
            typeof driver.id !== 'string' ||
            typeof driver.updatedAt !== 'string') {
            throw new common_1.ConflictException('Planning snapshot thiếu dữ liệu tài nguyên');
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
    assertTripAccess(trip, user) {
        (0, access_1.assertPermission)(user, 'trips.read', trip.managingBranchId ?? trip.vehicle.homeBranchId);
    }
    async validateSpatialPlan(vehicle, stopsWithItems, schedule) {
        const cargoByOrderId = new Map();
        for (const entry of stopsWithItems) {
            if (!cargoByOrderId.has(entry.order.id)) {
                const orderCargo = (0, optimizer_payload_1.packagesToCargoUnits)(entry.order.items, entry.order.customerId, { readyOnly: true });
                cargoByOrderId.set(entry.order.id, orderCargo);
            }
        }
        const stops = stopsWithItems.map((entry, index) => {
            const cargo = cargoByOrderId.get(entry.order.id) ?? [];
            const isPickup = entry.orderStop.type === client_1.StopType.PICKUP;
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
        const capabilities = (0, vehicle_capabilities_1.vehicleCapabilities)(vehicle);
        const locationIds = [...new Set(stopsWithItems.flatMap(({ orderStop }) => orderStop.locationId ? [orderStop.locationId] : []))];
        const locations = this.prisma.location?.findMany
            ? await this.prisma.location.findMany({ where: { OR: [
                        { id: { in: locationIds } },
                        { active: true, type: client_1.LocationType.CENTRAL_WAREHOUSE },
                    ] } })
            : [];
        const locationById = new Map(locations.map(location => [location.id, location]));
        const warehouses = locations.filter(location => location.active && location.type === client_1.LocationType.CENTRAL_WAREHOUSE);
        const clock = new Intl.DateTimeFormat('en-GB', {
            timeZone: vehicle.homeBranch?.timezone ?? 'Asia/Ho_Chi_Minh',
            hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
        });
        const locationsByStopId = Object.fromEntries(stopsWithItems.flatMap(({ orderStop }, index) => {
            const location = (orderStop.locationId && locationById.get(orderStop.locationId))
                || (0, interprovincial_policy_1.findMatchingWarehouseLocation)(orderStop.latitude, orderStop.longitude, warehouses);
            if (!location)
                return [];
            const constraints = (0, interprovincial_policy_1.extractLocationConstraintFields)(location);
            if (constraints.operating_windows?.length) {
                const arrival = schedule[index].plannedArrivalTime;
                const departure = schedule[index].plannedDepartureTime;
                const [hours, minutes, seconds] = clock.format(arrival).split(':').map(Number);
                const openSecond = hours * 3600 + minutes * 60 + seconds;
                const durationSeconds = Math.max(0, (departure.getTime() - arrival.getTime()) / 1000);
                const closeSecond = openSecond + durationSeconds;
                const fitsWindow = closeSecond <= 86_400
                    ? constraints.operating_windows.some(window => openSecond >= window.start_sec && openSecond < window.end_sec && closeSecond <= window.end_sec)
                    : durationSeconds <= 86_400 &&
                        constraints.operating_windows.some(window => openSecond >= window.start_sec && window.end_sec === 86_400) &&
                        constraints.operating_windows.some(window => window.start_sec === 0 && (closeSecond - 86_400) <= window.end_sec);
                if (!fitsWindow) {
                    throw new common_1.BadRequestException(`Điểm dừng ${index + 1} nằm ngoài giờ hoạt động của kho`);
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
        try {
            const response = await axios_1.default.post(`${this.optimizerUrl}/validate-spatial`, {
                vehicle: {
                    id: vehicle.id,
                    plate_number: vehicle.plateNumber,
                    length_cm: capabilities.lengthCm,
                    width_cm: capabilities.widthCm,
                    height_cm: capabilities.heightCm,
                    payload_limit_kg: capabilities.payloadCapacityKg,
                    door_position: 'REAR',
                    temperature_mode: capabilities.temperatureMode ?? 'DRY',
                    allows_hazmat: (0, vehicle_capabilities_1.vehicleTypeAllowsHazmat)(capabilities),
                    has_tail_lift: capabilities.hasTailLift ?? false,
                },
                stops,
                locations_by_stop_id: locationsByStopId,
                demo_stacking: await this.resolveManualStackingPolicy(vehicle.homeBranchId),
            }, { timeout: 10_000 });
            if (!response.data ||
                typeof response.data.is_valid !== 'boolean' ||
                !Array.isArray(response.data.step_states)) {
                throw new Error('Spatial validator trả response sai contract');
            }
            if (!response.data.is_valid) {
                throw new common_1.BadRequestException(response.data.error_message ||
                    `Bố trí xếp/dỡ không hợp lệ (${response.data.violation_code || 'UNKNOWN'})`);
            }
            return response.data;
        }
        catch (error) {
            if (error instanceof common_1.BadRequestException)
                throw error;
            throw new common_1.ServiceUnavailableException(error.response?.data?.detail ||
                error.message ||
                'Không thể kiểm tra bố trí xếp/dỡ');
        }
    }
    get optimizationProposalSecret() {
        const secret = process.env.OPTIMIZATION_PROPOSAL_SECRET || process.env.JWT_SECRET;
        if (!secret) {
            throw new common_1.ServiceUnavailableException('Thiếu OPTIMIZATION_PROPOSAL_SECRET hoặc JWT_SECRET để ký kết quả tối ưu');
        }
        return secret;
    }
    assertProposalResourcesCurrent(proposal, orders, vehicles, drivers) {
        const usedOrderIds = new Set(proposal.result.routes.flatMap((route) => route.stops.map((stop) => stop.order_id)));
        const usedVehicleIds = new Set(proposal.result.routes.map((route) => route.vehicle_id));
        const usedDriverIds = new Set(proposal.result.routes
            .map((route) => route.driver_id)
            .filter(Boolean));
        if (orders.length !== usedOrderIds.size ||
            vehicles.length !== usedVehicleIds.size ||
            drivers.length !== usedDriverIds.size) {
            throw new common_1.ConflictException('Đơn hàng, xe hoặc tài xế của phương án không còn tồn tại trong chi nhánh');
        }
        const orderVersions = new Map(proposal.resources.orders.map((item) => [item.id, item.version]));
        for (const order of orders) {
            (0, order_contract_1.assertDispatchableOrder)(order);
            if (order.status !== client_1.OrderStatus.CONFIRMED) {
                throw new common_1.ConflictException(`Đơn ${order.orderNumber} không còn ở trạng thái CONFIRMED`);
            }
            if (orderVersions.get(order.id) !== order.version) {
                throw new common_1.ConflictException(`Đơn ${order.orderNumber} đã thay đổi sau khi tối ưu; hãy chạy lại`);
            }
        }
        const vehicleVersions = new Map(proposal.resources.vehicles.map((item) => [item.id, item]));
        for (const vehicle of vehicles) {
            if (vehicle.status !== client_1.VehicleStatus.AVAILABLE) {
                throw new common_1.ConflictException(`Xe ${vehicle.plateNumber} không còn AVAILABLE`);
            }
            const expectedVehicle = vehicleVersions.get(vehicle.id);
            if (expectedVehicle?.updatedAt !== vehicle.updatedAt.toISOString() ||
                expectedVehicle.vehicleTypeUpdatedAt !==
                    vehicle.vehicleTypeRecord.updatedAt.toISOString()) {
                throw new common_1.ConflictException(`Xe ${vehicle.plateNumber} đã thay đổi sau khi tối ưu; hãy chạy lại`);
            }
        }
        const driverVersions = new Map(proposal.resources.drivers.map((item) => [item.id, item.updatedAt]));
        const now = new Date();
        for (const driver of drivers) {
            if (driver.status !== client_1.DriverStatus.AVAILABLE) {
                throw new common_1.ConflictException(`Tài xế ${driver.fullName} không còn AVAILABLE`);
            }
            if (driver.licenseExpiry.getTime() <= now.getTime()) {
                throw new common_1.ConflictException(`Bằng lái của tài xế ${driver.fullName} đã hết hạn`);
            }
            if (driverVersions.get(driver.id) !== driver.updatedAt.toISOString()) {
                throw new common_1.ConflictException(`Tài xế ${driver.fullName} đã thay đổi sau khi tối ưu; hãy chạy lại`);
            }
        }
    }
    buildPlannedAutomaticTrips(proposal, orders, vehicles, drivers, warehouses = []) {
        const orderById = new Map(orders.map((order) => [order.id, order]));
        const vehicleById = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle]));
        const driverById = new Map(drivers.map((driver) => [driver.id, driver]));
        const planningEpoch = new Date(proposal.planningEpochIso);
        const globallyAssignedAllocations = new Set();
        const globallyAssignedCargoLegs = new Map();
        const transferHandoffs = proposal.result.transfer_handoffs ?? [];
        const inboundHandoffByAlloc = new Map(transferHandoffs.map((h) => [h.inbound_allocation_id, h]));
        const outboundHandoffByAlloc = new Map(transferHandoffs.map((h) => [h.outbound_allocation_id, h]));
        const transferredCargoSet = new Set(transferHandoffs.flatMap((h) => h.package_ids));
        const expectedCargoByOrder = new Map(orders.map((order) => [
            order.id,
            new Set((0, optimizer_payload_1.packagesToCargoUnits)(order.items, order.customerId, {
                readyOnly: true,
            }).map((item) => item.id)),
        ]));
        const plannedTrips = proposal.result.routes.map((route) => {
            const vehicle = vehicleById.get(route.vehicle_id);
            if (!vehicle) {
                throw new common_1.ConflictException(`Không tìm thấy xe [${route.vehicle_id}]`);
            }
            if (!route.driver_id) {
                throw new common_1.BadRequestException(`Tuyến xe ${vehicle.plateNumber} chưa có tài xế`);
            }
            const driver = driverById.get(route.driver_id);
            if (!driver) {
                throw new common_1.ConflictException(`Không tìm thấy tài xế [${route.driver_id}]`);
            }
            if (route.driver_license_class &&
                route.driver_license_class !== driver.licenseClass) {
                throw new common_1.ConflictException(`Hạng bằng của tài xế ${driver.fullName} không còn khớp phương án`);
            }
            if (!Number.isFinite(route.total_distance_km) ||
                route.total_distance_km < 0 ||
                !Number.isFinite(route.total_duration_minutes) ||
                route.total_duration_minutes <= 0) {
                throw new common_1.BadRequestException(`Tuyến xe ${vehicle.plateNumber} có quãng đường hoặc thời gian không hợp lệ`);
            }
            const routeAllocationCounts = new Map();
            const seenStopIds = new Set();
            const sortedStops = [...route.stops].sort((left, right) => left.sequence - right.sequence);
            const plannedStops = [];
            const routeCargoUnitIds = new Set();
            const legByCargoUnitId = {};
            let previousStopLocationKey = null;
            for (let index = 0; index < sortedStops.length; index++) {
                const stop = sortedStops[index];
                if (!Number.isInteger(stop.sequence) || stop.sequence !== index + 1) {
                    throw new common_1.BadRequestException(`Tuyến xe ${vehicle.plateNumber} có thứ tự điểm dừng không liên tục`);
                }
                if (seenStopIds.has(stop.location_id)) {
                    throw new common_1.BadRequestException(`Tuyến xe ${vehicle.plateNumber} lặp điểm dừng [${stop.location_id}]`);
                }
                seenStopIds.add(stop.location_id);
                const allocationId = stop.allocation_id;
                if (!allocationId) {
                    throw new common_1.BadRequestException(`Điểm dừng [${stop.location_id}] thiếu allocation_id`);
                }
                const order = orderById.get(stop.order_id);
                if (!order) {
                    throw new common_1.ConflictException(`Không tìm thấy đơn [${stop.order_id}] trong chi nhánh`);
                }
                const inboundHandoff = inboundHandoffByAlloc.get(allocationId);
                const outboundHandoff = outboundHandoffByAlloc.get(allocationId);
                const isHubDropStop = Boolean(inboundHandoff && stop.stop_type === client_1.StopType.DELIVERY);
                const isHubLoadStop = Boolean(outboundHandoff && stop.stop_type === client_1.StopType.PICKUP);
                const isHubTransferStop = isHubDropStop || isHubLoadStop;
                const orderStop = isHubTransferStop
                    ? null
                    : order.stops.find((item) => item.id === stop.order_stop_id);
                if (!isHubTransferStop && (!orderStop || orderStop.type !== stop.stop_type)) {
                    throw new common_1.BadRequestException(`Điểm dừng [${stop.location_id}] không thuộc đúng đơn hoặc sai loại thao tác`);
                }
                if (!Number.isFinite(stop.arrival_time_sec) ||
                    !Number.isFinite(stop.departure_time_sec) ||
                    stop.arrival_time_sec < 0 ||
                    stop.departure_time_sec < stop.arrival_time_sec) {
                    throw new common_1.BadRequestException(`Điểm dừng [${stop.location_id}] có thời gian không hợp lệ`);
                }
                (0, order_contract_1.assertDispatchableOrder)(order);
                const cargoUnitIds = stop.stop_type === client_1.StopType.PICKUP
                    ? stop.items_loaded
                    : stop.items_unloaded;
                if (new Set(cargoUnitIds).size !== cargoUnitIds.length || (stop.stop_type === client_1.StopType.PICKUP ? stop.items_unloaded : stop.items_loaded).length > 0)
                    throw new common_1.BadRequestException('Package trùng hoặc sai thao tác tại stop');
                if (index > 0 && stop.arrival_time_sec < sortedStops[index - 1].departure_time_sec)
                    throw new common_1.BadRequestException('Thời gian điểm dừng không đúng thứ tự');
                if (cargoUnitIds.length === 0) {
                    throw new common_1.BadRequestException(`Điểm dừng [${stop.location_id}] không có kiện để xử lý`);
                }
                const arrival = planningEpoch.getTime() + stop.arrival_time_sec * 1000;
                const actualServiceSec = stop.departure_time_sec - stop.arrival_time_sec;
                if (arrival < order.orderedAt.getTime() || (stop.service_time_sec !== undefined && stop.service_time_sec !== actualServiceSec)) {
                    throw new common_1.BadRequestException('Optimizer vi phạm ngày đặt/thời lượng phục vụ đã xác nhận');
                }
                let resolvedHubId;
                let stopAddress;
                let stopLat;
                let stopLng;
                let stopContactName;
                let stopContactPhone;
                if (isHubTransferStop) {
                    const handoff = (inboundHandoff ?? outboundHandoff);
                    const targetHubId = stop.hub_location_id ?? handoff.warehouse_id;
                    const hubWarehouse = warehouses.find((w) => w.id === targetHubId) ??
                        (0, interprovincial_policy_1.findMatchingWarehouseLocation)(stop.latitude, stop.longitude, warehouses);
                    if (!hubWarehouse) {
                        throw new common_1.BadRequestException(`Kho trung chuyển [${targetHubId}] không tồn tại hoặc không hoạt động`);
                    }
                    resolvedHubId = hubWarehouse.id;
                    const whName = hubWarehouse.name ?? stop.location_name;
                    const whAddr = hubWarehouse.address;
                    stopAddress = whAddr ? `${whName} — ${whAddr}` : whName;
                    stopLat = hubWarehouse.latitude;
                    stopLng = hubWarehouse.longitude;
                    stopContactName = whName || 'Kho trung chuyển';
                    stopContactPhone = '';
                    previousStopLocationKey = `wh:${hubWarehouse.id}`;
                }
                else {
                    const validOrderStop = orderStop;
                    const isPickupStop = validOrderStop.type === client_1.StopType.PICKUP;
                    const custodyHub = isPickupStop
                        ? this.resolveOrderCustodyHubForCargo(order, cargoUnitIds)
                        : null;
                    const stopLocation = custodyHub
                        ? (warehouses.find((w) => w.id === custodyHub.id) ??
                            (0, interprovincial_policy_1.findMatchingWarehouseLocation)(custodyHub.latitude, custodyHub.longitude, warehouses))
                        : (validOrderStop.location ??
                            (warehouses.length > 0
                                ? (0, interprovincial_policy_1.findMatchingWarehouseLocation)(validOrderStop.latitude, validOrderStop.longitude, warehouses)
                                : null));
                    const orderItemsCargo = (0, optimizer_payload_1.packagesToCargoUnits)(order.items, order.customerId);
                    const stopCargo = orderItemsCargo.filter((unit) => cargoUnitIds.includes(unit.id));
                    const activeStopCargo = stopCargo.length > 0 ? stopCargo : orderItemsCargo;
                    const stopOrderWeightKg = activeStopCargo.reduce((sum, unit) => sum + unit.weight_kg, 0);
                    const { expectedSec, locationKey } = (0, interprovincial_policy_1.expectedWarehouseStopServiceSec)({
                        baseServiceSec: validOrderStop.serviceDurationMinutes * 60,
                        location: stopLocation,
                        previousLocationKey: previousStopLocationKey,
                        totalWeightKg: stopOrderWeightKg,
                        packageCount: activeStopCargo.length,
                    });
                    previousStopLocationKey = locationKey;
                    if (actualServiceSec !== validOrderStop.serviceDurationMinutes * 60 &&
                        actualServiceSec !== expectedSec) {
                        throw new common_1.BadRequestException('Optimizer vi phạm ngày đặt/thời lượng phục vụ đã xác nhận');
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
                if (!expectedCargo ||
                    cargoUnitIds.some((cargoUnitId) => !expectedCargo.has(cargoUnitId))) {
                    throw new common_1.BadRequestException(`Điểm dừng [${stop.location_id}] chứa Package không thuộc đơn ${order.orderNumber}`);
                }
                const counts = routeAllocationCounts.get(allocationId) ?? {
                    orderId: order.id,
                    pickup: 0,
                    delivery: 0,
                    pickupCargo: new Set(),
                    deliveryCargo: new Set(),
                };
                if (counts.orderId !== order.id) {
                    throw new common_1.BadRequestException(`Allocation [${allocationId}] tham chiếu nhiều đơn khác nhau`);
                }
                if (stop.stop_type === client_1.StopType.PICKUP) {
                    counts.pickup += 1;
                    counts.pickupSequence = stop.sequence;
                    cargoUnitIds.forEach((id) => counts.pickupCargo.add(id));
                }
                else {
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
                    stopType: stop.stop_type === 'PICKUP' ? client_1.StopType.PICKUP : client_1.StopType.DELIVERY,
                    hubLocationId: resolvedHubId,
                    address: stopAddress,
                    latitude: stopLat,
                    longitude: stopLng,
                    contactName: stopContactName,
                    contactPhone: stopContactPhone,
                    plannedArrivalTime: new Date(planningEpoch.getTime() + stop.arrival_time_sec * 1000),
                    plannedDepartureTime: new Date(planningEpoch.getTime() + stop.departure_time_sec * 1000),
                });
            }
            for (const [allocationId, counts] of routeAllocationCounts) {
                if (counts.pickup !== 1 || counts.delivery !== 1) {
                    throw new common_1.BadRequestException(`Phần hàng [${allocationId}] phải có đúng một pickup và một delivery trong tuyến`);
                }
                if (counts.pickupSequence === undefined ||
                    counts.deliverySequence === undefined ||
                    counts.pickupSequence >= counts.deliverySequence) {
                    throw new common_1.BadRequestException(`Phần hàng [${allocationId}] phải được lấy trước khi giao`);
                }
                if (counts.pickupCargo.size !== counts.deliveryCargo.size ||
                    [...counts.pickupCargo].some((id) => !counts.deliveryCargo.has(id))) {
                    throw new common_1.BadRequestException(`Phần hàng [${allocationId}] lấy và giao không cùng tập kiện`);
                }
                if (globallyAssignedAllocations.has(allocationId)) {
                    throw new common_1.BadRequestException(`Phần hàng [${allocationId}] xuất hiện trên nhiều tuyến`);
                }
                globallyAssignedAllocations.add(allocationId);
                const legNumber = outboundHandoffByAlloc.has(allocationId) ? 2 : 1;
                const isTransferAlloc = inboundHandoffByAlloc.has(allocationId) || outboundHandoffByAlloc.has(allocationId);
                for (const cargoUnitId of counts.pickupCargo) {
                    if (isTransferAlloc !== transferredCargoSet.has(cargoUnitId)) {
                        throw new common_1.BadRequestException(`Kiện [${cargoUnitId}] không khớp cấu hình trung chuyển qua kho`);
                    }
                    const assignedLegs = globallyAssignedCargoLegs.get(cargoUnitId) ?? new Set();
                    if (assignedLegs.has(legNumber) ||
                        (!isTransferAlloc && assignedLegs.size >= 1) ||
                        routeCargoUnitIds.has(cargoUnitId)) {
                        throw new common_1.BadRequestException(`Kiện [${cargoUnitId}] bị phân công vào nhiều tuyến`);
                    }
                    assignedLegs.add(legNumber);
                    globallyAssignedCargoLegs.set(cargoUnitId, assignedLegs);
                    routeCargoUnitIds.add(cargoUnitId);
                    legByCargoUnitId[cargoUnitId] = legNumber;
                }
            }
            const lastDepartureSeconds = Math.max(0, ...sortedStops.map((stop) => stop.departure_time_sec));
            const plannedEndSeconds = Math.max(lastDepartureSeconds, route.end_time_sec);
            return {
                vehicleId: vehicle.id,
                driverId: driver.id,
                plannedStartTime: new Date(planningEpoch.getTime() + route.start_time_sec * 1000),
                plannedEndTime: new Date(planningEpoch.getTime() + plannedEndSeconds * 1000),
                totalDistanceKm: route.total_distance_km,
                totalDurationMinutes: route.total_duration_minutes,
                routeGeometry: route.route_geometry
                    ? JSON.stringify(route.route_geometry)
                    : null,
                spatialValidation: route.spatial_validation,
                orderIds: Array.from(new Set([...routeAllocationCounts.values()].map((item) => item.orderId))),
                cargoUnitIds: Array.from(routeCargoUnitIds),
                ...(Object.keys(legByCargoUnitId).length ? { legByCargoUnitId } : {}),
                planningSnapshot: {
                    ...(proposal.companyWide ? { companyWide: true } : {}),
                    orders: Array.from(new Set([...routeAllocationCounts.values()].map((item) => item.orderId))).map((id) => {
                        const resource = proposal.resources.orders.find((item) => item.id === id);
                        if (!resource) {
                            throw new common_1.ConflictException(`Thiếu version của đơn [${id}] trong proposal`);
                        }
                        return { id, version: resource.version + 1 };
                    }),
                    vehicle: {
                        id: vehicle.id,
                        updatedAt: vehicle.updatedAt.toISOString(),
                        vehicleTypeUpdatedAt: vehicle.vehicleTypeRecord.updatedAt.toISOString(),
                    },
                    driver: {
                        id: driver.id,
                        updatedAt: driver.updatedAt.toISOString(),
                    },
                },
                stops: plannedStops,
            };
        });
        const assignedOrderIds = new Set(plannedTrips.flatMap((trip) => trip.orderIds));
        if (proposal.resources.orders.some(order => !assignedOrderIds.has(order.id))) {
            throw new common_1.BadRequestException('Phương án chưa giao đủ toàn bộ đơn đã yêu cầu.');
        }
        for (const orderId of assignedOrderIds) {
            const expected = expectedCargoByOrder.get(orderId);
            if (!expected ||
                expected.size === 0 ||
                [...expected].some((cargoId) => {
                    const legs = globallyAssignedCargoLegs.get(cargoId);
                    if (!legs)
                        return true;
                    return transferredCargoSet.has(cargoId)
                        ? !(legs.size === 2 && legs.has(1) && legs.has(2))
                        : !(legs.size === 1 && legs.has(1));
                })) {
                throw new common_1.BadRequestException(`Đơn [${orderId}] chưa được phân công đủ mọi kiện; không áp dụng phương án một phần`);
            }
        }
        return plannedTrips;
    }
    async acquireApplicationLocks(tx, vehicleIds, driverIds, orderIds) {
        const keys = [
            ...vehicleIds.map((id) => ({ namespace: LOCK_NAMESPACE_VEHICLE, id })),
            ...driverIds.map((id) => ({ namespace: LOCK_NAMESPACE_DRIVER, id })),
            ...orderIds.map((id) => ({ namespace: LOCK_NAMESPACE_ORDER, id })),
        ].sort((left, right) => left.namespace - right.namespace || left.id.localeCompare(right.id));
        for (const key of keys) {
            await tx.$executeRaw `SELECT pg_advisory_xact_lock(${key.namespace}::int4, hashtext(${key.id})::int4)`;
        }
    }
    async assertOrdersNotOnActiveTrip(tx, orderIds) {
        const conflicting = await tx.stopTask.findFirst({
            where: {
                orderId: { in: orderIds },
                tripStop: { trip: { status: { in: ACTIVE_TRIP_STATUSES } } },
            },
            include: { tripStop: { include: { trip: true } }, order: true },
        });
        if (conflicting)
            throw new common_1.ConflictException(`Đơn ${conflicting.order?.orderNumber} đã nằm trên chuyến ${conflicting.tripStop.trip.tripNumber}`);
    }
    async assertPackagesNotOnActiveTrip(tx, packageIds) {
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
            throw new common_1.ConflictException(`Kiện ${conflicting.package?.packageCode} đã nằm trên chuyến ${conflicting.tripStop.trip.tripNumber}`);
    }
    async assertNoResourceOverlap(tx, plannedTrip) {
        const vehicleOverlap = await tx.trip.findFirst({
            where: {
                vehicleId: plannedTrip.vehicleId,
                status: { in: ACTIVE_TRIP_STATUSES },
                plannedStartTime: { lt: plannedTrip.plannedEndTime },
                plannedEndTime: { gt: plannedTrip.plannedStartTime },
            },
            select: { tripNumber: true },
        });
        if (vehicleOverlap) {
            throw new common_1.ConflictException(`Xe đã có lịch chạy chuyến ${vehicleOverlap.tripNumber} trong thời gian này`);
        }
        const activeWorkPolicies = tx.workPolicy?.findMany
            ? await tx.workPolicy.findMany({
                where: { jurisdiction: 'VN' },
                orderBy: [{ effectiveFrom: 'desc' }, { revision: 'desc' }],
            })
            : [];
        const parsedRestPolicy = (0, interprovincial_policy_1.resolveVietnamDrivingRestPolicy)(activeWorkPolicies, plannedTrip.plannedStartTime);
        const minInterTripRestMs = parsedRestPolicy?.enabled && parsedRestPolicy.min_inter_trip_rest_sec > 0
            ? parsedRestPolicy.min_inter_trip_rest_sec * 1000
            : 0;
        const driverStartWithRest = new Date(plannedTrip.plannedStartTime.getTime() - minInterTripRestMs);
        const driverEndWithRest = new Date(plannedTrip.plannedEndTime.getTime() + minInterTripRestMs);
        const driverOverlap = await tx.driverAssignment.findFirst({
            where: {
                driverId: plannedTrip.driverId,
                trip: { status: { in: ACTIVE_TRIP_STATUSES } },
                startTime: { lt: driverEndWithRest },
                endTime: { gt: driverStartWithRest },
            },
            include: { trip: { select: { tripNumber: true } } },
        });
        if (driverOverlap) {
            throw new common_1.ConflictException(minInterTripRestMs > 0
                ? `Tài xế trùng lịch hoặc chưa đủ thời gian nghỉ bắt buộc giữa các chuyến với ${driverOverlap.trip.tripNumber}`
                : `Tài xế đã có lịch chạy chuyến ${driverOverlap.trip.tripNumber} trong thời gian này`);
        }
    }
    async allocateTripNumbers(tx, count) {
        return Array.from({ length: count }, () => 'TRIP-' + (0, crypto_1.randomUUID)().toUpperCase());
    }
    async persistAutomaticTrip(tx, plannedTrip, tripNumber, branchId, sourceJobId, sourceCandidateNumber, packageIdByCargoUnit) {
        if (!packageIdByCargoUnit) {
            throw new common_1.ConflictException('Thiếu ánh xạ Package khi lưu chuyến tự động');
        }
        const trip = await tx.trip.create({
            data: {
                tripNumber,
                vehicleId: plannedTrip.vehicleId,
                managingBranchId: branchId,
                status: client_1.TripStatus.PLANNED,
                plannedStartTime: plannedTrip.plannedStartTime,
                plannedEndTime: plannedTrip.plannedEndTime,
                totalDistanceKm: plannedTrip.totalDistanceKm,
                totalDurationMinutes: plannedTrip.totalDurationMinutes,
                routeGeometry: plannedTrip.routeGeometry,
                planningSnapshot: plannedTrip.planningSnapshot,
                notes: sourceJobId
                    ? `Sinh từ optimization job ${sourceJobId}, phương án #${sourceCandidateNumber ?? 1}`
                    : 'Sinh từ kết quả tối ưu tự động',
            },
        });
        const orders = await tx.order.findMany({
            where: { id: { in: plannedTrip.orderIds } },
            include: {
                stops: true,
                items: { include: { packages: true } },
                packages: true,
            },
        });
        const allocationIdByPackageId = new Map();
        for (const order of orders) {
            (0, order_contract_1.assertDispatchableOrder)(order);
            for (const item of order.items) {
                for (const pkg of item.packages.filter((pkg) => plannedTrip.cargoUnitIds.includes(pkg.id))) {
                    const legNumber = plannedTrip.legByCargoUnitId?.[pkg.id] ?? 1;
                    const allocation = await tx.allocation.create({
                        data: {
                            tripId: trip.id,
                            orderItemId: item.id,
                            packageId: pkg.id,
                            allocatedQuantity: 1,
                            legNumber,
                            status: 'ACTIVE',
                        },
                    });
                    allocationIdByPackageId.set(pkg.id, allocation.id);
                }
            }
        }
        const orderById = new Map(orders.map((order) => [order.id, order]));
        const orderStopIdByOptimizerStopId = new Map();
        const tripStopIdByOptimizerStopId = new Map();
        for (const stop of plannedTrip.stops) {
            const tripStop = await tx.tripStop.create({
                data: {
                    tripId: trip.id,
                    sequence: stop.sequence,
                    stopType: stop.stopType,
                    hubLocationId: stop.hubLocationId ?? null,
                    address: stop.address,
                    latitude: stop.latitude,
                    longitude: stop.longitude,
                    contactName: stop.contactName,
                    contactPhone: stop.contactPhone,
                    plannedArrivalTime: stop.plannedArrivalTime,
                    plannedDepartureTime: stop.plannedDepartureTime,
                },
            });
            const order = orderById.get(stop.orderId);
            if (!order)
                throw new Error(`Thiếu đơn [${stop.orderId}] khi lưu chuyến`);
            for (const packageId of stop.cargoUnitIds) {
                const allocationId = allocationIdByPackageId.get(packageId);
                if (!allocationId)
                    throw new common_1.ConflictException('Package không thuộc phần hàng của chuyến');
                await tx.stopTask.create({ data: { tripStopId: tripStop.id, orderId: order.id, orderStopId: stop.orderStopId ?? null, packageId, allocationId, action: stop.stopType === client_1.StopType.PICKUP ? client_1.TaskAction.LOAD : client_1.TaskAction.UNLOAD, plannedQuantity: 1 } });
            }
            if (stop.orderStopId) {
                orderStopIdByOptimizerStopId.set(stop.optimizerStopId, stop.orderStopId);
            }
            tripStopIdByOptimizerStopId.set(stop.optimizerStopId, tripStop.id);
        }
        await this.persistValidatedLoadPlan(tx, trip.id, plannedTrip.vehicleId, orders, plannedTrip.spatialValidation, 1, new Map([...packageIdByCargoUnit].filter(([id]) => plannedTrip.cargoUnitIds.includes(id))), orderStopIdByOptimizerStopId, plannedTrip.planningSnapshot.companyWide, tripStopIdByOptimizerStopId);
        await tx.driverAssignment.create({
            data: {
                tripId: trip.id,
                driverId: plannedTrip.driverId,
                startTime: plannedTrip.plannedStartTime,
                endTime: plannedTrip.plannedEndTime,
                role: 'PRIMARY',
            },
        });
        await tx.resourceReservation.createMany({
            data: [
                {
                    tripId: trip.id,
                    vehicleId: plannedTrip.vehicleId,
                    startsAt: plannedTrip.plannedStartTime,
                    endsAt: plannedTrip.plannedEndTime,
                    status: client_1.ReservationStatus.HELD,
                },
                {
                    tripId: trip.id,
                    driverId: plannedTrip.driverId,
                    startsAt: plannedTrip.plannedStartTime,
                    endsAt: plannedTrip.plannedEndTime,
                    status: client_1.ReservationStatus.HELD,
                },
            ],
        });
        await this.outbox.enqueue({
            aggregateType: 'Trip',
            aggregateId: trip.id,
            aggregateVersion: trip.version,
            eventType: 'OPTIMIZATION_TRIP_APPLIED',
            payload: {
                tripId: trip.id,
                branchId,
                optimizationJobId: sourceJobId ?? null,
                optimizationCandidateNumber: sourceCandidateNumber ?? null,
            },
        }, tx);
        return {
            id: trip.id,
            tripNumber,
            vehicleId: plannedTrip.vehicleId,
            driverId: plannedTrip.driverId,
            orderIds: plannedTrip.orderIds,
            plannedStartTime: plannedTrip.plannedStartTime,
            plannedEndTime: plannedTrip.plannedEndTime,
        };
    }
    async persistValidatedLoadPlan(tx, tripId, vehicleId, orders, spatialValidation, revision = 1, packageIdByCargoUnit, orderStopIdByOptimizerStopId = new Map(), companyWide = false, tripStopIdByOptimizerStopId = new Map()) {
        if (!spatialValidation.is_valid ||
            spatialValidation.step_states.length === 0) {
            throw new common_1.ConflictException('Không thể lưu chuyến khi chưa có Load Plan hợp lệ');
        }
        const vehicle = await tx.vehicle.findUnique({
            where: { id: vehicleId },
            include: { vehicleTypeRecord: true },
        });
        if (!vehicle)
            throw new common_1.ConflictException('Xe của Load Plan không còn tồn tại');
        const resolvedPackageIdByCargoUnit = packageIdByCargoUnit ??
            (await this.ensurePhysicalPackageMapping(tx, orders));
        const physicalPackages = await tx.package.findMany({
            where: {
                id: { in: Array.from(new Set(resolvedPackageIdByCargoUnit.values())) },
            },
        });
        const physicalPackageById = new Map(physicalPackages.map((physicalPackage) => [
            physicalPackage.id,
            physicalPackage,
        ]));
        const packageByCargoId = new Map([...resolvedPackageIdByCargoUnit].flatMap(([cargoId, packageId]) => {
            const pkg = physicalPackageById.get(packageId);
            return pkg ? [[cargoId, pkg]] : [];
        }));
        const customerByPackageId = new Map(orders.flatMap(order => order.items.flatMap(item => item.packages.map(pkg => [pkg.id, order.customerId]))));
        const hasStackedCargo = spatialValidation.step_states.some(state => state.placed_items.some(item => (item.z ?? 0) > 0));
        const stackingPolicy = (await this.resolveBranchStackingPolicy(companyWide ? null : vehicle.homeBranchId, tx)).policy;
        if (hasStackedCargo && !(0, demo_stacking_1.matchesDemoStackingPolicy)(stackingPolicy, spatialValidation.demo_stacking)) {
            throw new common_1.ConflictException('Cấu hình nâng kiện đã đổi. Hãy chạy lại phương án xếp chồng');
        }
        const inputHash = (0, crypto_1.createHash)('sha256')
            .update(JSON.stringify(spatialValidation))
            .digest('hex');
        const loadPlan = await tx.loadPlan.create({
            data: {
                tripId,
                revision,
                initialStateSnapshot: { placements: [] },
                geometrySnapshot: {
                    vehicleId,
                    lengthMm: this.cmToMm(vehicle.vehicleTypeRecord.lengthCm),
                    widthMm: this.cmToMm(vehicle.vehicleTypeRecord.widthCm),
                    heightMm: this.cmToMm(vehicle.vehicleTypeRecord.heightCm),
                    doorPosition: 'REAR',
                    ...(hasStackedCargo ? { demoStackingPolicy: stackingPolicy } : {}),
                    spatialValidation,
                },
                validationStatus: 'VALID',
                validatorVersion: hasStackedCargo ? 'spatial-demo-stacking-v1' : 'spatial-validator-v1',
                inputHash,
            },
        });
        const tasks = await tx.stopTask.findMany({ where: { tripStop: { tripId } }, select: { id: true, orderStopId: true, tripStopId: true } });
        for (const state of spatialValidation.step_states) {
            (0, demo_stacking_1.assertDemoStackSupports)(state.placed_items, packageByCargoId, customerByPackageId, this.cmToMm(vehicle.vehicleTypeRecord.heightCm), stackingPolicy);
            const targetTripStopId = tripStopIdByOptimizerStopId.get(state.stop_id);
            const matchingTasks = targetTripStopId
                ? tasks.filter(task => task.tripStopId === targetTripStopId)
                : tasks.filter(task => task.orderStopId === (orderStopIdByOptimizerStopId.get(state.stop_id) ?? state.stop_id));
            if (!matchingTasks.length)
                throw new common_1.ConflictException(`Spatial stop ${state.stop_id} has no tasks`);
            await tx.loadPlanStep.create({
                data: {
                    loadPlanId: loadPlan.id,
                    stepNumber: state.step_index,
                    tasks: { connect: matchingTasks.map(task => ({ id: task.id })) },
                    operationType: state.stop_type,
                    handlingPath: state.package_access_paths,
                    validationResult: state,
                    placements: {
                        create: state.placed_items.map((placed) => {
                            const packageId = resolvedPackageIdByCargoUnit.get(placed.item_id);
                            if (!packageId) {
                                throw new common_1.ConflictException(`Không ánh xạ được cargo unit ${placed.item_id} sang Package vật lý`);
                            }
                            const physicalPackage = physicalPackageById.get(packageId);
                            const placedLengthMm = this.cmToMm(placed.length_cm);
                            const placedWidthMm = this.cmToMm(placed.width_cm);
                            const placedHeightMm = this.cmToMm(placed.height_cm);
                            const alignedMatch = Boolean(physicalPackage &&
                                physicalPackage.lengthMm === placedLengthMm &&
                                physicalPackage.widthMm === placedWidthMm);
                            const rotatedMatch = Boolean(physicalPackage &&
                                physicalPackage.lengthMm === placedWidthMm &&
                                physicalPackage.widthMm === placedLengthMm);
                            if (!physicalPackage ||
                                (!alignedMatch && !rotatedMatch) ||
                                physicalPackage.heightMm !== placedHeightMm ||
                                physicalPackage.weightG !==
                                    BigInt(Math.round(placed.weight_kg * 1000))) {
                                throw new common_1.ConflictException(`Package của cargo unit ${placed.item_id} đã thay đổi sau khi tối ưu`);
                            }
                            if ((0, package_orientations_1.isFloorRotationLocked)(physicalPackage.allowedOrientations) && !alignedMatch) {
                                throw new common_1.ConflictException(`Kiện ${placed.item_id} bị khóa xoay 90 độ (LWH) nhưng kết quả bố trí đã xoay hướng`);
                            }
                            return {
                                packageId,
                                xMm: this.cmToMm(placed.x),
                                yMm: this.cmToMm(placed.y),
                                zMm: this.cmToMm(placed.z ?? 0),
                                orientation: alignedMatch ? 'ALIGNED_0' : 'ROTATED_90',
                                effectiveLengthMm: placedLengthMm,
                                effectiveWidthMm: placedWidthMm,
                                effectiveHeightMm: placedHeightMm,
                            };
                        }),
                    },
                },
            });
        }
    }
    async ensurePhysicalPackageMapping(tx, orders) {
        const current = await tx.order.findMany({
            where: { id: { in: orders.map((order) => order.id) } },
            include: { stops: true, items: { include: { packages: true } }, packages: true },
        });
        const requestedIds = new Set(orders.flatMap((order) => order.items.flatMap((item) => item.packages.map((pkg) => pkg.id))));
        const mapping = new Map();
        for (const order of current) {
            for (const cargo of (0, optimizer_payload_1.packagesToCargoUnits)(order.items)) {
                if (requestedIds.has(cargo.id))
                    mapping.set(cargo.id, cargo.id);
            }
        }
        return mapping;
    }
    cmToMm(value) {
        const millimeters = Math.round(value * 10);
        if (!Number.isSafeInteger(millimeters) || millimeters < 0) {
            throw new common_1.BadRequestException(`Giá trị hình học ${value} cm không thể đổi sang mm`);
        }
        return millimeters;
    }
    isOrderEligibleForAutomaticOptimization(order) {
        if (order.packageDataStatus !== 'COMPLETE' || order.items.length === 0) {
            return false;
        }
        const packages = order.items.flatMap((item) => item.packages);
        return (order.items.every((item) => item.packages.length > 0 &&
            item.packages.every((pkg) => pkg.status === client_1.PackageStatus.READY ||
                pkg.status === client_1.PackageStatus.DELIVERED)) && packages.some((pkg) => pkg.status === client_1.PackageStatus.READY));
    }
    resolveOrderCustodyHubForCargo(order, cargoUnitIds) {
        const idFilter = cargoUnitIds ? new Set(cargoUnitIds) : null;
        for (const item of order.items) {
            for (const pkg of item.packages) {
                if (idFilter && !idFilter.has(pkg.id))
                    continue;
                if (pkg.custodyLocation) {
                    return pkg.custodyLocation;
                }
            }
        }
        return null;
    }
    async detachUnpickedOrders(tripId, dto, user) {
        const now = new Date();
        const orderIds = [...new Set(dto.orderIds)];
        return this.prisma.$transaction(async (tx) => {
            await tx.$queryRaw `SELECT id FROM trips WHERE id = ${tripId} FOR UPDATE`;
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
                throw new common_1.NotFoundException(`Không tìm thấy chuyến đi [${tripId}]`);
            }
            (0, branch_scope_1.resolveBranchScope)(user, trip.managingBranchId ?? trip.vehicle.homeBranchId);
            if (trip.version !== dto.expectedVersion) {
                throw new common_1.ConflictException('Phiên bản chuyến đã thay đổi; hãy tải lại trước khi tách đơn.');
            }
            if (trip.status !== client_1.TripStatus.IN_PROGRESS &&
                trip.status !== client_1.TripStatus.DISPATCHED) {
                throw new common_1.ConflictException('Chỉ tách đơn chưa lấy trên chuyến đang điều phối hoặc đang chạy.');
            }
            if (orderIds.length > 0 && typeof tx.$queryRaw === 'function') {
                await tx.$queryRaw `SELECT id FROM orders WHERE id IN (${client_1.Prisma.join(orderIds)}) FOR UPDATE`;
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
                throw new common_1.ConflictException('Không tìm thấy phân bổ đang hoạt động cho các đơn được chọn.');
            }
            const alreadyLoaded = targetAllocs.filter((a) => a.package && a.package.status !== client_1.PackageStatus.ALLOCATED);
            if (alreadyLoaded.length > 0) {
                throw new common_1.ConflictException({
                    code: 'CANNOT_DETACH_LOADED_CARGO',
                    message: 'Không thể tách đơn đã bốc lên xe; hàng đã lấy phải chở về kho hoặc giao nốt.',
                });
            }
            const allocIds = targetAllocs.map((a) => a.id);
            const active = await (0, active_trip_stop_1.findActiveTripStop)(tx, tripId);
            const lockedStop = active ? trip.stops.find(stop => stop.id === active.id) : undefined;
            if (lockedStop?.tasks.some(task => task.allocationId && allocIds.includes(task.allocationId))) {
                throw new common_1.ConflictException('Không thể tách đơn khỏi điểm tài xế đang đi tới hoặc đang phục vụ');
            }
            const packageIds = targetAllocs
                .map((a) => a.packageId)
                .filter((pid) => Boolean(pid));
            await tx.allocation.updateMany({
                where: { id: { in: allocIds } },
                data: { status: 'RELEASED', releasedAt: now },
            });
            if (packageIds.length > 0) {
                await tx.package.updateMany({
                    where: { id: { in: packageIds } },
                    data: { status: client_1.PackageStatus.READY, version: { increment: 1 } },
                });
            }
            const skippedStopIds = new Set();
            for (const stop of trip.stops) {
                const allTasksDetached = stop.tasks.length > 0 &&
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
                if (!orderRow)
                    continue;
                const pkgs = orderRow.items.flatMap((i) => i.packages);
                const stillAllocated = pkgs.some((p) => p.status === client_1.PackageStatus.LOADED ||
                    p.status === client_1.PackageStatus.ALLOCATED ||
                    p.allocations.length > 0);
                if (!stillAllocated && pkgs.some((p) => p.status === client_1.PackageStatus.READY)) {
                    await tx.order.update({
                        where: { id: orderId },
                        data: { status: client_1.OrderStatus.CONFIRMED, version: { increment: 1 } },
                    });
                    await tx.orderEvent.create({
                        data: {
                            orderId,
                            eventType: 'ORDER_DETACHED_FOR_FREE_VEHICLE',
                            fromStatus: orderRow.status,
                            toStatus: client_1.OrderStatus.CONFIRMED,
                            actorUserId: user.id,
                            commandId: `detach:${tripId}:${orderId}:${now.getTime()}`,
                            payload: {
                                tripId,
                                reason: dto.reason?.trim() ||
                                    'Điều phối viên tách đơn chưa lấy để bố trí xe rảnh',
                            },
                        },
                    });
                }
            }
            const remainingActionStops = trip.stops.filter((stop) => (stop.stopType === client_1.StopType.PICKUP || stop.stopType === client_1.StopType.DELIVERY) &&
                stop.status !== 'SKIPPED' &&
                !skippedStopIds.has(stop.id));
            const shouldCancelEmptyDispatched = trip.status === client_1.TripStatus.DISPATCHED && remainingActionStops.length === 0;
            if (shouldCancelEmptyDispatched) {
                await tx.resourceReservation?.updateMany?.({
                    where: {
                        tripId,
                        status: { in: [client_1.ReservationStatus.HELD, client_1.ReservationStatus.ACTIVE] },
                    },
                    data: { status: client_1.ReservationStatus.RELEASED },
                });
                await tx.driverAssignment?.updateMany?.({
                    where: {
                        tripId,
                        status: { in: ['OFFERED', 'ACCEPTED'] },
                    },
                    data: { status: 'CANCELLED', version: { increment: 1 } },
                });
            }
            const updatedTrip = await tx.trip.update({
                where: { id: tripId },
                data: {
                    ...(shouldCancelEmptyDispatched ? { status: client_1.TripStatus.CANCELLED } : {}),
                    version: { increment: 1 },
                },
                select: { id: true, version: true, status: true },
            });
            await this.outbox.enqueue({
                aggregateType: 'Trip',
                aggregateId: trip.id,
                aggregateVersion: updatedTrip.version,
                eventType: 'TRIP_PLAN_UPDATED',
                payload: { tripId: trip.id, detachedOrderIds: orderIds },
            }, tx);
            return {
                tripId: trip.id,
                tripVersion: updatedTrip.version,
                detachedOrderIds: orderIds,
            };
        });
    }
    buildOptimizerOrders(orders, planningEpoch, horizonSeconds = INITIAL_PLANNING_DAYS * 86400, restrictionZones = [], timeZone = 'Asia/Ho_Chi_Minh', warehouses = []) {
        const orderedSeconds = (value) => Math.floor((value.getTime() - planningEpoch.getTime()) / 1000);
        const totalDays = Math.max(1, Math.ceil(horizonSeconds / 86400));
        return orders.flatMap((order) => {
            (0, order_contract_1.assertDispatchableOrder)(order);
            if (order.status !== 'CONFIRMED')
                throw new common_1.ConflictException('Chỉ tối ưu đơn đã xác nhận');
            const deliveryStart = Math.max(0, Math.ceil((order.orderedAt.getTime() - planningEpoch.getTime()) / 1000));
            const deliveryEnd = horizonSeconds;
            if (deliveryEnd < deliveryStart) {
                throw new common_1.ConflictException('Thời điểm đặt đơn nằm ngoài lịch đang lập');
            }
            const pickup = order.stops.find((stop) => stop.type === client_1.StopType.PICKUP);
            const delivery = order.stops.find((stop) => stop.type === client_1.StopType.DELIVERY);
            if (!pickup || !delivery) {
                throw new common_1.BadRequestException(`Đơn ${order.orderNumber} thiếu pickup hoặc delivery`);
            }
            const pickupLocationSource = pickup.location ??
                (warehouses.length > 0
                    ? (0, interprovincial_policy_1.findMatchingWarehouseLocation)(pickup.latitude, pickup.longitude, warehouses)
                    : null);
            const deliveryLocationSource = delivery.location ??
                (warehouses.length > 0
                    ? (0, interprovincial_policy_1.findMatchingWarehouseLocation)(delivery.latitude, delivery.longitude, warehouses)
                    : null);
            let readyCargo;
            try {
                readyCargo = (0, optimizer_payload_1.packagesToCargoUnits)(order.items, order.customerId, {
                    readyOnly: true,
                });
            }
            catch (error) {
                throw new common_1.BadRequestException(error.message);
            }
            if (readyCargo.length === 0) {
                throw new common_1.BadRequestException(`Đơn ${order.orderNumber} không còn kiện READY để tối ưu`);
            }
            const packageById = new Map(order.items.flatMap((item) => item.packages.map((p) => [p.id, p])));
            const grouped = new Map();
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
                    bucket.latestReturnedAtMs = Math.max(bucket.latestReturnedAtMs, pkg.returnedToHubAt.getTime());
                }
                grouped.set(key, bucket);
            }
            const dCurfews = restrictionZones.length > 0
                ? (0, geo_utils_1.expandZoneCurfewsRelativeToEpoch)(restrictionZones, delivery.latitude, delivery.longitude, planningEpoch, totalDays, timeZone)
                : [];
            const entries = [...grouped.entries()];
            return entries.map(([groupKey, bucket]) => {
                const optimizerOrderId = entries.length === 1 ? order.id : `${order.id}::${groupKey}`;
                const hub = bucket.hub;
                const hubWarehouseSource = hub
                    ? (warehouses.find((w) => w.id === hub.id) ??
                        (0, interprovincial_policy_1.findMatchingWarehouseLocation)(hub.latitude, hub.longitude, warehouses))
                    : null;
                const effectivePickupSource = hub ? hubWarehouseSource : pickupLocationSource;
                const pickupWarehouseId = effectivePickupSource?.id ?? (hub ? undefined : pickup.locationId ?? undefined);
                const pickupLocation = hub
                    ? {
                        id: `hub:${hub.id}:${order.id}`,
                        source_location_id: pickup.id,
                        ...(pickupWarehouseId ? { warehouse_location_id: pickupWarehouseId } : {}),
                        name: `${hub.name} — ${hub.address}`,
                        latitude: hub.latitude,
                        longitude: hub.longitude,
                        ...(0, interprovincial_policy_1.extractLocationConstraintFields)(effectivePickupSource),
                    }
                    : {
                        id: pickup.id,
                        source_location_id: pickup.id,
                        ...(pickupWarehouseId ? { warehouse_location_id: pickupWarehouseId } : {}),
                        name: pickup.address,
                        latitude: pickup.latitude,
                        longitude: pickup.longitude,
                        ...(0, interprovincial_policy_1.extractLocationConstraintFields)(pickupLocationSource),
                    };
                const readyBaseMs = hub
                    ? Math.max(order.orderedAt.getTime(), bucket.latestReturnedAtMs)
                    : order.orderedAt.getTime();
                const pCurfews = restrictionZones.length > 0
                    ? (0, geo_utils_1.expandZoneCurfewsRelativeToEpoch)(restrictionZones, pickupLocation.latitude, pickupLocation.longitude, planningEpoch, totalDays, timeZone)
                    : [];
                const deliveryWarehouseId = deliveryLocationSource?.id ?? delivery.locationId ?? undefined;
                return {
                    id: optimizerOrderId,
                    ...(entries.length > 1 || hub
                        ? {
                            source_order_id: order.id,
                            source_order_number: order.orderNumber,
                        }
                        : {}),
                    order_number: entries.length === 1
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
                        ...(0, interprovincial_policy_1.extractLocationConstraintFields)(deliveryLocationSource),
                    },
                    items: bucket.items,
                    pickup_window_start_sec: Math.max(0, Math.ceil((readyBaseMs - planningEpoch.getTime()) / 1000)),
                    pickup_window_end_sec: horizonSeconds,
                    delivery_window_start_sec: deliveryStart,
                    delivery_window_end_sec: deliveryEnd,
                    pickup_service_time_sec: pickup.serviceDurationMinutes * 60,
                    delivery_service_time_sec: delivery.serviceDurationMinutes * 60,
                    ...(pCurfews.length > 0 ? { pickup_curfew_windows: pCurfews } : {}),
                    ...(dCurfews.length > 0 ? { delivery_curfew_windows: dCurfews } : {}),
                    time_window_basis: 'SERVICE_START',
                    package_contract_version: '1',
                    ordered_at_sec: orderedSeconds(order.orderedAt),
                    order_value_vnd: Math.round(Number(order.totalAmount)),
                    service_time_sec: Math.max(pickup.serviceDurationMinutes, delivery.serviceDurationMinutes) * 60,
                };
            });
        });
    }
    async requestDriverScheduleDemo(path = '', body, params) {
        const url = `${this.optimizerUrl}/demo/driver-schedule${path}`;
        const optimization = path === '' || path === '/jobs' || path === '/replan' || path === '/replan/jobs'
            ? (await this.settingsService?.resolveEffectiveSettings(null))?.optimization ?? settings_types_1.COMPANY_SETTING_DEFAULTS.optimization
            : undefined;
        const solverSettings = optimization && {
            search_time_seconds: null,
            max_time_seconds: optimization.maxTimeSeconds,
            hybrid_seed_count: optimization.hybridSeedCount,
            early_stop_patience: 0,
        };
        let timeout = 90_000;
        if (path === '/replan/jobs')
            timeout = 25_000;
        if (path === '/replan' && solverSettings)
            timeout = (solverSettings.max_time_seconds + 90) * 1000;
        try {
            if (body) {
                const { data } = await axios_1.default.post(url, solverSettings ? { ...body, solver_settings: solverSettings } : body, { timeout });
                return data;
            }
            const { data } = await axios_1.default.get(url, { params, timeout: 25_000 });
            return optimization
                ? {
                    ...data,
                    search_budget_sec: (0, settings_types_1.deriveSearchBudgetSeconds)(optimization.maxTimeSeconds),
                    max_time_sec: optimization.maxTimeSeconds,
                }
                : data;
        }
        catch (error) {
            if (axios_1.default.isAxiosError(error)) {
                const status = error.response?.status;
                if (status === 404) {
                    throw new common_1.NotFoundException(path.startsWith('/replan/jobs/')
                        ? 'Lượt tối ưu lại không còn. Hãy bấm tối ưu ngày này để thử lại.'
                        : 'Lượt tối ưu demo không còn. Bạn có thể bắt đầu lại.');
                }
                if (status === 409) {
                    const detail = error.response?.data?.detail;
                    throw new common_1.ConflictException(typeof detail === 'string' ? detail : 'Chưa tìm được lịch giao đủ cho bộ đơn mẫu này.');
                }
                if (status === 429)
                    throw new common_1.ServiceUnavailableException('Bộ tối ưu demo đang bận. Hãy thử lại.');
                if (status === 504 || error.code === 'ECONNABORTED') {
                    throw new common_1.GatewayTimeoutException('Hết thời gian tính lịch demo. Hãy thử lại.');
                }
            }
            throw new common_1.ServiceUnavailableException('Chưa kết nối được bộ tối ưu lịch demo.');
        }
    }
    async getDemoCases() {
        try {
            const [baseRes, interRes] = await Promise.all([
                axios_1.default.get(`${this.optimizerUrl}/demo/cases`, { timeout: 10000 }),
                axios_1.default
                    .get(`${this.optimizerUrl}/demo/interprovincial/cases`, { timeout: 10000 })
                    .catch(() => null),
            ]);
            const baseCases = Array.isArray(baseRes.data) ? baseRes.data : [];
            const interCases = Array.isArray(interRes?.data) ? interRes.data : [];
            if (!interCases.length)
                return baseRes.data;
            const seenIds = new Set(baseCases.map((item) => item?.id));
            return [
                ...baseCases,
                ...interCases.filter((item) => item?.id && !seenIds.has(item.id)),
            ];
        }
        catch (err) {
            throw new common_1.ServiceUnavailableException(`Không thể kết nối tới Optimizer Service để lấy danh sách demo: ${err.message}`);
        }
    }
    async getDemoCasePayload(caseId) {
        try {
            const res = await axios_1.default.get(`${this.optimizerUrl}/demo/cases/${caseId}`, { timeout: 10000 });
            return res.data;
        }
        catch (err) {
            throw new common_1.ServiceUnavailableException(`Không thể nạp dữ liệu kịch bản demo ${caseId}: ${err.message}`);
        }
    }
    async runDemoOptimization(dto) {
        if (!dto.caseId && !dto.customRequest) {
            throw new common_1.BadRequestException('Cần cung cấp caseId hoặc customRequest để chạy demo');
        }
        const effectiveSettings = this.settingsService
            ? await this.settingsService.resolveEffectiveSettings(dto.branchId ?? null)
            : null;
        const demoStackingEnabled = dto.demoStackingEnabled ?? effectiveSettings?.stacking.enabled;
        const demoStackingOwnerMode = dto.demoStackingOwnerMode ?? effectiveSettings?.stacking.ownerMode;
        const maxTimeSeconds = effectiveSettings?.optimization.maxTimeSeconds ?? 600;
        const derivedBudget = effectiveSettings
            ? (0, settings_types_1.deriveSearchBudgetSeconds)(maxTimeSeconds)
            : 60;
        const resolvedBudget = dto.timeBudgetSeconds !== undefined
            ? dto.timeBudgetSeconds
            : derivedBudget;
        const hasExplicitDemoBudget = resolvedBudget > 0;
        const timeBudgetSeconds = hasExplicitDemoBudget
            ? (dto.timeBudgetSeconds !== undefined
                ? resolvedBudget
                : Math.min(resolvedBudget, maxTimeSeconds))
            : maxTimeSeconds;
        const timeoutMs = Math.max(60000, ((!hasExplicitDemoBudget ? maxTimeSeconds : timeBudgetSeconds) + 90) * 1000);
        const demoLatePenaltyVnd = effectiveSettings?.costPenalty.lateDeliveryPenaltyValue ?? 0;
        const policyOverrides = effectiveSettings
            ? {
                fuel_price_per_liter_vnd: effectiveSettings.costPenalty.fuelPricePerLiter,
                monthly_working_minutes: effectiveSettings.costPenalty.monthlyWorkingMinutes,
                cargo_detour_fixed_vnd_per_km: settings_types_1.DEFAULT_CARGO_DETOUR_FIXED_VND_PER_KM,
                cargo_detour_value_rate_per_km: settings_types_1.DEFAULT_CARGO_DETOUR_VALUE_RATE_PER_KM,
                unassigned_order_penalty_vnd: settings_types_1.DEFAULT_UNASSIGNED_ORDER_PENALTY_VND,
                delivery_grace_days: effectiveSettings.costPenalty.deliveryGraceDays,
                late_delivery_penalty_mode: (0, settings_types_1.resolveLatePenaltyModeFromVnd)(demoLatePenaltyVnd),
                late_delivery_penalty_value: demoLatePenaltyVnd,
            }
            : undefined;
        try {
            const res = await axios_1.default.post(`${this.optimizerUrl}/demo/run`, {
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
                ...(hasExplicitDemoBudget ? { time_budget_seconds: timeBudgetSeconds } : {}),
                ...(effectiveSettings ? { max_time_seconds: maxTimeSeconds } : {}),
                hybrid_seed_count: effectiveSettings?.optimization.hybridSeedCount ?? 0,
                ...(policyOverrides ? { policy_overrides: policyOverrides } : {}),
                custom_request: dto.customRequest,
            }, { timeout: timeoutMs });
            const batch = res.data;
            (0, optimizer_contract_1.assertFleetOptimizationBatchResult)(batch);
            const requireRoadGeometry = dto.caseId === 'transfer_workshop_60';
            const routeGeometryCache = new Map();
            const enrichRouteSet = async (routes) => {
                await Promise.all(routes.map(async (route) => {
                    const waypoints = [];
                    if (route.depot) {
                        waypoints.push([route.depot.longitude, route.depot.latitude]);
                    }
                    (route.stops || []).forEach((stop) => {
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
                            if (requireRoadGeometry || process.env.MAPBOX_ACCESS_TOKEN) {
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
                                }
                                else if (requireRoadGeometry) {
                                    throw new common_1.BadGatewayException('Dịch vụ tính đường chưa trả hình tuyến.');
                                }
                            }
                        }
                        catch (mapErr) {
                            if (requireRoadGeometry) {
                                throw new common_1.BadGatewayException('Không tải được tuyến đường bộ cho kịch bản trung chuyển.');
                            }
                            this.logger.warn(`Không lấy được hình tuyến cho demo (${dto.caseId || 'custom'}): ${mapErr?.message || mapErr}`);
                        }
                        if (!route.route_geometry) {
                            if (requireRoadGeometry) {
                                throw new common_1.BadGatewayException('Dịch vụ tính đường chưa trả hình tuyến cho kịch bản trung chuyển.');
                            }
                            route.route_geometry = {
                                type: 'LineString',
                                coordinates: waypoints,
                            };
                        }
                    }
                }));
            };
            for (const candidate of batch.candidates || []) {
                if (!candidate.result?.routes)
                    continue;
                await enrichRouteSet(candidate.result.routes);
            }
            const candidates = (batch.candidates || []).map((c, index) => {
                const costBreakdown = (0, optimizer_contract_1.extractCandidateCostBreakdown)(c.result);
                return {
                    candidateNumber: index + 1,
                    rank: c.rank ?? index + 1,
                    searchStrategy: c.search_strategy || `Phương án ${index + 1}`,
                    improvementSequence: index + 1,
                    solverObjective: c.result?.planning_objective?.selection_score_vnd ??
                        c.solver_objective ??
                        0,
                    planningSpanDays: c.result?.planning_objective?.planning_span_days ?? 1,
                    driverCalendarSalaryVnd: c.result?.planning_objective?.driver_calendar_salary_vnd ?? 0,
                    driverIdleSalaryAllocationVnd: c.result?.planning_objective?.driver_idle_salary_allocation_vnd ?? 0,
                    operationalLatePenaltyVnd: c.result?.planning_objective?.operational_late_penalty_vnd ?? 0,
                    physicalVehicleCount: c.result?.planning_objective?.physical_vehicle_count ??
                        c.result?.routes?.length ??
                        0,
                    activeRouteCount: c.result?.planning_objective?.active_route_count ??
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
            const candidateResults = {};
            (batch.candidates || []).forEach((c, idx) => {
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
                searchBudgetSeconds: hasExplicitDemoBudget ? timeBudgetSeconds : null,
                progress: null,
                result: bestCandidate,
                candidates,
                candidateResults,
                error: bestCandidate ? null : { code: "NO_COMPLETE_PLAN", message: "Chưa tìm được lịch giao đủ toàn bộ đơn và kiện." },
                attemptCount: 1,
                startedAt: new Date().toISOString(),
                completedAt: new Date().toISOString(),
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                isDemo: true,
                ...(comparison ? { transferComparison: {
                        directCostVnd: comparison.direct_cost_vnd,
                        selectedCostVnd: comparison.selected_cost_vnd,
                        handoffCount: comparison.handoff_count,
                        transferredPackageCount: comparison.transferred_package_count,
                        ...(comparison.schedule ? { schedule: comparison.schedule } : {}),
                    } } : {}),
            };
        }
        catch (err) {
            if (err instanceof common_1.HttpException)
                throw err;
            throw new common_1.ServiceUnavailableException(`Không thể thực thi tối ưu demo: ${err.response?.data?.detail || err.message}`);
        }
    }
};
exports.TripsService = TripsService;
exports.TripsService = TripsService = TripsService_1 = __decorate([
    (0, common_1.Injectable)(),
    __param(4, (0, common_1.Optional)()),
    __param(5, (0, common_1.Optional)()),
    __param(6, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        mapbox_service_1.MapboxService,
        outbox_service_1.OutboxService,
        resource_access_service_1.ResourceAccess,
        settings_service_1.SettingsService,
        optimization_job_control_service_1.OptimizationJobControlService,
        zones_service_1.ZonesService])
], TripsService);
//# sourceMappingURL=trips.service.js.map