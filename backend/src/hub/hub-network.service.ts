import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Principal, assertPermission } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { HubCommandService, hubJson } from './hub-command.service';
import { HubBranchRegionDto, HubPageDto, HubWarehouseProvinceDto } from './hub.dto';
import { assertProvinceBranch, provinceRegion } from './hub-geography';

function authorizeNetwork(user: Principal) {
  assertPermission(user, 'warehouses.manage');
  assertPermission(user, 'branches.manage');
}
function assertVersion(actual: Date, expected: string) {
  if (actual.toISOString() !== new Date(expected).toISOString()) throw new ConflictException({ code: 'VERSION_CONFLICT', message: 'Cấu hình đã thay đổi. Tải lại trước khi lưu.' });
}

@Injectable()
export class HubNetworkService {
  constructor(private readonly prisma: PrismaService, private readonly commands: HubCommandService) {}

  async regions(user: Principal) {
    authorizeNetwork(user);
    return this.prisma.region.findMany({ select: { id: true, code: true, name: true, active: true }, orderBy: { code: 'asc' } });
  }
  async branches(user: Principal, page: HubPageDto) {
    authorizeNetwork(user);
    const where = page.branchId ? { id: page.branchId } : {};
    const [total, items] = await this.prisma.$transaction([this.prisma.branch.count({ where }), this.prisma.branch.findMany({ where,
      select: { id: true, code: true, name: true, active: true, regionId: true, updatedAt: true,
        _count: { select: { managedLocations: { where: { type: 'CENTRAL_WAREHOUSE', active: true } } } } },
      orderBy: [{ code: 'asc' }, { id: 'asc' }], skip: (page.page - 1) * page.pageSize, take: page.pageSize })]);
    return { total, items, page: page.page, pageSize: page.pageSize };
  }
  setRegion(user: Principal, id: string, dto: HubBranchRegionDto, key?: string) {
    return this.commands.run(user, 'HUB_BRANCH_REGION', key, { id, ...dto }, async (_tx, current) => { authorizeNetwork(current); }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM branches WHERE id=${id} FOR UPDATE`;
      const branch = await tx.branch.findUnique({ where: { id } });
      if (!branch) throw new NotFoundException('Không tìm thấy chi nhánh.');
      if (!branch.active) throw new BadRequestException('Chi nhánh đã ngừng hoạt động.');
      assertVersion(branch.updatedAt, dto.expectedUpdatedAt);
      // Serialize concurrent assignments to the same region before checking its active branch.
      await tx.$queryRaw`SELECT id FROM regions WHERE id=${dto.regionId} FOR UPDATE`;
      const region = await tx.region.findFirst({ where: { id: dto.regionId, active: true } });
      if (!region) throw new BadRequestException('Miền không tồn tại hoặc đã ngừng hoạt động.');
      const warehouses = await tx.location.findMany({ where: { type: 'CENTRAL_WAREHOUSE', managingBranchId: id }, select: { provinceCode: true } });
      if (warehouses.some(w => !w.provinceCode || provinceRegion(w.provinceCode).regionCode !== region.code || provinceRegion(w.provinceCode).branchCode !== branch.code)) {
        throw new ConflictException({ code: 'HUB_BRANCH_WAREHOUSE_REGION_CONFLICT', message: 'Miền mới không phù hợp các kho hiện hữu. Cần đối soát trước khi đổi miền.' });
      }
      if (await tx.branch.findFirst({ where: { id: { not: id }, regionId: dto.regionId, active: true }, select: { id: true } })) throw new ConflictException({ code: 'HUB_REGION_HAS_ACTIVE_BRANCH', message: 'Miền đã có một chi nhánh hoạt động. Cần xử lý hợp nhất trước khi gán lại.' });
      const result = await tx.branch.update({ where: { id }, data: { regionId: dto.regionId, updatedAt: new Date(Math.max(Date.now(), branch.updatedAt.getTime() + 1)) } });
      await tx.auditLog.create({ data: { entityType: 'Branch', entityId: id, action: 'HUB_BRANCH_REGION_UPDATED', actorUserId: current.id, performedBy: current.id,
        changeSummary: { commandId, previousRegionId: branch.regionId, regionId: dto.regionId } } });
      return hubJson({ id: result.id, regionId: result.regionId, updatedAt: result.updatedAt });
    });
  }
  setProvince(user: Principal, id: string, dto: HubWarehouseProvinceDto, key?: string) {
    return this.commands.run(user, 'HUB_WAREHOUSE_PROVINCE', key, { id, ...dto }, async (_tx, current) => { authorizeNetwork(current); }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM locations WHERE id=${id} FOR UPDATE`;
      const warehouse = await tx.location.findFirst({ where: { id, type: 'CENTRAL_WAREHOUSE', active: true, managingBranch: { active: true } } });
      if (!warehouse) throw new NotFoundException('Không tìm thấy kho vận tải đang hoạt động.');
      assertVersion(warehouse.updatedAt, dto.expectedUpdatedAt);
      const { provinceCode } = await assertProvinceBranch(tx, dto.provinceCode, warehouse.managingBranchId);
      // Province metadata does not move stock or rewrite order/trip address snapshots.
      const result = await tx.location.update({ where: { id }, data: { provinceCode, updatedAt: new Date(Math.max(Date.now(), warehouse.updatedAt.getTime() + 1)) } });
      await tx.auditLog.create({ data: { entityType: 'Location', entityId: id, action: 'HUB_WAREHOUSE_PROVINCE_UPDATED', actorUserId: current.id, performedBy: current.id,
        changeSummary: { commandId, previousProvinceCode: warehouse.provinceCode, provinceCode } } });
      return hubJson({ id: result.id, provinceCode: result.provinceCode, updatedAt: result.updatedAt });
    });
  }
}
