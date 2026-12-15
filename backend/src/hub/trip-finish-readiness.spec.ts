import { Prisma } from '@prisma/client';
import { checkTripFinish } from './trip-finish-readiness';

const at = new Date('2026-12-16T01:00:00Z');
const trip = { id: 'trip', status: 'IN_PROGRESS', actualStartTime: at };
const authority = { allowed: true, acceptedPrimary: true };
const end = { locationId: 'destination', latitude: 10, longitude: 106, stopType: 'DEPOT_END',
  status: 'COMPLETED', actualArrivalTime: at, actualDepartureTime: null, tasks: [] };
const delivery = { ...end, stopType: 'DELIVERY', tasks: [{ plannedQuantity: 1, actualQuantity: 1 }] };

function db(stops: unknown[], cargo = 0) {
  return { tripStop: { findMany: jest.fn().mockResolvedValue(stops) }, package: { count: jest.fn().mockResolvedValue(cargo) } } as unknown as Prisma.TransactionClient;
}

describe('Hub finish readiness', () => {
  it('allows finish at the final warehouse before the vehicle departs it', async () => {
    const check = await checkTripFinish(db([delivery, end]), trip, authority);
    expect(check.readiness).toEqual({ canFinish: true, reasonCode: null, message: null });
    expect(check.end).toMatchObject({ locationId: 'destination', actualArrivalTime: at });
  });

  it.each([
    [db([delivery, end], 1), 'CARGO_REMAINING'],
    [db([{ ...delivery, tasks: [{ plannedQuantity: 1, actualQuantity: 0 }] }, end]), 'STOPS_PENDING'],
    [db([{ ...delivery, locationId: 'intermediate' }, end]), 'STOPS_PENDING'],
    [db([{ ...delivery, locationId: 'intermediate', actualDepartureTime: at },
      { ...end, status: 'PENDING', actualArrivalTime: null }]), 'FINAL_STOP_NOT_CONFIRMED'],
  ] as const)('blocks finish with the applicable reason', async (tx, reasonCode) => {
    expect((await checkTripFinish(tx, trip, authority)).readiness).toMatchObject({ canFinish: false, reasonCode });
  });

  it('does not read route or cargo for an unauthorized or closed assignment', async () => {
    const tx = db([]);
    expect((await checkTripFinish(tx, trip, { ...authority, allowed: false })).readiness.reasonCode).toBe('FINISH_PERMISSION_REQUIRED');
    expect((await checkTripFinish(tx, trip, { ...authority, acceptedPrimary: false })).readiness.reasonCode).toBe('PRIMARY_DRIVER_NOT_ACCEPTED');
    expect((await checkTripFinish(tx, { ...trip, status: 'COMPLETED' }, authority)).readiness.reasonCode).toBe('TRIP_ALREADY_COMPLETED');
    expect(tx.tripStop.findMany).not.toHaveBeenCalled();
  });
});
