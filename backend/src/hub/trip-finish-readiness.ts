import { Prisma } from '@prisma/client';
import { groupWarehouseVisits, visitRoute } from './warehouse-visits';

const reasons = {
  TRIP_ALREADY_COMPLETED: 'Chuyến đã hoàn thành.',
  TRIP_NOT_STARTED: 'Chuyến chưa bắt đầu.',
  FINISH_PERMISSION_REQUIRED: 'Tài khoản không có quyền hoàn thành chuyến.',
  PRIMARY_DRIVER_NOT_ACCEPTED: 'Tài xế chính chưa nhận chuyến.',
  CARGO_REMAINING: 'Còn kiện hàng trên xe. Chờ hoàn tất bàn giao.',
  STOPS_PENDING: 'Còn điểm dừng chưa hoàn tất.',
  FINAL_STOP_NOT_CONFIRMED: 'Chờ xác nhận đến điểm kết thúc theo kế hoạch.',
} as const;

type FinishBlockReason = keyof typeof reasons;

function blocked(reasonCode: FinishBlockReason) {
  return { canFinish: false as const, reasonCode, message: reasons[reasonCode] };
}

export async function checkTripFinish(tx: Prisma.TransactionClient,
  trip: { id: string; status: string; actualStartTime: Date | null },
  authority: { allowed: boolean; acceptedPrimary: boolean }) {
  if (trip.status === 'COMPLETED') return { readiness: blocked('TRIP_ALREADY_COMPLETED') };
  if (trip.status !== 'IN_PROGRESS' || !trip.actualStartTime) return { readiness: blocked('TRIP_NOT_STARTED') };
  if (!authority.allowed) return { readiness: blocked('FINISH_PERMISSION_REQUIRED') };
  if (!authority.acceptedPrimary) return { readiness: blocked('PRIMARY_DRIVER_NOT_ACCEPTED') };

  const [route, cargo] = await Promise.all([visitRoute(tx, trip.id), tx.package.count({ where: { currentTripId: trip.id } })]);
  const end = route.at(-1);
  const finalVisit = groupWarehouseVisits(route).at(-1);
  if (cargo) return { readiness: blocked('CARGO_REMAINING') };
  const pending = route.some(stop => stop.tasks.some(task => task.actualQuantity !== task.plannedQuantity) ||
    (stop.stopType !== 'DEPOT_END' && (stop.status !== 'COMPLETED' ||
      (!stop.actualDepartureTime && !(stop.actualArrivalTime && end?.stopType === 'DEPOT_END' && finalVisit?.includes(stop))))));
  if (pending) return { readiness: blocked('STOPS_PENDING') };
  if (end?.stopType !== 'DEPOT_END' || end.status !== 'COMPLETED' || !end.actualArrivalTime || !end.locationId) {
    return { readiness: blocked('FINAL_STOP_NOT_CONFIRMED') };
  }

  return {
    readiness: { canFinish: true as const, reasonCode: null, message: null },
    end: { locationId: end.locationId, latitude: end.latitude, longitude: end.longitude, actualArrivalTime: end.actualArrivalTime },
  };
}
