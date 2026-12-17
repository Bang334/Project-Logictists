import { Body, ConflictException, Controller, Get, Header, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { assertCompanyPermission, AuthRequest, RequirePermission } from '../auth/access';
import { HubPageDto } from '../hub/hub.dto';
import { PrismaService } from '../prisma/prisma.service';
import { DriverPayPreviewDto, UpdateDriverPayPolicyDto } from './dto/driver-pay-policy.dto';
import { CreateDriverPayrollDraftDto, DriverPayrollStatsDto } from './dto/driver-payroll.dto';
import { driverPayPolicyId, previewDriverPay, readDriverPayPolicy } from './driver-pay-policy';
import { DriverPayrollService } from './driver-payroll.service';

@Controller('settings/driver-pay')
@RequirePermission('settings.manage')
export class DriverPayPolicyController {
  constructor(private readonly db: PrismaService, private readonly payroll: DriverPayrollService) {}

  @Get()
  get(@Req() req: AuthRequest) {
    assertCompanyPermission(req.user, 'settings.manage');
    return readDriverPayPolicy(this.db);
  }

  @Put()
  update(@Req() req: AuthRequest, @Body() dto: UpdateDriverPayPolicyDto) {
    assertCompanyPermission(req.user, 'settings.manage');
    const { expectedVersion, ...rates } = dto;
    return this.db.$transaction(async tx => {
      const before = await readDriverPayPolicy(tx);
      const updated = await tx.driverPayPolicy.updateMany({
        where: { id: driverPayPolicyId, version: expectedVersion },
        data: { ...rates, version: { increment: 1 } },
      });
      if (updated.count !== 1) throw new ConflictException('Mức lương mặc định đã thay đổi. Hãy tải lại cấu hình.');
      const after = await readDriverPayPolicy(tx);
      await tx.auditLog.create({ data: {
        entityType: 'DriverPayPolicy', entityId: after.id, action: 'UPDATE_DRIVER_PAY_POLICY',
        performedBy: req.user.id, actorUserId: req.user.id,
        changeSummary: {
          before: { ...before, updatedAt: before.updatedAt.toISOString() },
          after: { ...after, updatedAt: after.updatedAt.toISOString() },
        },
      } });
      return after;
    }, { timeout: 15_000 });
  }

  @Post('preview')
  @HttpCode(200)
  async preview(@Req() req: AuthRequest, @Body() dto: DriverPayPreviewDto) {
    assertCompanyPermission(req.user, 'settings.manage');
    return previewDriverPay(await readDriverPayPolicy(this.db), dto);
  }

  @Post('drafts')
  draft(@Req() req: AuthRequest, @Body() dto: CreateDriverPayrollDraftDto, @Headers('idempotency-key') key?: string) {
    return this.payroll.draft(req.user, dto, key);
  }

  @Get('statistics')
  @RequirePermission('authenticated')
  @Header('Cache-Control', 'private, no-store')
  statistics(@Req() req: AuthRequest, @Query() query: DriverPayrollStatsDto) {
    return this.payroll.statistics(req.user, query);
  }

  @Get('drafts/:id')
  detail(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() page: HubPageDto) {
    return this.payroll.detail(req.user, id, page.page, page.pageSize);
  }
}
