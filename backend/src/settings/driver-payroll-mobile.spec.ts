import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { validate } from 'class-validator';
import { DriverPayrollService } from './driver-payroll.service';
import { DriverPayrollMonthDto } from './dto/driver-payroll.dto';

const actor = { id: 'u', sessionId: 's', username: 'driver', fullName: 'Driver', role: 'DRIVER' as const,
  grants: [{ role: 'DRIVER', scopeType: 'BRANCH' as const, branchId: 'b', permissions: ['driver.profile.read'] }] };
function setup() {
  const findFirst = jest.fn().mockResolvedValue(null);
  const findUnique = jest.fn().mockResolvedValue({ id:'d' });
  const findMany = jest.fn().mockResolvedValue([]);
  const tx = { driver: { findUnique, findMany }, payrollItem: { findFirst },
    driverPayPolicy: { findUniqueOrThrow: jest.fn().mockResolvedValue({ version: 1, lateShiftPayPerHour: 20000, nightPayPercent: 30, mealAllowance: 40000 }) },
    trip: { findMany: jest.fn().mockResolvedValue([]) } };
  const service = new DriverPayrollService({ $transaction: (read: (db: typeof tx) => unknown) => read(tx) } as never, {} as never);
  return { service, findUnique, findFirst, findMany };
}
it('reads only the current driver and month, including absent runs', async () => {
  const {service,findUnique,findFirst} = setup();
  expect(await service.ownSummary(actor,'2026-12')).toEqual({ month:'2026-12', payroll:null });
  expect(findUnique.mock.calls[0][0].where.userId).toBe(actor.id);
  expect(findFirst.mock.calls[0][0].where).toMatchObject({ driverId:'d', payrollRun:{ payrollPeriod:{code:'2026-12'} } });
  await expect(service.ownSummary({...actor,role:'CUSTOMER'},'2026-12')).rejects.toBeInstanceOf(ForbiddenException);
  await expect(service.ownSummary({...actor,grants:[]},'2026-12')).rejects.toBeInstanceOf(ForbiddenException);
  expect(findFirst).toHaveBeenCalledTimes(1);
});
it('calculates only the signed-in driver for an eligible month and skips future months', async () => {
  const { service, findMany } = setup();
  findMany.mockResolvedValue([{ id: 'd', homeBranchId: 'b', fixedSalaryMonthly: new Prisma.Decimal(12000000),
    tripBasePay: new Prisma.Decimal(100000), perKmPay: new Prisma.Decimal(1000),
    employee: { id: 'e', branchId: 'b', joinedOn: new Date('2020-01-01') } }]);
  const { payroll } = await service.ownSummary(actor, '2021-01');
  expect(payroll).toMatchObject({ status: 'DRAFT', isEstimate: true, currency: 'VND', reviewIssueCount: 0,
    amounts: { base: '12000000', trip: '0', meals: '0', net: '12000000', deductions: '0' } });
  expect(findMany.mock.calls[0][0].where).toEqual({ id: 'd' });
  expect((await service.ownSummary(actor, '2019-12')).payroll).toBeNull();
  expect((await service.ownSummary(actor, '2099-12')).payroll).toBeNull();
  expect(findMany).toHaveBeenCalledTimes(2);
});
it.each(['DRAFT','CALCULATED','APPROVED','PAID'])('projects only display data for %s',async status => {
  const {service,findFirst} = setup();
  const zero = new Prisma.Decimal(0);
  const createdAt = new Date('2026-12-01T00:00:00Z');
  findFirst.mockResolvedValue({ payrollRun:{status,createdAt}, currency:'VND', calculationSnapshot:{issues:['CHECK']},
    baseAmount:zero, tripAmount:zero, allowanceAmount:zero, overtimeAmount:zero, deductionAmount:zero, netAmount:zero });
  expect(await service.ownSummary(actor,'2026-12')).toEqual({ month:'2026-12',payroll:{
    status,calculatedAt:createdAt.toISOString(),currency:'VND',isEstimate:['DRAFT','CALCULATED'].includes(status),
    reviewIssueCount:1,amounts:{base:'0',trip:'0',meals:'0',overtime:'0',deductions:'0',gross:'0',net:'0'} } });
});
it('rejects a malformed month and an extra driverId',async () => {
  for (const input of [{month:'2026-13'}, {month:'2026-12',driverId:'other'}]) {
    expect((await validate(Object.assign(new DriverPayrollMonthDto(),input),{whitelist:true,forbidNonWhitelisted:true})).length).toBeGreaterThan(0);
  }
});
