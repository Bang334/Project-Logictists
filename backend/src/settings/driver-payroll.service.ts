import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { assertCompanyPermission, driverPayrollBranch, hasCompanyPermission, Principal } from '../auth/access';
import { HubCommandService, hubJson } from '../hub/hub-command.service';
import { driverIdentity } from '../hub-driver/driver.scope';
import { PrismaService } from '../prisma/prisma.service';
import { payrollAmounts, tripMealCount, tripPremiumTime, vietnamOffsetMs } from './driver-payroll-calculation';
import { readDriverPayPolicy } from './driver-pay-policy';
import { CreateDriverPayrollDraftDto, DriverPayrollStatsDto } from './dto/driver-payroll.dto';

const draftAction = 'CREATE_DRIVER_PAYROLL_DRAFT';
const zero = new Prisma.Decimal(0);
const primary = { role: 'PRIMARY', OR: [{ status: 'ACCEPTED' }, { completionEventId: { not: null } }] } satisfies Prisma.DriverAssignmentWhereInput;
const jsonObject = (value: Prisma.JsonValue | undefined): Prisma.JsonObject | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;

function payrollMonthDates(code: string, allowFuture = false) {
  const [year, month] = code.split('-').map(Number);
  const startsOn = new Date(Date.UTC(year, month - 1, 1));
  const endsOn = new Date(Date.UTC(year, month, 0));
  const start = new Date(+startsOn - vietnamOffsetMs);
  const end = new Date(Date.UTC(year, month, 1) - vietnamOffsetMs);
  if (!allowFuture && +start > Date.now()) throw new BadRequestException('Chưa đến kỳ lương được chọn.');
  const range = { gte: start, lt: end };
  const completedInPeriod = { status: 'COMPLETED',
    OR: [{ actualEndTime: range }, { actualEndTime: null, plannedEndTime: range }],
  } satisfies Prisma.TripWhereInput;
  return { startsOn, endsOn, completedInPeriod };
}

@Injectable()
export class DriverPayrollService {
  constructor(private readonly db: PrismaService, private readonly commands: HubCommandService) {}

  async draft(user: Principal, dto: CreateDriverPayrollDraftDto, key?: string) {
    const dates = payrollMonthDates(dto.month);
    const { startsOn, endsOn } = dates;

    return this.commands.run(user, draftAction, key, dto,
      async (_tx, actor) => assertCompanyPermission(actor, 'settings.manage'), async (tx, commandId, actor) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(4271,hashtext(${`${dto.branchId}:${dto.month}`}))`;
        const branch = await tx.branch.findUnique({ where: { id: dto.branchId }, select: { id: true } });
        if (!branch) throw new NotFoundException('Không tìm thấy chi nhánh.');
        const period = await tx.payrollPeriod.upsert({ where: { branchId_code: { branchId: branch.id, code: dto.month } },
          update: {}, create: { branchId: branch.id, code: dto.month, startsOn, endsOn } });
        const prior = await tx.payrollRun.findFirst({ where: { payrollPeriodId: period.id }, orderBy: { runNumber: 'desc' } });
        const finalized = await tx.payrollRun.findFirst({ where: { payrollPeriodId: period.id, status: { in: ['APPROVED', 'PAID'] } }, select: { id: true } });
        if (period.status !== 'OPEN' || +period.startsOn !== +startsOn || +period.endsOn !== +endsOn || finalized) {
          throw new ConflictException('Kỳ lương đã chốt hoặc có khoảng ngày khác với tháng đã chọn.');
        }

        const { results, excludedDrivers } = await this.calculate(tx, dates, { homeBranchId: branch.id }, dto);
        const tripsWithoutPrimary = await tx.trip.findMany({ where: { ...dates.completedInPeriod, managingBranchId: branch.id,
          assignments: { none: primary } }, select: { id: true }, orderBy: { id: 'asc' } });
        const gross = results.reduce((total, row) => total.plus(row.gross), zero);
        const run = await tx.payrollRun.create({ data: { payrollPeriodId: period.id, runNumber: (prior?.runNumber ?? 0) + 1,
          createdById: actor.id, grossAmount: gross, netAmount: gross, items: { createMany: { data: results.map(row => row.item) } } },
          select: { id: true, status: true, runNumber: true, grossAmount: true, createdAt: true } });
        const summary = { ...run, branchId: branch.id, month: dto.month, driverCount: results.length,
          driversNeedingReview: results.filter(row => row.issues.length).length, excludedDrivers,
          tripsWithoutPrimary: tripsWithoutPrimary.map(trip => trip.id) };
        await tx.auditLog.create({ data: { entityType: 'PayrollRun', entityId: run.id, action: draftAction,
          actorUserId: actor.id, performedBy: actor.id, correlationId: commandId, changeSummary: hubJson(summary) } });
        return hubJson(summary);
      });
  }

  private async calculate(tx: Prisma.TransactionClient, { startsOn, endsOn, completedInPeriod }: ReturnType<typeof payrollMonthDates>,
    driverScope: Prisma.DriverWhereInput, dto: Pick<CreateDriverPayrollDraftDto, 'verifiedDistances' | 'verifiedHourlyRates'> = {}, live = false) {
    const policy = await readDriverPayPolicy(tx);
    const drivers = await tx.driver.findMany({ where: driverScope, orderBy: { id: 'asc' },
      select: { id: true, fullName: true, homeBranchId: true, fixedSalaryMonthly: true, tripBasePay: true, perKmPay: true,
        employee: { select: { id: true, employeeCode: true, branchId: true, joinedOn: true, leftOn: true } } } });
    const trips = await tx.trip.findMany({ where: { ...completedInPeriod,
      assignments: { some: { ...primary, driver: driverScope } },
    }, orderBy: { id: 'asc' }, select: { id: true, version: true, actualStartTime: true, actualEndTime: true,
      assignments: { where: primary, select: { id: true, driverId: true, version: true, actualEndTime: true,
        completionEvent: { select: { id: true, tripId: true, eventType: true, occurredAt: true } } } } } });
    const distances = new Map((dto.verifiedDistances ?? []).map(entry => [entry.assignmentId, entry]));
    const hourlyRates = new Map((dto.verifiedHourlyRates ?? []).map(entry => [entry.driverId, entry]));
    const sourcesByDriver = new Map<string, typeof trips>();
    for (const trip of trips) {
      for (const driverId of new Set(trip.assignments.map(row => row.driverId))) {
        const sources = sourcesByDriver.get(driverId) ?? [];
        sources.push(trip);
        sourcesByDriver.set(driverId, sources);
      }
    }
    const excludedDrivers: Array<{ driverId: string; reason: string }> = [];
    const results = drivers.flatMap(driver => {
      const { employee } = driver;
      if (!employee || employee.branchId !== driver.homeBranchId) {
        excludedDrivers.push({ driverId: driver.id, reason: 'EMPLOYEE_LINK_MISSING_OR_OUTSIDE_BRANCH' });
        return [];
      }
      if (+employee.joinedOn > +endsOn || (employee.leftOn && +employee.leftOn < +startsOn)) return [];

      const hourlyRate = hourlyRates.get(driver.id);
      hourlyRates.delete(driver.id);
      const issues: Array<{ code: string; tripId?: string }> = [];
      if (driver.fixedSalaryMonthly.lte(0)) issues.push({ code: 'BASE_RATE_NOT_CONFIGURED' });
      if (+employee.joinedOn > +startsOn || (employee.leftOn && +employee.leftOn < +endsOn)) issues.push({ code: 'PARTIAL_MONTH_BASE_REVIEW' });
      const input = { trips: 0, meters: 0, eveningMs: 0, nightMs: 0, hourlyVnd: hourlyRate?.hourlyVnd, meals: 0 };
      const windows: Array<{ from: number; to: number; tripId: string }> = [];
      const sources = (sourcesByDriver.get(driver.id) ?? []).map(trip => {
        const [assignment] = trip.assignments;
        const reference = { tripId: trip.id, tripVersion: trip.version, actualStart: trip.actualStartTime, actualEnd: trip.actualEndTime };
        if (trip.assignments.length !== 1 || assignment?.completionEvent?.eventType !== 'TRIP_COMPLETED' ||
          assignment.completionEvent.tripId !== trip.id || !trip.actualEndTime || +assignment.completionEvent.occurredAt !== +trip.actualEndTime ||
          !assignment.actualEndTime || +assignment.actualEndTime !== +trip.actualEndTime) {
          issues.push({ code: 'ASSIGNMENT_COMPLETION_REVIEW', tripId: trip.id });
          return { ...reference, assignments: trip.assignments.filter(row => row.driverId === driver.id).map(row => row.id) };
        }
        const distance = distances.get(assignment.id);
        distances.delete(assignment.id);
        input.trips++;
        if (distance) input.meters += distance.meters;
        else if (driver.perKmPay.gt(0)) issues.push({ code: 'ACTUAL_DISTANCE_MISSING', tripId: trip.id });
        const verified = { ...reference, assignmentId: assignment.id, assignmentVersion: assignment.version,
          completionEventId: assignment.completionEvent.id, distance: distance ?? null };
        if (!trip.actualStartTime || +trip.actualEndTime <= +trip.actualStartTime ||
          +trip.actualStartTime < Date.UTC(2000, 0, 1)) {
          issues.push({ code: 'ACTUAL_TRIP_WINDOW_MISSING', tripId: trip.id });
          return verified;
        }
        const time = tripPremiumTime(trip.actualStartTime, trip.actualEndTime);
        const meals = tripMealCount(+trip.actualEndTime - +trip.actualStartTime);
        windows.push({ from: +trip.actualStartTime, to: +trip.actualEndTime, tripId: trip.id });
        input.eveningMs += time.eveningMs;
        input.nightMs += time.nightMs;
        input.meals += meals;
        return { ...verified, ...time, meals };
      });
      let latestEnd = 0;
      for (const window of windows.sort((left, right) => left.from - right.from)) {
        if (window.from < latestEnd) issues.push({ code: 'OVERLAPPING_TRIP_WINDOWS', tripId: window.tripId });
        latestEnd = Math.max(latestEnd, window.to);
      }
      if (input.nightMs && !hourlyRate) issues.push({ code: 'NIGHT_HOURLY_RATE_MISSING' });
      const amounts = payrollAmounts({ base: driver.fixedSalaryMonthly, trip: driver.tripBasePay, km: driver.perKmPay,
        evening: policy.lateShiftPayPerHour, nightPercent: policy.nightPayPercent, meal: policy.mealAllowance }, input);
      const tripAmount = amounts.trip.plus(amounts.distance);
      const overtimeAmount = amounts.evening.plus(amounts.night ?? zero);
      const gross = amounts.base.plus(tripAmount).plus(amounts.meals).plus(overtimeAmount);
      return [{ driver: { id: driver.id, fullName: driver.fullName, code: employee.employeeCode, branchId: driver.homeBranchId },
        input, issues, gross, amounts, item: { driverId: driver.id, employeeId: employee.id, baseAmount: amounts.base,
        tripAmount, allowanceAmount: amounts.meals, overtimeAmount, netAmount: gross,
        calculationSnapshot: hubJson({ algorithmVersion: 1, policyVersion: policy.version, timeZone: 'Asia/Ho_Chi_Minh',
          rates: { base: driver.fixedSalaryMonthly, trip: driver.tripBasePay, km: driver.perKmPay,
            evening: policy.lateShiftPayPerHour, nightPercent: policy.nightPayPercent, meal: policy.mealAllowance },
          input, hourlyRate: hourlyRate ?? null, sources, amounts, issues }) } }];
    });
    if (!live && (distances.size || hourlyRates.size)) throw new BadRequestException('Số liệu đối soát phải thuộc tài xế hoặc phân công đủ điều kiện trong kỳ này.');
    return { results, excludedDrivers };
  }

  async statistics(user: Principal, dto: DriverPayrollStatsDto) {
    const company = hasCompanyPermission(user, 'settings.manage');
    const branchId = company ? dto.branchId : driverPayrollBranch(user);
    if (!company && (!branchId || dto.branchId !== undefined)) throw new ForbiddenException();
    const dates = payrollMonthDates(dto.month);
    const scope = branchId ? { id: branchId } : {};
    return this.db.$transaction(async tx => {
      const branches = await tx.branch.findMany({ where: company ? {} : scope, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true } });
      if (branchId && !branches.some(branch => branch.id === branchId)) throw new NotFoundException('Không tìm thấy chi nhánh.');
      const runs = await tx.payrollPeriod.findMany({ where: { code: dto.month, branch: scope }, select: { branchId: true, runs: {
        where: { status: { in: ['DRAFT', 'CALCULATED', 'APPROVED', 'PAID'] } },
        orderBy: [{ status: 'desc' }, { runNumber: 'desc' }], take: 1,
        select: { items: { select: { driverId: true, calculationSnapshot: true } } },
      } } });
      const verifiedDistances: NonNullable<CreateDriverPayrollDraftDto['verifiedDistances']> = [];
      const verifiedHourlyRates: NonNullable<CreateDriverPayrollDraftDto['verifiedHourlyRates']> = [];
      const seenDrivers = new Set<string>();
      const seenAssignments = new Set<string>();
      const drivers = await tx.driver.findMany({ where: { homeBranch: scope }, select: { id: true, homeBranchId: true } });
      const currentBranchByDriver = new Map(drivers.map(driver => [driver.id, driver.homeBranchId]));
      for (const period of runs) {
        for (const item of period.runs[0]?.items ?? []) {
          if (!item.driverId || currentBranchByDriver.get(item.driverId) !== period.branchId) continue;
          const snapshot = jsonObject(item.calculationSnapshot);
          const rate = jsonObject(snapshot?.hourlyRate);
          if (!seenDrivers.has(item.driverId) && rate && typeof rate.evidence === 'string' &&
            typeof rate.hourlyVnd === 'number' && Number.isSafeInteger(rate.hourlyVnd) && rate.hourlyVnd > 0) {
            verifiedHourlyRates.push({ driverId: item.driverId, hourlyVnd: rate.hourlyVnd, evidence: rate.evidence });
            seenDrivers.add(item.driverId);
          }
          if (!Array.isArray(snapshot?.sources)) continue;
          for (const source of snapshot.sources) {
            const entry = jsonObject(source);
            const distance = jsonObject(entry?.distance);
            if (!distance || typeof entry?.assignmentId !== 'string' || distance.assignmentId !== entry.assignmentId ||
              typeof distance.meters !== 'number' || !Number.isSafeInteger(distance.meters) || distance.meters < 0 ||
              typeof distance.evidence !== 'string' || seenAssignments.has(entry.assignmentId)) continue;
            verifiedDistances.push({ assignmentId: entry.assignmentId, meters: distance.meters, evidence: distance.evidence });
            seenAssignments.add(entry.assignmentId);
          }
        }
      }
      const { results, excludedDrivers } = await this.calculate(tx, dates, { homeBranch: scope }, { verifiedDistances, verifiedHourlyRates }, true);
      const search = dto.search?.trim().toLocaleLowerCase('vi');
      const filtered = results.filter(({ driver, issues }) =>
        (!search || `${driver.fullName} ${driver.code}`.toLocaleLowerCase('vi').includes(search)) &&
        (!dto.review || (dto.review === 'REVIEW') === (issues.length > 0)))
        .sort((left, right) => left.driver.fullName.localeCompare(right.driver.fullName, 'vi') || left.driver.code.localeCompare(right.driver.code));
      return { month: dto.month, branchId: branchId ?? null, branches: company ? branches : [], branchName: branches.find(row => row.id === branchId)?.name ?? null,
        total: filtered.length, reviewTotal: filtered.filter(row => row.issues.length > 0).length,
        excludedCount: excludedDrivers.length, grossTotal: filtered.reduce((total, row) => total.plus(row.gross), zero).toFixed(),
        items: filtered.slice((dto.page - 1) * dto.pageSize, dto.page * dto.pageSize).map(row => ({ ...row.driver,
          branchName: branches.find(branch => branch.id === row.driver.branchId)?.name,
          tripCount: row.input.trips, mealCount: row.input.meals, reviewIssues: [...new Set(row.issues.map(issue => issue.code))],
          amounts: { base: row.amounts.base.toFixed(), trip: row.item.tripAmount.toFixed(), meals: row.amounts.meals.toFixed(),
            overtime: row.item.overtimeAmount.toFixed(), gross: row.gross.toFixed() } })) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15_000 });
  }

  async detail(user: Principal, id: string, page: number, pageSize: number) {
    assertCompanyPermission(user, 'settings.manage');
    const [run, audit] = await this.db.$transaction([
      this.db.payrollRun.findUnique({ where: { id }, select: { id: true, status: true, runNumber: true, grossAmount: true, createdAt: true,
        payrollPeriod: { select: { branchId: true, code: true, startsOn: true, endsOn: true } }, _count: { select: { items: true } },
        items: { orderBy: { id: 'asc' }, skip: (page - 1) * pageSize, take: pageSize,
          include: { employee: { select: { fullName: true, employeeCode: true } } } } } }),
      this.db.auditLog.findFirst({ where: { entityType: 'PayrollRun', entityId: id, action: draftAction }, select: { changeSummary: true } }),
    ]);
    if (!run || !audit) throw new NotFoundException('Không tìm thấy bảng lương nháp tài xế.');
    return { ...run, summary: audit.changeSummary, page, pageSize, total: run._count.items };
  }

  async ownSummary(user: Principal, month: string) {
    return this.db.$transaction(async tx => {
      const driver = await driverIdentity(tx, user, 'driver.profile.read');
      const item = await this.driverSummaryItem(tx, driver.id, month);
      if (!item) return { month, payroll: null };
      const snapshot = item.calculationSnapshot;
      const issues = snapshot && typeof snapshot === 'object' && 'issues' in snapshot ? snapshot.issues : undefined;
      const { status, createdAt } = item.payrollRun;
      return { month, payroll: { status, calculatedAt: createdAt.toISOString(), currency: item.currency,
        isEstimate: status === 'DRAFT' || status === 'CALCULATED', reviewIssueCount: Array.isArray(issues) ? issues.length : null,
        amounts: { base: item.baseAmount.toFixed(), trip: item.tripAmount.toFixed(), meals: item.allowanceAmount.toFixed(),
          overtime: item.overtimeAmount.toFixed(), deductions: item.deductionAmount.toFixed(), gross: item.netAmount.plus(item.deductionAmount).toFixed(),
          net: item.netAmount.toFixed() } } };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15_000 });
  }

  private async driverSummaryItem(tx: Prisma.TransactionClient, driverId: string, month: string) {
    const item = await tx.payrollItem.findFirst({
      where: { driverId, payrollRun: { status: { in: ['DRAFT', 'CALCULATED', 'APPROVED', 'PAID'] },
        payrollPeriod: { code: month } } },
      // Approved or paid results take precedence over an estimate.
      orderBy: [{ payrollRun: { status: 'desc' } }, { payrollRun: { createdAt: 'desc' } }, { id: 'desc' }],
      select: { baseAmount: true, tripAmount: true, allowanceAmount: true, overtimeAmount: true, deductionAmount: true,
        netAmount: true, currency: true, calculationSnapshot: true, payrollRun: { select: { status: true, createdAt: true } } },
    });
    if (item) return item;
    const dates = payrollMonthDates(month, true);
    if (+dates.startsOn - vietnamOffsetMs > Date.now()) return null;
    const { results } = await this.calculate(tx, dates, { id: driverId }, {}, true);
    const row = results[0];
    if (!row) return null;
    return { ...row.item, deductionAmount: zero, currency: 'VND',
      payrollRun: { status: 'DRAFT' as const, createdAt: new Date() } };
  }
}
