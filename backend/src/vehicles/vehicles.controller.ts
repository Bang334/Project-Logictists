import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query, Req, ParseEnumPipe } from '@nestjs/common';
import { VehicleStatus } from '@prisma/client';
import { TransportMode } from '../orders/hub-order-mode';
import { Headers, Post } from '@nestjs/common';
import { VehiclesService } from './vehicles.service';
import { UpdateVehicleDto } from './dto/update-vehicle.dto';
import { AuthRequest, RequirePermission } from '../auth/access';
import { ApproveHubVehicleUseDto } from './dto/approve-hub-vehicle-use.dto';

@Controller('vehicles')
export class VehiclesController {
  constructor(private readonly service: VehiclesService) {}
  @RequirePermission('vehicles.read')
  @Get()
  findAll(@Req() req: AuthRequest, @Query('branchId') branchId?: string, @Query('status', new ParseEnumPipe(VehicleStatus, { optional: true })) status?: VehicleStatus) {
    return this.service.findAll(req.user, branchId, status);
  }
  @RequirePermission('vehicles.read')
  @Get('available')
  available(@Req() req: AuthRequest, @Query('branchId') branchId?: string,
    @Query('transportMode', new ParseEnumPipe(TransportMode, { optional: true })) transportMode?: TransportMode,
    @Query('at') at?: string, @Query('until') until?: string, @Query('planningAt') planningAt?: string) {
    return this.service.getAvailable(req.user, branchId, transportMode === TransportMode.HUB_TO_HUB, at, until, planningAt);
  }
  @RequirePermission('vehicles.read')
  @Get('types')
  types() { return this.service.findTypes(); }
  @RequirePermission('trips.approve')
  @Get('hub-use-approvals')
  hubUseApprovals(@Req() req: AuthRequest, @Query('branchId') branchId?: string) {
    return this.service.getHubUseApprovals(req.user, branchId);
  }
  @RequirePermission('trips.approve')
  @Post(':id/hub-use-approval')
  approveHubUse(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ApproveHubVehicleUseDto,
    @Headers('idempotency-key') key?: string) {
    return this.service.approveHubUse(req.user, id, dto, key);
  }
  @RequirePermission('vehicles.read')
  @Get(':id')
  findOne(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) { return this.service.findOne(id, req.user); }
  @RequirePermission('vehicles.manage')
  @Patch(':id')
  update(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateVehicleDto) { return this.service.update(id, dto, req.user); }
}
