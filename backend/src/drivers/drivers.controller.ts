import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req, ParseEnumPipe } from '@nestjs/common';
import { DriverStatus } from '@prisma/client';
import { TransportMode } from '../orders/hub-order-mode';
import { DriversService } from './drivers.service';
import { UpdateDriverDto } from './dto/update-driver.dto';
import { AuthRequest, RequirePermission } from '../auth/access';

import { DecideManualShiftDto, RequestManualShiftDto } from './dto/manual-shift.dto';

@Controller('drivers')
export class DriversController {
  constructor(private readonly service: DriversService) {}
  @RequirePermission('drivers.read')
  @Get()
  findAll(
    @Req() req: AuthRequest,
    @Query('branchId') branchId?: string,
    @Query('status', new ParseEnumPipe(DriverStatus, { optional: true })) status?: DriverStatus,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('availability') availability?: string,
    @Query('licenseClass') licenseClass?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.findAll(req.user, branchId, status, {
      from,
      to,
      availability,
      licenseClass,
      page: page !== undefined ? Number(page) : undefined,
      limit: limit !== undefined ? Number(limit) : undefined,
    });
  }
  @RequirePermission('drivers.read')
  @Get('available')
  available(@Req() req: AuthRequest, @Query('branchId') branchId?: string,
    @Query('transportMode', new ParseEnumPipe(TransportMode, { optional: true })) transportMode?: TransportMode,
    @Query('at') at?: string) {
    return this.service.getAvailable(req.user, branchId, transportMode === TransportMode.HUB_TO_HUB, at);
  }
  @RequirePermission('drivers.read')
  @Get('manual-planning')
  manualPlanning(@Req() req: AuthRequest, @Query('branchId', ParseUUIDPipe) branchId: string,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string, @Query('at') at: string, @Query('until') until: string) {
    return this.service.manualPlanning(req.user, branchId, warehouseId, at, until);
  }
  @RequirePermission('authenticated')
  @Get('manual-shift-requests')
  manualShiftRequests(@Req() req: AuthRequest, @Query('branchId', ParseUUIDPipe) branchId: string) {
    return this.service.manualShiftRequests(req.user, branchId);
  }
  @RequirePermission('trips.plan')
  @Post('manual-shift-requests')
  requestManualShift(@Req() req: AuthRequest, @Body() dto: RequestManualShiftDto,
    @Headers('idempotency-key') key?: string) {
    return this.service.requestManualShift(req.user, dto, key);
  }
  @RequirePermission('trips.approve')
  @Post('manual-shift-requests/:id/decision')
  decideManualShift(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DecideManualShiftDto, @Headers('idempotency-key') key?: string) {
    return this.service.decideManualShift(req.user, id, dto, key);
  }
  @RequirePermission('drivers.read')
  @Get(':id')
  findOne(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) { return this.service.findOne(id, req.user); }
  @RequirePermission('drivers.manage')
  @Patch(':id')
  update(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDriverDto) { return this.service.update(id, dto, req.user); }
}
