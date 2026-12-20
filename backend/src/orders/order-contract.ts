import { hubOrderWhere, isHubOrder, TransportMode } from './hub-order-mode';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { PackageStatus, Prisma, StopType, TripStatus } from '@prisma/client';
import { CreateOrderDto } from './dto/create-order.dto';
import { packageTotals, serializePackageTotals } from './package-measurements';
import { parseAllowedOrientationsInput } from './package-orientations';
import { TOP_LOAD_PROTECTION_CHARGE } from './top-load-protection';

export const orderInclude = {
  events: { where: { eventType: 'CANCELLED' }, orderBy: { occurredAt: 'desc' as const }, take: 1,
    select: { occurredAt: true, actorUserId: true, actorUser: { select: { fullName: true } }, payload: true } },
  branch: { select: { id: true, code: true, name: true } },
  customer: { select: { id: true, code: true, name: true, phone: true } },
  stops: { orderBy: { sequence: 'asc' as const } },
  items: { include: { packages: { orderBy: { packageCode: 'asc' as const } } }, orderBy: { createdAt: 'asc' as const } },
  charges: { where: { chargeType: TOP_LOAD_PROTECTION_CHARGE, status: { in: ['DRAFT', 'CONFIRMED'] } }, select: { id: true, amount: true, status: true } },
} satisfies Prisma.OrderInclude;
export type OrderRecord = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

// Keep profile editing and all new-dispatch consumers on the same history boundary.
// A legacy PickupResult requires an allocation and a stop task, and its consistency
// trigger ties them to the same package. Those retained relations cover pickup
// history without querying the removed mobile-only pickup_results table.
export const packageHistory: Prisma.PackageWhereInput = { OR: [
  { warehouseReceiptItems: { some: {} } },
  { allocations: { some: {} } }, { StopTask: { some: {} } },
  { events: { some: {} } }, { deliveryResults: { some: {} } },
  { loadPlacements: { some: {} } }, { loadPlanSteps: { some: {} } }, { transferShipment: { isNot: null } },
] };
export const newDispatchOrderWhere: Prisma.OrderWhereInput = {
  orderType: 'B2B_TRANSPORT', status: 'CONFIRMED', packageDataStatus: 'COMPLETE',
  OR: [
    { NOT: hubOrderWhere, StopTask: { none: {} }, stops: { none: { tasks: { some: {} } } },
      items: { none: { OR: [{ allocations: { some: {} } }, { packages: { some: packageHistory } }] } } },
    { reviewStatus: 'APPROVED', serviceConfirmedAt: { not: null },
      OR: [
        { hubPaidAt: { not: null } },
        { hubEstimatedAmountVnd: null, OR: [{ hubFinalAmountVnd: null }, { hubFinalAmountVnd: { lte: 0 } }] },
      ],
      StopTask: { none: { OR: [{ cancelledAt: null }, { tripStop: { trip: { status: { not: 'CANCELLED' } } } }] } },
      stops: { none: { tasks: { some: { cancelledAt: null } } } },
      items: { none: { OR: [{ allocations: { some: { OR: [{ releasedAt: null }, { trip: { status: { not: 'CANCELLED' } } }] } } }, { packages: { some: { OR: [
        { status: { not: 'READY' } }, { currentLocationId: null }, { currentTripId: { not: null } },
        { warehouseReceiptItems: { none: { result: 'RECEIVED', condition: 'GOOD', receipt: { status: 'CONFIRMED', receiptType: 'FROM_SHIPPER' } } } },
        { events: { some: { eventType: { notIn: ['WAREHOUSE_RECEIVED', 'WAREHOUSE_DISCREPANCY'] } } } },
        { deliveryResults: { some: {} } },
      ] } } }] } } },
  ],
};

// A pending package may already have a task even before an allocation updates its status.
export function withoutOutstandingPackageTasks(replacementTripIds: string[] = []): Prisma.OrderWhereInput {
  const outstandingTask = {
    cancelledAt: null,
    tripStop: {
      tripId: { notIn: replacementTripIds },
      trip: { status: { notIn: [TripStatus.COMPLETED, TripStatus.CANCELLED] } },
    },
  } satisfies Prisma.StopTaskWhereInput;
  return {
    items: { none: { packages: { some: {
      status: { in: [PackageStatus.READY, PackageStatus.ALLOCATED] },
      StopTask: { some: outstandingTask },
    } } } },
  };
}

export function orderFieldError(field: string, message: string): never {
  throw new BadRequestException({ code: 'ORDER_VALIDATION', message, fieldErrors: [{ field, message }] });
}

export function validateOrderInput(dto: CreateOrderDto, _confirmed: boolean) {
  if (dto.stops.length !== 2 || dto.stops.filter(s => s.type === 'PICKUP').length !== 1 || dto.stops.filter(s => s.type === 'DELIVERY').length !== 1) {
    orderFieldError('stops', 'Đơn MVP phải có đúng một điểm lấy và một điểm giao');
  }
  dto.stops.forEach((stop, i) => {
    for (const field of ['address', 'contactName', 'contactPhone'] as const) if (!stop[field].trim()) orderFieldError(`stops.${i}.${field}`, 'Không được để trống');
    for (const field of ['windowStart', 'windowEnd'] as const) if (stop[field] && !Number.isFinite(Date.parse(stop[field]))) orderFieldError(`stops.${i}.${field}`, 'Ngày–giờ không hợp lệ');
    if (stop.type === 'DELIVERY') {
      if (Boolean(stop.windowStart) !== Boolean(stop.windowEnd)) orderFieldError(`stops.${i}.windowStart`, 'Dữ liệu lịch cũ cần đủ bắt đầu và kết thúc');
    } else {
      if (Boolean(stop.windowStart) !== Boolean(stop.windowEnd)) orderFieldError(`stops.${i}.windowStart`, 'Nếu nhập khung giờ lấy cần nhập cả bắt đầu và kết thúc');
    }
    if (stop.windowStart && stop.windowEnd && Date.parse(stop.windowStart) > Date.parse(stop.windowEnd)) orderFieldError(`stops.${i}.windowEnd`, 'Kết thúc khung giờ phải bằng hoặc sau bắt đầu');
  });
  const ids = new Set<string>();
  const cargoKinds = dto.items.flatMap(item => item.packages.map(pkg => pkg.cargoKind));
  if (cargoKinds.includes('FROZEN') && cargoKinds.some(kind => kind !== 'FROZEN')) {
    orderFieldError('items', 'Đơn đông lạnh chỉ được chứa kiện đông lạnh');
  }
  const unique = (id: string | undefined, field: string) => {
    if (id && ids.has(id)) orderFieldError(field, 'ID bị lặp trong yêu cầu');
    if (id) ids.add(id);
  };
  dto.stops.forEach((s, i) => unique(s.id, `stops.${i}.id`));
  dto.items.forEach((item, i) => {
    if (!item.description.trim() || !item.packageType.trim()) orderFieldError(`items.${i}.description`, 'Dòng hàng phải có mô tả và kiểu đóng gói');
    unique(item.id, `items.${i}.id`);
    item.packages.forEach((p, j) => {
      unique(p.id, `items.${i}.packages.${j}.id`);
      if (BigInt(p.weightG) > 9223372036854775807n) orderFieldError(`items.${i}.packages.${j}.weightG`, 'Khối lượng vượt giới hạn lưu trữ gram');
      if (p.cargoKind !== 'STANDARD' && (p.allowUpperTier || p.noTopLoadRequested || p.maxTopLoadG != null)) {
        orderFieldError(`items.${i}.packages.${j}.cargoKind`, 'Chỉ kiện thường mới có thể khai báo tùy chọn xếp chồng');
      }
      try {
        parseAllowedOrientationsInput(p.allowedOrientations);
      } catch (err) {
        orderFieldError(
          `items.${i}.packages.${j}.allowedOrientations`,
          err instanceof Error ? err.message : 'allowedOrientations không hợp lệ',
        );
      }
    });
    packageTotals(item.packages.map(p => ({ ...p, weightG: BigInt(p.weightG) })));
  });
}

export function assertPackageManifest(order: { packageDataStatus: string; items: Array<{ quantity: number; packages: Array<{ lengthMm: number; widthMm: number; heightMm: number; weightG: bigint }> }> }) {
  if (order.packageDataStatus !== 'COMPLETE' || !order.items.length || order.items.some(i => !i.packages.length || i.quantity !== i.packages.length)) {
    throw new ConflictException({ code: 'PACKAGE_REVIEW_REQUIRED', message: 'Đơn chưa có danh sách kiện đã đối soát; không thể điều phối/tối ưu' });
  }
  packageTotals(order.items.flatMap(i => i.packages));
}

/** Dispatch never repairs an incomplete/advanced manifest implicitly. */
export function assertDispatchableOrder(order: {
  orderType?: string;
  orderNumber?: string; reviewStatus?: string | null; serviceConfirmedAt?: Date | null;
  status: string; packageDataStatus: string;
  stops: Array<{ type: string; locationId?: string | null; windowBasis: string | null; windowStart: Date | null; windowEnd: Date | null; serviceDurationMinutes: number }>;
  items: Array<{ quantity: number; packages: Array<{ currentLocationId?: string | null; currentTripId?: string | null; cargoKind?: string; status: string; lengthMm: number; widthMm: number; heightMm: number; weightG: bigint }> }>;
}) {
  if (order.orderType && order.orderType !== 'B2B_TRANSPORT') {
    throw new ConflictException({ code: 'ORDER_NOT_DISPATCHABLE', message: 'Chỉ điều phối đơn vận chuyển' });
  }
  assertPackageManifest(order);
  if (isHubOrder(order)) {
    const source = order.stops.find(s => s.type === 'PICKUP')?.locationId;
    const destination = order.stops.find(s => s.type === 'DELIVERY')?.locationId;
    if (order.reviewStatus !== 'APPROVED' || !order.serviceConfirmedAt || !source || !destination || source === destination
      || order.items.some(i => i.packages.some(p => p.currentLocationId !== source || p.currentTripId))) {
      throw new ConflictException({ code: 'HUB_NOT_READY_FOR_DISPATCH', message: 'Yêu cầu phải được duyệt, chốt dịch vụ và mọi kiện đã thực nhận tại kho nguồn.' });
    }
  }
  if (order.items.some(item => item.packages.some(pkg => pkg.cargoKind === 'FROZEN'))) {
    throw new ConflictException({ code: 'REFRIGERATED_VEHICLE_REQUIRED', message: 'Chưa có cấu hình xe đông lạnh để lập chuyến cho đơn này' });
  }
  if (order.status !== 'CONFIRMED' || order.items.some(i => i.packages.some(p => p.status !== 'READY'))) {
    throw new ConflictException({ code: 'ORDER_NOT_DISPATCHABLE', message: 'Đơn phải được xác nhận và mọi kiện phải ở trạng thái READY' });
  }
  if (order.stops.length !== 2 || order.stops.filter(s => s.type === 'PICKUP').length !== 1 || order.stops.filter(s => s.type === 'DELIVERY').length !== 1) {
    throw new ConflictException({ code: 'ORDER_WINDOWS_INVALID', message: 'Cần đúng một điểm lấy, một điểm giao' });
  }
  const pickup = order.stops.find(s => s.type === 'PICKUP')!;
  if (pickup.windowStart && pickup.windowEnd && pickup.windowStart > pickup.windowEnd) {
    throw new ConflictException({ code: 'ORDER_WINDOWS_INVALID', message: 'Khung giờ điểm lấy hàng không hợp lệ' });
  }
}

export function serializeOrder(order: OrderRecord) {
  const complete = order.packageDataStatus === 'COMPLETE';
  const hubOrder = isHubOrder(order);
  if (complete) assertPackageManifest(order);
  const pickup = order.stops.find(s => s.type === StopType.PICKUP);
  const delivery = order.stops.find(s => s.type === StopType.DELIVERY);
  const { events, charges, hubCancelReason, hubCancelUnload: _unload, hubPaidByUserId: _paidBy, hubTariffSnapshot, ...record } = order;
  const cancellation = Array.isArray(events) ? events[0] : undefined;
  const payload = cancellation?.payload;
  return {
    ...record,
    transportMode: hubOrder ? TransportMode.HUB_TO_HUB : null,
    ...(hubOrder ? { hubCancellationPending: !!hubCancelReason, hubAutomaticFreight: !!hubTariffSnapshot } : {}),
    protectionFeeVnd: Number(charges?.[0]?.amount ?? 0),
    cancellation: cancellation ? {
      occurredAt: cancellation.occurredAt,
      actorUserId: cancellation.actorUserId,
      actorName: cancellation.actorUser?.fullName ?? null,
      reason: payload && typeof payload === 'object' && !Array.isArray(payload) && typeof payload.reason === 'string' ? payload.reason : null,
    } : null,
    ...(complete ? serializePackageTotals(order.items.flatMap(i => i.packages)) : { totalWeightG: null, totalVolumeMm3: null }),
    operationalTimezone: 'Asia/Ho_Chi_Minh',
    items: order.items.map(item => ({ ...item, packages: item.packages.map(p => ({
      ...p, weightG: p.weightG.toString(), orderId: order.id,
      pickupStopId: complete ? pickup?.id : null, deliveryStopId: complete ? delivery?.id : null,
    })) })),
  };
}
