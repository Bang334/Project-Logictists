import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { HubOrderQueryDto } from './hub.dto';

export function hubOrderQuery(query: HubOrderQueryDto, scope: 'OWN' | 'READY' = 'OWN'): Prisma.OrderWhereInput {
  if (scope === 'READY' && query.customerId) {
    throw new BadRequestException({ code: 'HUB_READY_CUSTOMER_FILTER_UNAVAILABLE', message: 'Danh sách READY tìm theo mã đơn. Lọc theo khách hàng ở danh sách thuộc chi nhánh.' });
  }
  const start = query.createdFrom ? new Date(query.createdFrom) : undefined;
  const end = query.createdTo ? new Date(query.createdTo) : undefined;
  if (start && end && (end <= start || end.getTime() - start.getTime() > 366 * 86400000)) {
    throw new BadRequestException({ code: 'HUB_DATE_RANGE_INVALID', message: 'Khoảng ngày cần từ < đến và không quá 366 ngày.' });
  }
  const search = query.search?.trim();
  const orderNumber = search ? { orderNumber: { contains: search, mode: 'insensitive' as const } } : undefined;
  return {
    status: query.status, reviewStatus: query.reviewStatus, customerId: query.customerId,
    ...(query.sourceBranchId ? { branchId: query.sourceBranchId } : {}),
    ...(query.packageStatus ? { packages: { some: { status: query.packageStatus } } } : {}),
    ...((start || end) ? { createdAt: { gte: start, lt: end } } : {}),
    AND: [
      ...(scope === 'OWN' && query.warehouseReceiving === 'FULL' ? [{
        stops: { some: { type: { in: ['PICKUP' as const, 'DELIVERY' as const] },
          location: { active: true, type: 'CENTRAL_WAREHOUSE' as const, receivingFull: true } } },
      }] : []),
      ...(query.sourceLocationId ? [{ stops: { some: { type: 'PICKUP' as const, locationId: query.sourceLocationId } } }] : []),
      ...(query.destinationLocationId ? [{ stops: { some: { type: 'DELIVERY' as const, locationId: query.destinationLocationId } } }] : []),
      ...(orderNumber ? [scope === 'READY' ? orderNumber : {
        OR: [orderNumber, { customer: { name: orderNumber.orderNumber } }],
      }] : []),
    ],
  };
}
