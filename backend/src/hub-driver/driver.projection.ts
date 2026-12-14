import { Prisma } from '@prisma/client';
import { gpsWarehouseDepartureEnabled, warehouseDepartureReadyEvent } from '../hub/warehouse-departure';

export const assignmentSelect = {
  id: true, driverId: true, role: true, status: true, version: true, offeredAt: true,
  respondedAt: true, rejectionReason: true, startTime: true, endTime: true, actualEndTime: true, completionEventId: true,
} satisfies Prisma.DriverAssignmentSelect;

export const tripSelect = {
  id: true, tripNumber: true, status: true, version: true, plannedStartTime: true,
  plannedEndTime: true, actualStartTime: true, actualEndTime: true,
  vehicle: { select: { id: true, plateNumber: true, model: true } },
} satisfies Prisma.TripSelect;

export const stopSelect = {
  id: true, sequence: true, locationId: true, status: true, stopType: true, address: true,
  latitude: true, longitude: true,
  plannedArrivalTime: true, plannedDepartureTime: true, actualArrivalTime: true, actualDepartureTime: true,
  executionEvents: { where: { eventType: warehouseDepartureReadyEvent }, orderBy: { occurredAt: 'desc' },
    take: 1, select: { occurredAt: true, payload: true } },
  tasks: {
    where: { cancelledAt: null },
    orderBy: [{ operationSequence: 'asc' }, { id: 'asc' }],
    select: {
      id: true, action: true, orderId: true, plannedQuantity: true, actualQuantity: true,
      order: { select: { id: true, orderNumber: true } },
      package: { select: { id: true, packageCode: true, status: true, lengthMm: true, widthMm: true, heightMm: true, weightG: true } },
      allocation: { select: { id: true, tripId: true, packageId: true } },
    },
  },
  warehouseReceipts: {
    where: { status: 'CONFIRMED', receiptType: 'FROM_TRIP' },
    orderBy: { id: 'asc' },
    select: {
      id: true, locationId: true, receivedAt: true, version: true,
      items: { select: { packageId: true, result: true, condition: true } },
    },
  },
} satisfies Prisma.TripStopSelect;

type StopRow = Prisma.TripStopGetPayload<{ select: typeof stopSelect }>;

export function projectStop(row: StopRow, tripId: string, version?: number) {
  const { tasks, warehouseReceipts, executionEvents, ...stop } = row;
  const readiness = executionEvents?.[0];
  const payload = readiness?.payload;
  const readyAt = readiness && (row.actualDepartureTime ||
    (payload && typeof payload === 'object' && !Array.isArray(payload) && payload.version === version))
    ? readiness.occurredAt : null;
  const safeTasks = tasks.map(({ allocation, ...task }) => ({
    ...task,
    package: task.package && { ...task.package, weightG: task.package.weightG?.toString() ?? null },
    allocation: allocation?.tripId === tripId && (!task.package || allocation.packageId === task.package.id)
      ? { id: allocation.id, packageId: allocation.packageId }
      : null,
  }));
  const packages = new Set(safeTasks.flatMap(task => task.action === 'UNLOAD'
    ? [task.package?.id ?? task.allocation?.packageId].filter(Boolean)
    : []));
  const receipts = warehouseReceipts.flatMap(({ locationId, items, ...receipt }) => {
    const matched = items.filter(item => packages.has(item.packageId));
    return stop.locationId !== null && locationId === stop.locationId && receipt.receivedAt && matched.length
      ? [{ ...receipt, items: matched }]
      : [];
  });
  return { ...stop, tasks: safeTasks, warehouseReceipts: receipts,
    ...(gpsWarehouseDepartureEnabled() ? { gpsDeparture: true, departureReadyAt: readyAt } : {}) };
}
