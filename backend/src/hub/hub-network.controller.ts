import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Query, Req } from '@nestjs/common';
import { AuthRequest, RequirePermission } from '../auth/access';
import { HubBranchRegionDto, HubPageDto, HubWarehouseProvinceDto } from './hub.dto';
import { HubNetworkService } from './hub-network.service';

@Controller('hub/network')
export class HubNetworkController {
  constructor(private readonly service: HubNetworkService) {}
  @Get('regions') @RequirePermission('warehouses.manage') regions(@Req() req: AuthRequest) { return this.service.regions(req.user); }
  @Get('branches') @RequirePermission('warehouses.manage') branches(@Req() req: AuthRequest, @Query() query: HubPageDto) { return this.service.branches(req.user, query); }
  @Patch('branches/:id/region') @RequirePermission('warehouses.manage') region(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubBranchRegionDto, @Headers('idempotency-key') key?: string) { return this.service.setRegion(req.user, id, dto, key); }
  @Patch('warehouses/:id/province') @RequirePermission('warehouses.manage') province(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubWarehouseProvinceDto, @Headers('idempotency-key') key?: string) { return this.service.setProvince(req.user, id, dto, key); }
}
