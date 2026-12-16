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
Object.defineProperty(exports, "__esModule", { value: true });
exports.DriverMobileService = void 0;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const crypto_1 = require("crypto");
const auth_service_1 = require("../auth/auth.service");
const access_1 = require("../auth/access");
const prisma_service_1 = require("../prisma/prisma.service");
const active_trip_stop_1 = require("../trips/active-trip-stop");
const visibleStatuses = [
    "DISPATCHED",
    "IN_PROGRESS",
    "COMPLETED",
];
const assignmentFields = {
    id: true,
    status: true,
    version: true,
    offeredAt: true,
    respondedAt: true,
    rejectionReason: true,
    startTime: true,
    endTime: true,
    role: true,
};
const stopFields = {
    id: true,
    sequence: true,
    stopType: true,
    status: true,
    skipReason: true,
    hubLocationId: true,
    hubLocation: {
        select: { id: true, code: true, name: true, address: true },
    },
    address: true,
    latitude: true,
    longitude: true,
    contactName: true,
    contactPhone: true,
    plannedArrivalTime: true,
    plannedDepartureTime: true,
};
const tripFields = {
    id: true,
    tripNumber: true,
    status: true,
    version: true,
    plannedStartTime: true,
    plannedEndTime: true,
    vehicle: { select: { id: true, plateNumber: true, model: true } },
};
const packageFields = {
    id: true,
    packageCode: true,
    status: true,
    custodyLocationId: true,
    deliveryAttemptCount: true,
    lengthMm: true,
    widthMm: true,
    heightMm: true,
    weightG: true,
};
let DriverMobileService = class DriverMobileService {
    constructor(prisma, auth) {
        this.prisma = prisma;
        this.auth = auth;
    }
    async identity(user, permission, tx) {
        const current = await this.auth.authenticatePayload({ sub: user.id, sid: user.sessionId }, tx);
        const driver = await tx.driver.findUnique({
            where: { userId: current.id },
            select: {
                id: true,
                fullName: true,
                phone: true,
                homeBranchId: true,
                homeBranch: { select: { id: true, code: true, name: true } },
            },
        });
        if (!driver)
            throw new common_1.ForbiddenException({
                code: "DRIVER_NOT_LINKED",
                message: "Tài khoản chưa liên kết hồ sơ tài xế",
            });
        (0, access_1.assertPermission)(current, permission, driver.homeBranchId);
        return driver;
    }
    me(user) {
        return this.prisma.$transaction((tx) => this.identity(user, "driver.profile.read", tx));
    }
    list(user, query) {
        for (const date of [query.from, query.to])
            if (date && !/(Z|[+-]\d{2}:\d{2})$/.test(date))
                throw new common_1.BadRequestException("Thời gian lọc phải có timezone");
        if (query.from && query.to && new Date(query.from) > new Date(query.to))
            throw new common_1.BadRequestException("Khoảng thời gian không hợp lệ");
        return this.prisma.$transaction(async (tx) => {
            const driver = await this.identity(user, "driver.assignments.read", tx);
            const where = {
                driverId: driver.id,
                status: query.status,
                trip: { status: { in: visibleStatuses } },
                startTime: {
                    ...(query.from ? { gte: new Date(query.from) } : {}),
                    ...(query.to ? { lte: new Date(query.to) } : {}),
                },
            };
            const ids = await tx.$queryRaw(client_1.Prisma.sql `
        SELECT da.id FROM driver_assignments da JOIN trips t ON t.id = da."tripId"
        WHERE da."driverId" = ${driver.id} AND t.status::text IN (${client_1.Prisma.join(visibleStatuses)})
        ${query.status ? client_1.Prisma.sql `AND da.status = ${query.status}` : client_1.Prisma.empty}
        ${query.from ? client_1.Prisma.sql `AND da."startTime" >= ${new Date(query.from)}` : client_1.Prisma.empty}
        ${query.to ? client_1.Prisma.sql `AND da."startTime" <= ${new Date(query.to)}` : client_1.Prisma.empty}
        ORDER BY CASE WHEN da."startTime" >= now() THEN 0 ELSE 1 END,
          CASE WHEN da."startTime" >= now() THEN da."startTime" END ASC,
          CASE WHEN da."startTime" < now() THEN da."startTime" END DESC, da.id
        LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}`);
            const [data, total] = await Promise.all([
                tx.driverAssignment.findMany({
                    where: { ...where, id: { in: ids.map((row) => row.id) } },
                    select: {
                        ...assignmentFields,
                        trip: {
                            select: {
                                ...tripFields,
                                stops: {
                                    orderBy: { sequence: "asc" },
                                    select: { id: true, sequence: true, address: true },
                                },
                            },
                        },
                    },
                }),
                tx.driverAssignment.count({ where }),
            ]);
            const positions = new Map(ids.map((row, i) => [row.id, i]));
            data.sort((a, b) => (positions.get(a.id) ?? 0) - (positions.get(b.id) ?? 0));
            return {
                data: data.map(({ trip, ...assignment }) => ({
                    ...assignment,
                    trip: {
                        ...tripFieldsForList(trip),
                        start: trip.stops[0] ?? null,
                        end: trip.stops[trip.stops.length - 1] ?? null,
                    },
                })),
                total,
                page: query.page,
                limit: query.limit,
            };
        }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.RepeatableRead });
    }
    detail(user, id) {
        return this.prisma.$transaction(async (tx) => {
            const driver = await this.identity(user, "driver.assignments.read", tx);
            const assignment = await tx.driverAssignment.findFirst({
                where: {
                    id,
                    driverId: driver.id,
                    trip: { status: { in: visibleStatuses } },
                },
                select: {
                    ...assignmentFields,
                    trip: {
                        select: {
                            ...tripFields,
                            stops: {
                                orderBy: { sequence: "asc" },
                                select: {
                                    ...stopFields,
                                    tasks: {
                                        orderBy: { id: "asc" },
                                        select: {
                                            id: true,
                                            action: true,
                                            plannedQuantity: true,
                                            actualQuantity: true,
                                            deliveryResults: {
                                                where: { result: "RETAINED_ON_VEHICLE" },
                                                select: { id: true },
                                                take: 1,
                                            },
                                            orderStop: {
                                                select: {
                                                    orderId: true,
                                                    windowStart: true,
                                                    windowEnd: true,
                                                    windowBasis: true,
                                                },
                                            },
                                            allocation: {
                                                select: {
                                                    id: true,
                                                    tripId: true,
                                                    package: { select: packageFields },
                                                    orderItem: {
                                                        select: {
                                                            description: true,
                                                            order: {
                                                                select: { id: true, orderNumber: true },
                                                            },
                                                        },
                                                    },
                                                },
                                            },
                                            order: { select: { id: true, orderNumber: true } },
                                            package: { select: packageFields },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            });
            if (!assignment)
                throw new common_1.NotFoundException("Không tìm thấy phân công");
            const activeStop = await (0, active_trip_stop_1.findActiveTripStop)(tx, assignment.trip.id);
            const plan = await tx.loadPlan.findFirst({
                where: { tripId: assignment.trip.id },
                orderBy: { revision: 'desc' },
                select: { validatorVersion: true, steps: { select: { operationType: true, validationResult: true, tasks: { select: { id: true, packageId: true } } } } },
            });
            const handlingOrder = new Map();
            if (plan?.validatorVersion === 'spatial-demo-stacking-v1') {
                for (const step of plan.steps) {
                    const state = step.validationResult;
                    const records = state && typeof state === 'object' && !Array.isArray(state) ? state : {};
                    const sequence = step.operationType === 'DELIVERY' ? records.unload_sequence : records.placed_items;
                    const ids = Array.isArray(sequence) ? sequence.flatMap(entry => {
                        if (typeof entry === 'string')
                            return [entry];
                        if (entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.item_id === 'string')
                            return [entry.item_id];
                        return [];
                    }) : [];
                    const rankByPackage = new Map(ids.map((packageId, rank) => [packageId, rank]));
                    for (const task of step.tasks) {
                        const rank = task.packageId ? rankByPackage.get(task.packageId) : undefined;
                        if (rank === undefined)
                            throw new common_1.ConflictException('Thiếu thứ tự thao tác trong phương án xếp chồng');
                        handlingOrder.set(task.id, rank);
                    }
                }
            }
            return {
                ...assignment,
                trip: {
                    ...assignment.trip,
                    activeStopId: activeStop?.id ?? null,
                    stops: assignment.trip.stops.map((stop) => ({
                        ...stop,
                        tasks: [...stop.tasks].sort((a, b) => (handlingOrder.get(a.id) ?? 0) - (handlingOrder.get(b.id) ?? 0)).map((task) => {
                            const order = task.allocation?.orderItem.order ?? task.order;
                            if ((task.allocation &&
                                task.allocation.tripId !== assignment.trip.id) ||
                                (task.orderStop && task.orderStop.orderId !== order?.id))
                                throw new common_1.ConflictException({
                                    code: "PLAN_DATA_CONFLICT",
                                    message: "Dữ liệu kế hoạch không nhất quán; liên hệ điều phối",
                                });
                            const parcel = task.allocation?.package ?? task.package;
                            return {
                                id: task.id,
                                action: task.action,
                                plannedQuantity: task.plannedQuantity,
                                actualQuantity: task.actualQuantity ?? null,
                                retainedOnVehicle: task.deliveryResults.length > 0,
                                allocationId: task.allocation?.id ?? null,
                                description: task.allocation?.orderItem.description ?? null,
                                order,
                                package: parcel
                                    ? { ...parcel, weightG: parcel.weightG?.toString() ?? null }
                                    : null,
                                windowStart: task.orderStop?.windowStart ?? null,
                                windowEnd: task.orderStop?.windowEnd ?? null,
                                windowBasis: task.orderStop?.windowBasis ?? null,
                            };
                        }),
                    })),
                },
            };
        }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.RepeatableRead });
    }
    async respond(user, id, key, dto, status, reason) {
        if (!key || !/^[A-Za-z0-9_-]{8,128}$/.test(key))
            throw new common_1.BadRequestException("Idempotency-Key phải có 8–128 ký tự chữ, số, _ hoặc -");
        if (status === "REJECTED" && (!reason?.trim() || reason.length > 1000))
            throw new common_1.BadRequestException("Lý do từ chối bắt buộc, tối đa 1000 ký tự");
        const payload = {
            id,
            status,
            expectedVersion: dto.expectedVersion,
            expectedTripVersion: dto.expectedTripVersion,
            reason: status === "REJECTED" ? (reason?.trim() ?? null) : null,
        };
        const hash = (0, crypto_1.createHash)("sha256")
            .update(JSON.stringify(payload))
            .digest("hex");
        return this.prisma.$transaction(async (tx) => {
            await tx.$queryRaw `SELECT id FROM users WHERE id = ${user.id} FOR SHARE`;
            await tx.$queryRaw `SELECT id FROM drivers WHERE "userId" = ${user.id} FOR SHARE`;
            const driver = await this.identity(user, "driver.assignments.respond", tx);
            await tx.$executeRaw `SELECT pg_advisory_xact_lock(71007, hashtext(${user.id + ":" + key}))`;
            const commandType = "DRIVER_ASSIGNMENT_RESPONSE";
            const commandWhere = {
                actorUserId_commandType_idempotencyKey: {
                    actorUserId: user.id,
                    commandType,
                    idempotencyKey: key,
                },
            };
            const previous = await tx.processedCommand.findUnique({
                where: commandWhere,
            });
            await tx.$queryRaw `SELECT id FROM driver_assignments WHERE id = ${id} AND "driverId" = ${driver.id} FOR UPDATE`;
            const assignment = await tx.driverAssignment.findFirst({
                where: { id, driverId: driver.id },
            });
            if (!assignment)
                throw new common_1.NotFoundException("Không tìm thấy phân công");
            if (previous) {
                if (previous.requestHash !== hash)
                    throw new common_1.ConflictException({
                        code: "IDEMPOTENCY_MISMATCH",
                        message: "Idempotency key đã được dùng cho nội dung khác",
                    });
                if (previous.status === "COMPLETED")
                    return previous.result;
                throw new common_1.ConflictException({
                    code: "COMMAND_IN_PROGRESS",
                    message: "Lệnh đang xử lý",
                });
            }
            await tx.$queryRaw `SELECT id FROM trips WHERE id = ${assignment.tripId} FOR SHARE`;
            const trip = await tx.trip.findUniqueOrThrow({
                where: { id: assignment.tripId },
                select: { id: true, status: true, version: true },
            });
            if (assignment.version !== dto.expectedVersion ||
                trip.version !== dto.expectedTripVersion)
                throw new common_1.ConflictException({
                    code: "VERSION_CONFLICT",
                    message: "Kế hoạch hoặc phân công đã thay đổi. Hãy tải lại",
                });
            if (assignment.status !== "ASSIGNED" || trip.status !== "DISPATCHED")
                throw new common_1.ConflictException({
                    code: "INVALID_TRANSITION",
                    message: "Phân công không còn cho phép nhận/từ chối",
                });
            const command = await tx.processedCommand.create({
                data: {
                    actorUserId: user.id,
                    commandType,
                    idempotencyKey: key,
                    requestHash: hash,
                    status: "PROCESSING",
                },
            });
            const updated = await tx.driverAssignment.update({
                where: { id },
                data: {
                    status,
                    respondedAt: new Date(),
                    rejectionReason: payload.reason,
                    version: { increment: 1 },
                },
                select: { id: true, status: true, version: true, respondedAt: true },
            });
            const result = {
                ...updated,
                respondedAt: updated.respondedAt?.toISOString() ?? null,
                tripId: trip.id,
                tripVersion: trip.version,
            };
            await tx.auditLog.create({
                data: {
                    entityType: "DriverAssignment",
                    entityId: id,
                    action: status,
                    performedBy: user.id,
                    actorUserId: user.id,
                    changeSummary: {
                        commandId: command.id,
                        from: "ASSIGNED",
                        to: status,
                        version: updated.version,
                        tripVersion: trip.version,
                    },
                },
            });
            await tx.outboxEvent.create({
                data: {
                    eventId: (0, crypto_1.randomUUID)(),
                    aggregateType: "DriverAssignment",
                    aggregateId: id,
                    aggregateVersion: updated.version,
                    eventType: status === "ACCEPTED"
                        ? "driver.assignment.accepted"
                        : "driver.assignment.rejected",
                    payload: {
                        assignmentId: id,
                        driverId: driver.id,
                        tripId: trip.id,
                        version: updated.version,
                        tripVersion: trip.version,
                    },
                },
            });
            await tx.processedCommand.update({
                where: { id: command.id },
                data: { status: "COMPLETED", result },
            });
            return result;
        });
    }
};
exports.DriverMobileService = DriverMobileService;
exports.DriverMobileService = DriverMobileService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        auth_service_1.AuthService])
], DriverMobileService);
function tripFieldsForList(trip) {
    const { stops: _stops, ...fields } = trip;
    return fields;
}
//# sourceMappingURL=driver-mobile.service.js.map