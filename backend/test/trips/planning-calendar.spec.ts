import { assertPlanningCalendar, checkPublishedCalendars } from '../../src/trips/planning-calendar';
import type { Prisma } from '@prisma/client';
import { ConflictException } from '@nestjs/common';

describe('planning calendar boundary', () => {
  const start = new Date('2031-01-01T16:00:00Z'); // 23:00 local
  const midnight = new Date('2031-01-01T17:00:00Z');
  const end = new Date('2031-01-01T19:00:00Z');
  const driver = { status: 'AVAILABLE', homeBranchId: 'a', employeeId: 'employee',
    employee: { employmentStatus: 'ACTIVE', branchId: 'a' }, licenseExpiry: new Date('2032-01-01') };
  it('checks each interval in a fleet batch and only ignores its own reservation', async () => {
    const trips = [
      { id: 'first', driverId: 'd1', vehicleId: 'v1', plannedStartTime: start, plannedEndTime: midnight },
      { id: 'second', driverId: 'd2', vehicleId: 'v2', plannedStartTime: midnight, plannedEndTime: end },
    ];
    const own = trips.flatMap(t => {
      const slot = { tripId: t.id, startsAt: t.plannedStartTime, endsAt: t.plannedEndTime };
      return [{ ...slot, vehicleId: t.vehicleId }, { ...slot, driverId: t.driverId }];
    });
    const db = {
      driver: { findMany: jest.fn().mockResolvedValue(trips.map(t => ({ ...driver, id: t.driverId, employeeId: t.id }))) },
      driverShift: { findMany: jest.fn().mockResolvedValue(trips.map(t => ({
        driverId: t.driverId, startsAt: t.plannedStartTime, endsAt: t.plannedEndTime,
      }))) },
      vehicleUnavailability: { findMany: jest.fn().mockResolvedValue([{ vehicleId: 'v1', startsAt: midnight, endsAt: null }]) },
      employeeLeave: { findMany: jest.fn().mockResolvedValue([]) },
      resourceReservation: { findMany: jest.fn().mockResolvedValue(own) },
    };
    const run = () => checkPublishedCalendars(db as unknown as Prisma.TransactionClient, trips);
    await run();
    for (const model of Object.values(db)) expect(model.findMany).toHaveBeenCalledTimes(1);
    db.resourceReservation.findMany.mockResolvedValueOnce(own.slice(1));
    await expect(run()).rejects.toThrow('reservation');
    db.resourceReservation.findMany.mockResolvedValueOnce([...own, { ...own[0], tripId: 'other' }]);
    await expect(run()).rejects.toMatchObject({ response: { reasons: ['RESERVED_OR_ASSIGNED'] } });
    db.employeeLeave.findMany.mockResolvedValueOnce([{ employeeId: 'second', startsAt: midnight, endsAt: end }]);
    await expect(run()).rejects.toMatchObject({ response: { reasons: ['EMPLOYEE_LEAVE'] } });
    db.vehicleUnavailability.findMany.mockResolvedValueOnce([{ vehicleId: 'v2', startsAt: midnight, endsAt: null }]);
    await expect(run()).rejects.toMatchObject({ response: { reasons: ['VEHICLE_UNAVAILABILITY'] } });
  });
  function fixture() {
    return {
      driver: { findUnique: jest.fn().mockResolvedValue(driver) },
      driverShift: { findMany: jest.fn().mockResolvedValue([{ startsAt: start, endsAt: midnight }, { startsAt: midnight, endsAt: end }]) },
      employeeLeave: { findFirst: jest.fn().mockResolvedValue(null) },
      vehicleUnavailability: { findFirst: jest.fn().mockResolvedValue(null) },
      resourceReservation: { findFirst: jest.fn().mockResolvedValue(null) },
    };
  }
  it('covers overnight work with adjoining shifts and excludes own reservation on publish', async () => {
    const tx = fixture();
    await expect(assertPlanningCalendar(tx as never, 'v', 'd', start, end, 'trip')).resolves.toBeUndefined();
    expect(tx.resourceReservation.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ tripId: { not: 'trip' }, startsAt: { lt: end }, endsAt: { gt: start } }) }));
  });
  it('does not bridge a one millisecond gap', async () => {
    const tx = fixture();
    tx.driverShift.findMany.mockResolvedValue([{ startsAt: start, endsAt: midnight }, { startsAt: new Date(+midnight + 1), endsAt: end }]);
    await expect(assertPlanningCalendar(tx as never, 'v', 'd', start, end)).rejects.toBeInstanceOf(ConflictException);
  });
  it.each(['employeeLeave', 'vehicleUnavailability', 'resourceReservation'] as const)('rejects a current %s conflict', async key => {
    const tx = fixture(); tx[key].findFirst.mockResolvedValue({ id: 'conflict' });
    await expect(assertPlanningCalendar(tx as never, 'v', 'd', start, end)).rejects.toBeInstanceOf(ConflictException);
  });
  it('rejects missing employee and expiry during the trip', async () => {
    const tx = fixture();
    tx.driver.findUnique.mockResolvedValue({ ...driver, employee: null });
    await expect(assertPlanningCalendar(tx as never, 'v', 'd', start, end)).rejects.toBeInstanceOf(ConflictException);
    tx.driver.findUnique.mockResolvedValue({ ...driver, licenseExpiry: new Date('2031-01-01') });
    await expect(assertPlanningCalendar(tx as never, 'v', 'd', start, end)).rejects.toBeInstanceOf(ConflictException);
    await expect(assertPlanningCalendar(tx as never, 'v', 'd', start, midnight)).resolves.toBeUndefined();
  });
});
