import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCompanyPermission, assertPermission, PermissionCode, Principal, tripFilter, planningOrderScope } from './access';
import { customerFilter } from './customer-access';
import { hubPlanningVehicleWhere } from '../hub/hub-planning';
import { hubOrderModeSelect, isHubOrder } from '../orders/hub-order-mode';

@Injectable()
export class ResourceAccess {
  constructor(private readonly prisma: PrismaService) {}
  async branch(user: Principal, permission: PermissionCode, id: string, db: Prisma.TransactionClient = this.prisma) {
    assertPermission(user, permission, id);
    if (!await db.branch.findFirst({ where: { id, active: true } })) throw new NotFoundException('Chi nhánh không tồn tại hoặc ngừng hoạt động');
  }
  async customer(user: Principal, id: string, branchId: string, db: Prisma.TransactionClient = this.prisma) {
    assertPermission(user, 'customers.read', branchId);
    // Membership changes take an exclusive customer lock; keep eligibility stable
    // until the enclosing order transaction commits.
    await db.$queryRaw`SELECT id FROM customers WHERE id = ${id} FOR SHARE`;
    const customer = await db.customer.findFirst({ where: { id, ...customerFilter(user, branchId) }, select: { id: true } });
    if (!customer) throw new ForbiddenException('Khách hàng không nằm trong quan hệ chi nhánh được phép');
  }
  async trip(user: Principal, id: string, permission: PermissionCode, db: Prisma.TransactionClient = this.prisma) {
    const trip = await db.trip.findFirst({ where: { id, ...tripFilter(user, permission) } });
    if (!trip) throw new NotFoundException('Chuyến không tồn tại hoặc ngoài phạm vi được cấp');
    return trip;
  }
  async tripInputs(user: Principal, branchId: string, input: { vehicleId: string; driverId?: string; orderIds: string[]; orderedStopIds?: string[]; hubLocationIds?: string[] }, db: Prisma.TransactionClient = this.prisma, companyWide = false) {
    if (companyWide) assertCompanyPermission(user, 'trips.plan');
    // Hold ownership stable until the enclosing write commits. Outside a transaction these
    // locks are advisory checks only; create/apply call again in their write transaction.
    await db.$queryRaw(Prisma.sql`SELECT id FROM vehicles WHERE id = ${input.vehicleId} FOR SHARE`);
    if (input.driverId) await db.$queryRaw(Prisma.sql`SELECT id FROM drivers WHERE id = ${input.driverId} FOR SHARE`);
    if (input.orderIds.length) await db.$queryRaw(Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(input.orderIds)}) ORDER BY id FOR SHARE`);
    await this.branch(user, 'trips.plan', branchId, db);
    const hubIds = [...new Set(input.hubLocationIds ?? [])].sort();
    if (hubIds.length) await db.$queryRaw(Prisma.sql`SELECT id FROM locations WHERE id IN (${Prisma.join(hubIds)}) ORDER BY id FOR SHARE`);
    const [vehicle, driver, orders, hubs] = await Promise.all([
      db.vehicle.findFirst({ where: { id: input.vehicleId, OR: [{ homeBranchId: branchId }, hubPlanningVehicleWhere(branchId)] } }),
      input.driverId ? db.driver.findFirst({ where: { id: input.driverId, homeBranchId: branchId } }) : Promise.resolve(true),
      db.order.findMany({ where: { id: { in: input.orderIds }, ...(companyWide ? {} : planningOrderScope(branchId)) }, select: { id: true, ...hubOrderModeSelect, stops: { select: { id: true } } } }),
      hubIds.length ? db.location.findMany({ where: { id: { in: hubIds }, type: 'CENTRAL_WAREHOUSE', active: true, managingBranch: { active: true } }, select: { id: true } }) : Promise.resolve([]),
    ]);
    if (!vehicle || !driver || orders.length !== new Set(input.orderIds).size) throw new ForbiddenException('Xe, tài xế hoặc đơn hàng ngoài phạm vi được cấp');
    if (vehicle.homeBranchId !== branchId && (!orders.length || !orders.every(isHubOrder))) {
      throw new ForbiddenException('Chỉ được dùng xe khác chi nhánh cho chuyến liên kho đã được duyệt quyền sử dụng.');
    }
    if (hubs.length !== hubIds.length) throw new ForbiddenException('Kho trung chuyển không hợp lệ hoặc ngừng hoạt động');
    const stopIds = new Set(orders.flatMap(o => o.stops.map(s => s.id)));
    if (input.orderedStopIds?.some(id => !stopIds.has(id))) throw new ForbiddenException('Điểm dừng không thuộc các đơn được chọn');
  }
}
