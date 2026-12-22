import { Principal, branchFilter, assertPermission, requireBranch, tripFilter } from '../auth/access';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { VehicleStatus, LocationType, Prisma } from '@prisma/client';
import { UpdateVehicleDto } from './dto/update-vehicle.dto';
import { flattenVehicleType } from './vehicle-capabilities';
import { assertProfileVersion, assertStatusChangeAllowed, lockResourceProfile, nextProfileTimestamp } from './resource-profile';
import { hasHubDoorMeasurements, hubDepartureLocation, hubPlanningVehicleWhere, hubReleaseHistory, canReuseHubVehicle, hubVehicleDeparture, hubVehiclePresenceSelect, matchingHubVehicleApproval, vehicleWithoutReleasedHubTrip } from '../hub/hub-planning';
import { ApproveHubVehicleUseDto } from './dto/approve-hub-vehicle-use.dto';
import { fleetCommand } from '../fleet/fleet-command';
import { isZonedTimestamp, zonedInterval } from '../fleet/availability';

const HOME_DEPOT_SUMMARY_SELECT = {
  id: true,
  code: true,
  name: true,
  address: true,
  latitude: true,
  longitude: true,
} as const;

@Injectable()
export class VehiclesService {
  constructor(private prisma: PrismaService) {}

  async findAll(user: Principal, branchId?: string, status?: VehicleStatus) {
    const vehicles = await this.prisma.vehicle.findMany({
      where: {
        homeBranchId: branchFilter(user, 'vehicles.read', branchId),
        ...(status ? { status } : {}),
      },
      include: {
        homeBranch: {
          select: { id: true, code: true, name: true },
        },
        homeDepotLocation: { select: HOME_DEPOT_SUMMARY_SELECT },
        vehicleTypeRecord: true,
      },
      orderBy: { plateNumber: 'asc' },
    });
    return vehicles.map(flattenVehicleType);
  }

  async findOne(id: string, user: Principal) {
    const result = await this.prisma.vehicle.findFirst({
      where: { id, homeBranchId: branchFilter(user, 'vehicles.read') },
      include: {
        homeBranch: true,
        homeDepotLocation: { select: HOME_DEPOT_SUMMARY_SELECT },
        vehicleTypeRecord: true,
        trips: {
          where: tripFilter(user),
          take: 5,
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!result) throw new NotFoundException('Tài nguyên không tồn tại hoặc ngoài phạm vi được cấp');
    return flattenVehicleType(result);
  }

  async getAvailable(user: Principal, branchId?: string, hubOnly = false, at?: string, until?: string, planningAt?: string) {
    if (planningAt !== undefined && (!hubOnly || at !== undefined || until !== undefined ||
        !isZonedTimestamp(planningAt) || !Number.isFinite(Date.parse(planningAt)))) {
      throw new BadRequestException('Mốc lập kế hoạch xe không hợp lệ.');
    }
    const scope = branchFilter(user, 'vehicles.read', branchId);
    const window = hubOnly && (at !== undefined || until !== undefined) ? zonedInterval(at, until) : null;
    const departureAt = planningAt ? new Date(planningAt) : undefined;
    const overlaps = window && { startsAt: { lt: window.end }, endsAt: { gt: window.start } };
    const vehicles = await this.prisma.vehicle.findMany({
      where: hubOnly ? {
        ...hubPlanningVehicleWhere(scope, departureAt),
        ...(window && overlaps ? {
          AND: [
            { reservations: { none: { ...overlaps, status: { in: ['HELD', 'ACTIVE'] } } } },
            { unavailability: { none: { status: 'ACTIVE', startsAt: overlaps.startsAt,
              OR: [{ endsAt: null }, { endsAt: overlaps.endsAt }] } } },
            { trips: { none: { status: 'PLANNED', plannedStartTime: { lt: window.end }, plannedEndTime: { gt: window.start } } } },
          ],
        } : {}),
      } : { status: VehicleStatus.AVAILABLE, homeBranchId: scope },
      include: {
        trips: hubReleaseHistory,
        homeBranch: true,
        vehicleTypeRecord: true,
        homeDepotLocation: { select: { ...HOME_DEPOT_SUMMARY_SELECT, active: true, type: true, managingBranchId: true } },
        warehousePresenceLocation: { select: hubVehiclePresenceSelect },
        hubUseApprovals: { where: { tripId: null, ownerBranch: { active: true } } },
      },
      ...(hubOnly ? { orderBy: [{ warehousePresenceLocation: { code: 'asc' } }, { warehousePresentSince: 'asc' }, { plateNumber: 'asc' }] } : {}),
    });
    return vehicles.flatMap(({ hubUseApprovals, warehousePresenceLocation, trips, ...profile }) => {
      if (departureAt && !canReuseHubVehicle(profile.warehousePresenceLocationId, trips ?? [], departureAt)) return [];
      if (!hubOnly) return [flattenVehicleType(profile)];
      const vehicle = { ...profile, warehousePresenceLocation };
      const departure = hubVehicleDeparture(vehicle);
      if (!departure || !hasHubDoorMeasurements(vehicle.vehicleTypeRecord) ||
        (departure.branchId !== vehicle.homeBranchId && !matchingHubVehicleApproval(vehicle, hubUseApprovals))) return [];
      const { managingBranch: _branch, ...planningDepotLocation } = departure.location;
      return [{ ...flattenVehicleType(profile), planningDepotLocation }];
    });
  }

  async getHubUseApprovals(user: Principal, branchId?: string) {
    const ownerBranchId = requireBranch(user, 'trips.approve', branchId);
    const vehicles = await this.prisma.vehicle.findMany({
      where: { homeBranchId: ownerBranchId, status: 'AVAILABLE', ...vehicleWithoutReleasedHubTrip,
        warehousePresenceLocation: { ...hubDepartureLocation, managingBranchId: { not: ownerBranchId } } },
      include: {
        warehousePresenceLocation: { select: hubVehiclePresenceSelect },
        hubUseApprovals: { include: { trip: { select: { status: true, actualStartTime: true, tripNumber: true } } }, orderBy: { approvedAt: 'desc' } },
      },
      orderBy: { plateNumber: 'asc' },
    });
    return vehicles.flatMap(vehicle => {
      const departure = hubVehicleDeparture(vehicle);
      if (!departure) return [];
      const active = matchingHubVehicleApproval(vehicle, vehicle.hubUseApprovals);
      const assigned = vehicle.hubUseApprovals.find(approval => approval.trip &&
        (approval.trip.status !== 'CANCELLED' || approval.trip.actualStartTime) && !!matchingHubVehicleApproval(vehicle, [approval], approval.tripId));
      return [{ id: vehicle.id, plateNumber: vehicle.plateNumber, locationId: departure.location.id,
        locationName: departure.location.name, warehousePresentSince: departure.since,
        approvedAt: active?.approvedAt ?? assigned?.approvedAt ?? null, tripNumber: assigned?.trip?.tripNumber ?? null }];
    });
  }

  async approveHubUse(user: Principal, id: string, dto: ApproveHubVehicleUseDto, key?: string) {
    return fleetCommand(this.prisma, user, 'HUB_VEHICLE_USE_APPROVAL', key, { id, ...dto }, async tx => {
      await lockResourceProfile(tx, 'vehicle', id);
      const vehicle = await tx.vehicle.findUnique({ where: { id }, include: { warehousePresenceLocation: { select: hubVehiclePresenceSelect } } });
      if (!vehicle) throw new NotFoundException('Không tìm thấy xe.');
      assertPermission(user, 'trips.approve', vehicle.homeBranchId);
      const departure = hubVehicleDeparture(vehicle);
      if (vehicle.status !== 'AVAILABLE' || !departure || departure.branchId === vehicle.homeBranchId ||
        departure.location.id !== dto.locationId || departure.since.getTime() !== Date.parse(dto.warehousePresentSince) ||
        !await tx.vehicle.count({ where: { id, homeBranch: { active: true }, ...vehicleWithoutReleasedHubTrip } })) {
        throw new ConflictException('Xe đã đổi vị trí hoặc chưa sẵn sàng ở kho khác chi nhánh. Tải lại danh sách.');
      }
      const where = { vehicleId: id, ownerBranchId: vehicle.homeBranchId, recipientBranchId: departure.branchId,
        locationId: departure.location.id, warehousePresentSince: departure.since };
      const existing = await tx.hubVehicleUseApproval.findFirst({ where: { ...where, OR: [
        { tripId: null }, { trip: { OR: [{ status: { not: 'CANCELLED' } }, { actualStartTime: { not: null } }] } },
      ] } });
      if (existing) return existing.id;
      const approval = await tx.hubVehicleUseApproval.create({ data: { ...where, approvedById: user.id } });
      return approval.id;
    }, async (tx, approvalId) => {
      const approval = await tx.hubVehicleUseApproval.findUniqueOrThrow({ where: { id: approvalId } });
      assertPermission(user, 'trips.approve', approval.ownerBranchId);
      return approval;
    });
  }

  async findTypes() {
    return this.prisma.vehicleType.findMany({
      where: { active: true },
      orderBy: [{ payloadCapacityKg: 'asc' }, { name: 'asc' }],
    });
  }

  async update(
    id: string,
    dto: UpdateVehicleDto,
    user: Principal,
  ) {
    assertPermission(user, 'vehicles.manage');
    return this.prisma.$transaction(async tx => {
      await lockResourceProfile(tx, 'vehicle', id);
      const vehicle = await tx.vehicle.findUnique({
        where: { id },
      });

      if (!vehicle) {
        throw new NotFoundException(`Không tìm thấy xe tải với ID ${id}`);
      }

      assertPermission(user, 'vehicles.manage', vehicle.homeBranchId);
      assertProfileVersion(vehicle.updatedAt, dto.expectedUpdatedAt);
      if (dto.homeBranchId !== undefined) {
        if (dto.homeBranchId !== vehicle.homeBranchId) await assertStatusChangeAllowed(tx, 'vehicle', id);
        assertPermission(user, 'vehicles.manage', dto.homeBranchId);
        if (!await tx.branch.findFirst({ where: { id: dto.homeBranchId, active: true } })) throw new BadRequestException('Chi nhánh không tồn tại hoặc đã ngừng hoạt động');
      }
      if (dto.status !== undefined && dto.status !== vehicle.status) await assertStatusChangeAllowed(tx, 'vehicle', id);
      if (dto.vehicleTypeId !== undefined) {
        const type = await tx.vehicleType.findFirst({
          where: { id: dto.vehicleTypeId, active: true },
        });
        if (!type || ![type.payloadCapacityKg, type.lengthCm, type.widthCm, type.heightCm, type.volumeCapacityM3].every(n => Number.isFinite(n) && n > 0)) {
          throw new BadRequestException('Loại xe không tồn tại hoặc đã ngừng sử dụng');
        }
      }
      const targetDepotId = await this.resolveTargetHomeDepot(vehicle.homeDepotLocationId, vehicle.homeBranchId, dto.homeBranchId ?? vehicle.homeBranchId, dto.homeDepotLocationId, tx);
      const updated = await tx.vehicle.update({
        where: { id },
        data: {
          updatedAt: nextProfileTimestamp(vehicle.updatedAt),
          ...(dto.plateNumber ? { plateNumber: dto.plateNumber.trim().toUpperCase() } : {}),
          ...(dto.model ? { model: dto.model.trim() } : {}),
          ...(dto.vehicleTypeId ? { vehicleTypeId: dto.vehicleTypeId } : {}),
          ...(dto.homeBranchId ? { homeBranchId: dto.homeBranchId } : {}),
          homeDepotLocationId: targetDepotId,
          ...(dto.status ? { status: dto.status } : {}),
        },
        include: {
          homeBranch: {
            select: { id: true, code: true, name: true },
          },
          homeDepotLocation: { select: HOME_DEPOT_SUMMARY_SELECT },
          vehicleTypeRecord: true,
        },
      });
      await tx.auditLog.create({ data: { entityType: 'Vehicle', entityId: id, action: 'UPDATE', performedBy: user.id, actorUserId: user.id,
        changeSummary: { auditBranchIds: [...new Set([vehicle.homeBranchId, updated.homeBranchId])], fields: Object.keys(dto).filter(key => key !== 'expectedUpdatedAt'), fromVersion: vehicle.updatedAt.toISOString(), toVersion: updated.updatedAt.toISOString() } } });
      return flattenVehicleType(updated);
    });
  }

  /**
   * Kho đỗ phải là kho trung tâm đang hoạt động của chi nhánh gốc vì đây là
   * điểm xuất phát khi lập lịch. Đổi chi nhánh mà không chọn kho mới sẽ bị từ chối
   * để không giữ lại kho của chi nhánh cũ.
   */
  private async resolveTargetHomeDepot(
    currentDepotId: string | null,
    currentBranchId: string,
    targetBranchId: string,
    requestedDepotId: string | undefined,
    tx: Prisma.TransactionClient,
  ): Promise<string | null> {
    if (requestedDepotId === undefined) {
      if (targetBranchId !== currentBranchId && currentDepotId) {
        throw new BadRequestException(
          'Khi điều chuyển xe sang chi nhánh khác phải chọn kho đỗ thuộc chi nhánh mới',
        );
      }
      return currentDepotId;
    }

    const depot = await tx.location.findUnique({
      where: { id: requestedDepotId },
      select: { id: true, type: true, active: true, managingBranchId: true },
    });
    if (
      !depot ||
      !depot.active ||
      depot.type !== LocationType.CENTRAL_WAREHOUSE ||
      depot.managingBranchId !== targetBranchId
    ) {
      throw new BadRequestException(
        'Kho đỗ phải là kho trung tâm đang hoạt động thuộc chi nhánh gốc của xe',
      );
    }
    return depot.id;
  }
}
