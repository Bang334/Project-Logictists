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
  const service = new DriverPayrollService({ driver: { findUnique }, payrollItem: { findFirst } } as never, {} as never);
  return { service, findUnique, findFirst };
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
