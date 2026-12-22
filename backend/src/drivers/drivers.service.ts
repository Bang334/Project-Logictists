import { Principal, branchFilter, assertPermission, tripFilter, hasPermission, driverWithHubAccount } from '../auth/access';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DriverStatus, LocationType, Prisma } from '@prisma/client';
import { isISO8601 } from 'class-validator';
import { EventsGateway } from '../events/events.gateway';
import { UpdateDriverDto } from './dto/update-driver.dto';
import { interval, minimumLicenseDate, uncoveredIntervals, zonedInterval } from '../fleet/availability';
import { hubDepartureLocation, planningDriverWhere, canPlanDriver, driverReturnDetails } from '../hub/hub-planning';
import { MANUAL_PLANNING_RADIUS_KM, manualPlanningDistanceKm } from '../trips/manual-planning-radius';
import { assertProfileVersion, assertStatusChangeAllowed, lockResourceProfile, nextProfileTimestamp } from '../vehicles/resource-profile';

import { fleetCommand } from '../fleet/fleet-command';
import { DecideManualShiftDto, RequestManualShiftDto } from './dto/manual-shift.dto';

const DRIVER_HOME_LOCATION_SELECT = {
  id: true,
  code: true,
  name: true,
  provinceCode: true,
  provinceName: true,
  warehouseRole: true,
} as const;

function listDriver<T extends { citizenId: string; licenseNumber: string; userId: string | null }>(row: T) {
  const { citizenId: _citizen, licenseNumber: _license, userId: _user, ...summary } = row;
  return { ...summary, eligibilityChecked: false };
}

@Injectable()
export class DriversService {
  constructor(private prisma: PrismaService, private events: EventsGateway) {}

  async findAll(
    user: Principal,
    branchId?: string,
    status?: DriverStatus,
    filters?: {
      from?: string;
      to?: string;
      availability?: string;
      licenseClass?: string;
      page?: number;
      limit?: number;
    },
  ) {
    const availability = filters?.availability?.toUpperCase();
    if (availability && !['ALL', 'FREE', 'BUSY'].includes(availability)) {
      throw new BadRequestException('availability chỉ chấp nhận ALL, FREE hoặc BUSY');
    }
    let fromDate: Date | undefined;
    let toDate: Date | undefined;
    if (filters?.from || filters?.to) {
      if (!filters.from || !filters.to) {
        throw new BadRequestException('Cần truyền đủ cả from và to để lọc lịch tài xế');
      }
      fromDate = new Date(filters.from);
      toDate = new Date(filters.to);
      if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate >= toDate) {
        throw new BadRequestException('Khoảng thời gian from/to không hợp lệ');
      }
    } else if (availability === 'FREE' || availability === 'BUSY') {
      throw new BadRequestException('Cần truyền khoảng thời gian from và to khi lọc FREE/BUSY');
    }

    const busyAssignmentWhere = fromDate && toDate ? {
      cancelledAt: null,
      trip: {
        status: { in: ['PLANNED' as const, 'DISPATCHED' as const, 'IN_PROGRESS' as const] },
        plannedStartTime: { lt: toDate },
        plannedEndTime: { gt: fromDate },
      },
    } : undefined;

    const where = {
      homeBranchId: branchFilter(user, 'drivers.read', branchId),
      ...(status ? { status } : {}),
      ...(filters?.licenseClass ? { licenseClass: filters.licenseClass } : {}),
      ...(busyAssignmentWhere && availability === 'FREE' ? { assignments: { none: busyAssignmentWhere } } : {}),
      ...(busyAssignmentWhere && availability === 'BUSY' ? { assignments: { some: busyAssignmentWhere } } : {}),
    };

    const hasPagination = filters?.page !== undefined || filters?.limit !== undefined;
    if (hasPagination) {
      const page = filters?.page ?? 1;
      const limit = filters?.limit ?? 20;
      if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new BadRequestException('Tham số phân trang page/limit không hợp lệ');
      }
      const [rows, total] = await this.prisma.$transaction([
        this.prisma.driver.findMany({
          where,
          include: {
            homeBranch: { select: { id: true, code: true, name: true } },
            homeLocation: { select: DRIVER_HOME_LOCATION_SELECT },
          },
          orderBy: { fullName: 'asc' },
          skip: (page - 1) * limit,
          take: limit,
        }),
        this.prisma.driver.count({ where }),
      ]);
      return { data: rows.map(listDriver), total, page, limit };
    }

    const rows = await this.prisma.driver.findMany({
      where,
      include: {
        homeBranch: {
          select: { id: true, code: true, name: true },
        },
        homeLocation: { select: DRIVER_HOME_LOCATION_SELECT },
      },
      orderBy: { fullName: 'asc' },
    });
    return rows.map(listDriver);
  }

  async findOne(id: string, user: Principal) {
    const result = await this.prisma.driver.findFirst({
      where: { id, homeBranchId: branchFilter(user, 'drivers.read') },
      include: {
        homeBranch: true,
        homeLocation: { select: DRIVER_HOME_LOCATION_SELECT },
        assignments: {
          where: { trip: tripFilter(user) },
          take: 5,
          orderBy: { createdAt: 'desc' },
          include: { trip: true },
        },
      },
    });
    if (!result) throw new NotFoundException('Tài nguyên không tồn tại hoặc ngoài phạm vi được cấp');
    return hasPermission(user, 'drivers.manage', result.homeBranchId) ? result : listDriver(result);
  }

  async getAvailable(user: Principal, branchId?: string, hubOnly = false, at?: string) {
    if (at !== undefined && (typeof at !== 'string' || !isISO8601(at, { strict: true, strictSeparator: true }) ||
        !/T.+(?:Z|[+-]\d{2}:\d{2})$/i.test(at) || !Number.isFinite(Date.parse(at)))) {
      throw new BadRequestException('Thời điểm xét tài xế cần ngày, giờ và múi giờ hợp lệ.');
    }
    const instant = at === undefined ? new Date() : new Date(at);
    const atInstant = { startsAt: { lte: instant }, endsAt: { gt: instant } };
    const scope = branchFilter(user, 'drivers.read', branchId);
    const branches = hubOnly ? await this.prisma.branch.findMany({ where: { id: scope, active: true }, select: { id: true } }) : [];
    const rows = await this.prisma.driver.findMany({
      where: {
        AND: [planningDriverWhere(hubOnly && at ? instant : undefined)],
        licenseExpiry: { gte: minimumLicenseDate(hubOnly ? instant : new Date()) },
        homeBranchId: scope,
        ...(hubOnly ? {
          OR: branches.map(branch => driverWithHubAccount(branch.id)),
          shifts: { some: { status: 'ACTIVE', ...atInstant } },
          NOT: { employee: { leaveRecords: { some: { approvalStatus: 'APPROVED', ...atInstant } } } },
        } : {}),
      },
      include: {
        homeBranch: true,
        homeLocation: { select: DRIVER_HOME_LOCATION_SELECT },
        ...driverReturnDetails(instant),
      },
    });
    return rows.filter(row => canPlanDriver(row, instant))
      .map(({ assignments: _assignments, shifts: _shifts, ...profile }) => listDriver(profile));
  }

  async manualPlanning(user: Principal, branchId: string, warehouseId: string, at: string, until: string) {
    assertPermission(user, 'trips.plan', branchId);
    branchFilter(user, 'drivers.read', branchId);
    const { start, end } = zonedInterval(at, until);
    return (await this.manualPlanningCandidates(this.prisma, branchId, warehouseId, start, end)).candidates;
  }

  private async manualPlanningCandidates(db: Prisma.TransactionClient, branchId: string, warehouseId: string, start: Date, end: Date, driverId?: string) {
    const depot = await db.location.findFirst({
      where: { id: warehouseId, ...hubDepartureLocation, managingBranchId: branchId },
      select: { latitude: true, longitude: true, address: true },
    });
    if (!depot) throw new NotFoundException('Kho xuất phát không thuộc phạm vi lập kế hoạch.');
    const overlap = { startsAt: { lt: end }, endsAt: { gt: start } };
    const rows = await db.driver.findMany({
      where: {
        id: driverId,
        ...driverWithHubAccount(branchId),
        status: DriverStatus.AVAILABLE,
        licenseExpiry: { gte: minimumLicenseDate(new Date(end.getTime() - 1)) },
        employee: {
          branchId, employmentStatus: 'ACTIVE',
          leaveRecords: { none: { ...overlap, approvalStatus: 'APPROVED' } },
        },
        reservations: { none: { ...overlap, status: { in: ['HELD', 'ACTIVE'] } } },
        assignments: { none: { startTime: { lt: end }, endTime: { gt: start },
          trip: { status: { in: ['PLANNED', 'DISPATCHED', 'IN_PROGRESS'] } } } },
      },
      select: {
        id: true, fullName: true, licenseClass: true,
        homeLocation: { select: { active: true, latitude: true, longitude: true } },
        shifts: { where: { ...overlap, status: 'ACTIVE' }, orderBy: { startsAt: 'asc' } },
      },
      orderBy: { fullName: 'asc' },
    });
    const candidates = rows.flatMap(({ id, fullName, licenseClass, homeLocation, shifts }) => {
      const shift = shifts.find(row => row.startsAt <= start);
      const point = shift?.readyAt && shift.readyAddress && shift.readyAt <= start
        && shift.readyLatitude !== null && shift.readyLongitude !== null
        ? { latitude: shift.readyLatitude, longitude: shift.readyLongitude }
        : !shift && homeLocation?.active ? homeLocation : null;
      if (!point) return [];
      const distanceKm = manualPlanningDistanceKm(point, depot);
      if (distanceKm > MANUAL_PLANNING_RADIUS_KM) return [];
      const shiftGaps = uncoveredIntervals(shifts, start, end);
      return [{ id, fullName, licenseClass, distanceKm, eligibility: shiftGaps.length ? 'NEEDS_SHIFT' : 'COVERED', shiftGaps }];
    });
    return { candidates, depot };
  }

  async manualShiftRequests(user: Principal, branchId: string) {
    const approver = hasPermission(user, 'trips.approve', branchId);
    if (!approver) assertPermission(user, 'trips.plan', branchId);
    await this.requireManualShiftStorage();
    return this.prisma.manualDriverShiftRequest.findMany({
      where: { branchId, ...(approver ? { status: 'PENDING' } : { requestedById: user.id }) },
      select: { id: true, driverId: true, warehouseId: true, startsAt: true, endsAt: true, status: true, reason: true,
        driver: { select: { fullName: true } }, warehouse: { select: { name: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50,
    });
  }

  async requestManualShift(user: Principal, dto: RequestManualShiftDto, key?: string) {
    assertPermission(user, 'trips.plan', dto.branchId);
    await this.requireManualShiftStorage();
    const { start, end } = interval(dto.startsAt, dto.endsAt);
    return fleetCommand(this.prisma, user, 'MANUAL_DRIVER_SHIFT_REQUEST', key, dto, async tx => {
      await lockResourceProfile(tx, 'driver', dto.driverId);
      const { candidates } = await this.manualPlanningCandidates(tx, dto.branchId, dto.warehouseId, start, end, dto.driverId);
      if (candidates[0]?.eligibility !== 'NEEDS_SHIFT') {
        throw new ConflictException('Tài xế không còn đủ điều kiện để gửi yêu cầu bổ sung ca.');
      }
      const existing = await tx.manualDriverShiftRequest.findFirst({ where: {
        driverId: dto.driverId, warehouseId: dto.warehouseId, startsAt: start, endsAt: end, status: 'PENDING',
      }, select: { id: true } });
      if (existing) throw new ConflictException('Đã có yêu cầu chờ duyệt cho tài xế, kho và khung giờ này.');
      const request = await tx.manualDriverShiftRequest.create({ data: {
        branchId: dto.branchId, warehouseId: dto.warehouseId, driverId: dto.driverId,
        startsAt: start, endsAt: end, reason: dto.reason, requestedById: user.id,
      }, select: { id: true } });
      return request.id;
    }, (tx, id) => tx.manualDriverShiftRequest.findFirstOrThrow({
      where: { id, branchId: dto.branchId, requestedById: user.id }, select: { id: true, status: true },
    }));
  }

  async decideManualShift(user: Principal, id: string, dto: DecideManualShiftDto, key?: string) {
    assertPermission(user, 'trips.approve', dto.branchId);
    if (dto.decision === 'APPROVED' && !dto.readyAtWarehouse) {
      throw new BadRequestException('Cần xác nhận tài xế có thể nhận việc tại kho đúng giờ.');
    }
    await this.requireManualShiftStorage();
    return fleetCommand(this.prisma, user, 'MANUAL_DRIVER_SHIFT_DECISION', key, { id, ...dto }, async tx => {
      const where = { id, branchId: dto.branchId };
      const request = await tx.manualDriverShiftRequest.findFirst({ where });
      if (!request) throw new NotFoundException('Không tìm thấy yêu cầu ca trong chi nhánh.');
      await lockResourceProfile(tx, 'driver', request.driverId);
      const current = await tx.manualDriverShiftRequest.findFirstOrThrow({ where });
      if (current.status !== 'PENDING') throw new ConflictException('Yêu cầu đã được xử lý.');
      let shiftId: string | undefined;
      if (dto.decision === 'APPROVED') {
        const { candidates, depot } = await this.manualPlanningCandidates(tx, request.branchId, request.warehouseId,
          request.startsAt, request.endsAt, request.driverId);
        if (candidates[0]?.eligibility !== 'NEEDS_SHIFT') {
          throw new ConflictException('Tài xế không còn đủ điều kiện bổ sung ca. Từ chối yêu cầu hoặc đối soát lại lịch.');
        }
        for (const gap of candidates[0].shiftGaps) {
          const shift = await tx.driverShift.create({ data: {
            driverId: request.driverId, ...gap, recordedById: user.id, reason: request.reason,
            ...(gap.startsAt.getTime() === request.startsAt.getTime() ? {
              readyAt: gap.startsAt, readyAddress: depot.address,
              readyLatitude: depot.latitude, readyLongitude: depot.longitude,
            } : {}),
          }, select: { id: true } });
          shiftId ??= shift.id;
          await tx.auditLog.create({ data: {
            entityType: 'DriverShift', entityId: shift.id, action: 'CREATE', performedBy: user.fullName, actorUserId: user.id,
            changeSummary: { auditBranchIds: [request.branchId], requestId: id, driverId: request.driverId, reason: request.reason },
          } });
        }
        const driver = await tx.driver.findUniqueOrThrow({ where: { id: request.driverId }, select: { updatedAt: true } });
        await tx.driver.update({ where: { id: request.driverId }, data: { updatedAt: nextProfileTimestamp(driver.updatedAt) } });
      }
      await tx.manualDriverShiftRequest.update({ where: { id }, data: {
        status: dto.decision, decidedById: user.id, decidedAt: new Date(), shiftId,
      } });
      return id;
    }, (tx, id) => tx.manualDriverShiftRequest.findFirstOrThrow({
      where: { id, branchId: dto.branchId }, select: { id: true, status: true },
    }));
  }

  private async requireManualShiftStorage() {
    const [storage] = await this.prisma.$queryRaw<Array<{ ready: boolean }>>`
      SELECT to_regclass('public.manual_driver_shift_requests') IS NOT NULL AS ready
    `;
    if (!storage?.ready) {
      throw new ServiceUnavailableException({
        code: 'MANUAL_SHIFT_STORAGE_UNAVAILABLE',
        message: 'Môi trường này chưa bật duyệt ca bổ sung.',
      });
    }
  }

  async update(
    id: string,
    dto: UpdateDriverDto,
    user: Principal,
  ) {
    assertPermission(user, 'drivers.manage');
    const result = await this.prisma.$transaction(async tx => {
      await lockResourceProfile(tx, 'driver', id);
      const driver = await tx.driver.findUnique({
        where: { id },
      });

      if (!driver) {
        throw new NotFoundException(`Không tìm thấy tài xế với ID ${id}`);
      }

      assertPermission(user, 'drivers.manage', driver.homeBranchId);
      assertProfileVersion(driver.updatedAt, dto.expectedUpdatedAt);
      if (dto.homeBranchId !== undefined) {
        if (dto.homeBranchId !== driver.homeBranchId) await assertStatusChangeAllowed(tx, 'driver', id);
        assertPermission(user, 'drivers.manage', dto.homeBranchId);
        if (!await tx.branch.findFirst({ where: { id: dto.homeBranchId, active: true } })) throw new NotFoundException('Chi nhánh không tồn tại hoặc đã ngừng hoạt động');
      }
      if (dto.status !== undefined && dto.status !== driver.status) await assertStatusChangeAllowed(tx, 'driver', id);
      let resolvedHomeProvince =
        dto.homeProvinceCode !== undefined
          ? dto.homeProvinceCode?.trim().toUpperCase() || null
          : undefined;
      if (dto.homeLocationId !== undefined && dto.homeLocationId !== null) {
        const homeLoc = await tx.location.findUnique({
          where: { id: dto.homeLocationId },
          select: { id: true, type: true, active: true, provinceCode: true },
        });
        if (!homeLoc || !homeLoc.active || homeLoc.type !== LocationType.CENTRAL_WAREHOUSE) {
          throw new BadRequestException(
            'Kho đỗ gốc của tài xế phải là kho trung tâm đang hoạt động',
          );
        }
        if (resolvedHomeProvince === undefined && homeLoc.provinceCode) {
          resolvedHomeProvince = homeLoc.provinceCode.trim().toUpperCase();
        }
      }
      if (driver.userId && dto.homeBranchId && dto.homeBranchId !== driver.homeBranchId) {
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${driver.userId} FOR UPDATE`;
        const account = await tx.user.findUniqueOrThrow({ where: { id: driver.userId } });
        const scopes = await tx.userRoleScope.findMany({ where: { userId: driver.userId, scopeType: 'BRANCH', branchId: driver.homeBranchId, active: true, role: { code: 'DRIVER' } } });
        // Transfer only a currently granted scope. A previously revoked grant stays revoked.
        for (const scope of scopes) {
          await tx.userRoleScope.update({ where: { id: scope.id }, data: { active: false } });
          await tx.userRoleScope.upsert({ where: { userId_roleId_scopeType_branchId: { userId: driver.userId, roleId: scope.roleId, scopeType: 'BRANCH', branchId: dto.homeBranchId } },
            create: { userId: driver.userId, roleId: scope.roleId, scopeType: 'BRANCH', branchId: dto.homeBranchId }, update: { active: true } });
        }
        await tx.user.update({ where: { id: driver.userId }, data: { updatedAt: nextProfileTimestamp(account.updatedAt) } });
        await tx.authSession.updateMany({ where: { userId: driver.userId, revokedAt: null }, data: { revokedAt: new Date() } });
        await tx.auditLog.create({ data: { entityType: 'User', entityId: driver.userId, action: 'DRIVER_SCOPE_TRANSFERRED', performedBy: user.id, actorUserId: user.id, changeSummary: { fromBranchId: driver.homeBranchId, toBranchId: dto.homeBranchId, transferredScopes: scopes.length } } });
      }
      if (driver.employeeId && [dto.fullName, dto.phone, dto.citizenId, dto.homeBranchId].some(value => value !== undefined)) {
        await tx.$queryRaw`SELECT id FROM employees WHERE id = ${driver.employeeId} FOR UPDATE`;
        const employee = await tx.employee.findUniqueOrThrow({ where: { id: driver.employeeId } });
        if ((dto.fullName !== undefined && employee.fullName !== driver.fullName) ||
            (dto.phone !== undefined && employee.phone !== driver.phone) ||
            (dto.citizenId !== undefined && employee.citizenId !== driver.citizenId) ||
            (dto.homeBranchId !== undefined && employee.branchId !== driver.homeBranchId)) {
          throw new ConflictException({ code: 'EMPLOYEE_PROFILE_CONFLICT', message: 'Hồ sơ nhân viên và tài xế chưa đồng nhất. Cần đối chiếu Employee trước khi sửa.' });
        }
        await tx.employee.update({ where: { id: driver.employeeId }, data: {
          ...(dto.fullName ? { fullName: dto.fullName.trim() } : {}),
          ...(dto.phone ? { phone: dto.phone.trim() } : {}),
          ...(dto.citizenId ? { citizenId: dto.citizenId.trim() } : {}),
          ...(dto.homeBranchId ? { branchId: dto.homeBranchId } : {}),
          version: { increment: 1 },
        } });
      }
      const updated = await tx.driver.update({
        where: { id },
        data: {
          updatedAt: nextProfileTimestamp(driver.updatedAt),
          ...(dto.fullName ? { fullName: dto.fullName.trim() } : {}),
          ...(dto.phone ? { phone: dto.phone.trim() } : {}),
          ...(dto.citizenId ? { citizenId: dto.citizenId.trim() } : {}),
          ...(dto.licenseNumber ? { licenseNumber: dto.licenseNumber.trim() } : {}),
          ...(dto.licenseClass ? { licenseClass: dto.licenseClass.trim() } : {}),
          ...(dto.licenseExpiry ? { licenseExpiry: new Date(dto.licenseExpiry) } : {}),
          ...(dto.homeBranchId ? { homeBranchId: dto.homeBranchId } : {}),
          ...(dto.homeLocationId !== undefined ? { homeLocationId: dto.homeLocationId } : {}),
          ...(resolvedHomeProvince !== undefined ? { homeProvinceCode: resolvedHomeProvince } : {}),
          ...(dto.strictHomeLocation !== undefined
            ? { strictHomeLocation: dto.strictHomeLocation }
            : {}),
          ...(dto.allowsOvernight !== undefined
            ? { allowsOvernight: dto.allowsOvernight }
            : {}),
          ...(dto.fixedSalaryMonthly !== undefined
            ? { fixedSalaryMonthly: dto.fixedSalaryMonthly }
            : {}),
          ...(dto.tripBasePay !== undefined
            ? { tripBasePay: dto.tripBasePay }
            : {}),
          ...(dto.perKmPay !== undefined
            ? { perKmPay: dto.perKmPay }
            : {}),
          ...(dto.status ? { status: dto.status } : {}),
        },
        include: {
          homeBranch: {
            select: { id: true, code: true, name: true },
          },
          homeLocation: { select: DRIVER_HOME_LOCATION_SELECT },
        },
      });
      await tx.auditLog.create({ data: { entityType: 'Driver', entityId: id, action: 'UPDATE', performedBy: user.id, actorUserId: user.id,
        changeSummary: { auditBranchIds: [...new Set([driver.homeBranchId, updated.homeBranchId])], fields: Object.keys(dto).filter(key => key !== 'expectedUpdatedAt'), fromVersion: driver.updatedAt.toISOString(), toVersion: updated.updatedAt.toISOString() } } });
      return { updated, disconnectUserId: dto.homeBranchId && dto.homeBranchId !== driver.homeBranchId ? driver.userId : null };
    });
    if (result.disconnectUserId) this.events.disconnectUser(result.disconnectUserId);
    return result.updated;
  }
}

