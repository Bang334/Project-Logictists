import { hubOrderWhere } from '../orders/hub-order-mode';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { grantAllows, isWarehouseGrant, PermissionCode, Principal } from '../auth/access';

export const hubExecutionTripFilter: Prisma.TripWhereInput = {
  stops: {
    some: { tasks: { some: { order: hubOrderWhere } } },
    every: { tasks: { every: { order: { is: hubOrderWhere } } } },
  },
};

export function warehouseFilter(user: Principal, permission: PermissionCode): Prisma.LocationWhereInput {
  const grants = user.grants.filter(g => grantAllows(g, permission) && (!user.selectedBranchId || g.scopeType === 'COMPANY' || g.branchId === user.selectedBranchId));
  if (grants.some(g => g.scopeType === 'COMPANY')) return user.selectedBranchId ? { managingBranchId: user.selectedBranchId } : {};
  const OR = grants.flatMap<Prisma.LocationWhereInput>(g => g.scopeType === 'LOCATION' && g.locationId
    ? [{ id: g.locationId, managingBranchId: g.branchId }]
    : g.scopeType === 'BRANCH' && g.branchId ? [{ managingBranchId: g.branchId }] : []);
  if (!OR.length) throw new ForbiddenException({ code: 'WAREHOUSE_SCOPE_DENIED', message: 'Không có quyền trong kho được yêu cầu.' });
  return { OR };
}

export async function requireWarehouse(tx: Prisma.TransactionClient, user: Principal, id: string, permission: PermissionCode) {
  await tx.$queryRaw`SELECT id FROM locations WHERE id=${id} FOR SHARE`;
  const warehouse = await tx.location.findFirst({ where: { id, active: true, type: 'CENTRAL_WAREHOUSE', managingBranch: { active: true }, ...warehouseFilter(user, permission) } });
  if (!warehouse) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND', message: 'Kho không tồn tại, đã ngừng hoạt động hoặc ngoài phạm vi.' });
  return warehouse;
}

export async function requireWarehouseIntakeOperator(tx: Prisma.TransactionClient, user: Principal, id: string) {
  if (!user.grants.some(grant => isWarehouseGrant(grant) && grant.locationId === id && grantAllows(grant, 'warehouses.receive'))) {
    throw new ForbiddenException('Chỉ nhân viên được phân công tại kho mới có quyền thực hiện.');
  }
  const warehouse = await requireWarehouse(tx, user, id, 'warehouses.receive');
  if (!warehouse.managingBranchId || !user.grants.some(grant => isWarehouseGrant(grant) && grant.locationId === id &&
    grant.branchId === warehouse.managingBranchId && grantAllows(grant, 'warehouses.receive'))) {
    throw new ForbiddenException('Phân công nhân viên kho không khớp chi nhánh quản lý.');
  }
  return { ...warehouse, managingBranchId: warehouse.managingBranchId };
}
