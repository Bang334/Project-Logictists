import { releaseRejectedDriverReservation } from './driver-reservation';
import { singleOwner } from './driver.scope';

const scope = { tripId: 'trip', driverId: 'driver', startTime: new Date(0), endTime: new Date(1000) };
const mock = (rows: { id: string }[], count = 1) => {
  const updateMany = jest.fn().mockResolvedValue({ count });
  const tx = { $queryRaw: jest.fn().mockResolvedValue(rows), resourceReservation: { updateMany } };
  return { db: tx as unknown as Parameters<typeof releaseRejectedDriverReservation>[0], updateMany };
};

test('reservation update matches the exact driver, trip and assignment window and excludes the vehicle', async () => {
  const { db, updateMany } = mock([{ id: 'driver-only' }]);
  await releaseRejectedDriverReservation(db, scope);
  expect(updateMany).toHaveBeenCalledWith({ where: { id: 'driver-only', tripId: 'trip', driverId: 'driver',
    vehicleId: null, startsAt: scope.startTime, endsAt: scope.endTime, status: { in: ['HELD', 'ACTIVE', 'COMMITTED'] } },
  data: { status: 'RELEASED' } });
});

test('rejects missing, ambiguous and combined or changed reservations', async () => {
  for (const rows of [[], [{ id: 'one' }, { id: 'two' }]]) {
    const { db, updateMany } = mock(rows);
    await expect(releaseRejectedDriverReservation(db, scope)).rejects.toMatchObject({ status: 409 });
    expect(updateMany).not.toHaveBeenCalled();
  }
  await expect(releaseRejectedDriverReservation(mock([{ id: 'combined' }], 0).db, scope)).rejects.toMatchObject({ status: 409 });
});

test('new PRIMARY owns the assignment while rejected history is retained', () => {
  const historical = { driverId: 'a', status: 'REJECTED' };
  const reassigned = { driverId: 'b', status: 'ASSIGNED' };
  expect(singleOwner([historical], 'a')).toBe(historical);
  expect(singleOwner([historical, reassigned], 'b')).toBe(reassigned);
  expect(() => singleOwner([historical, reassigned], 'a')).toThrow();
});
