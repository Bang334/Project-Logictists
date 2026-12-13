import { BadRequestException, Body, Controller, DefaultValuePipe, Get, Header, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { AuthRequest, RequirePermission } from '../auth/access';
import { HubPageDto } from '../hub/hub.dto';
import { ConfirmTripActualCostsDto, RecordTripCostDto, ReviewTripCostDto, SaveTripEstimateDto, SelectCostOptionDto } from './trip-cost.dto';
import { TripCostService } from './trip-cost.service';

@Controller('trips/:tripId/costs')
@RequirePermission('trips.read')
export class TripCostController {
  constructor(private readonly costs: TripCostService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  ledger(@Param('tripId', ParseUUIDPipe) id: string, @Req() req: AuthRequest, @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number) {
    if (page < 1 || page > 10000) throw new BadRequestException('Trang không hợp lệ.');
    return this.costs.ledger(id, req.user, page);
  }

  @Put('estimate')
  @RequirePermission('trips.publish')
  saveEstimate(@Param('tripId', ParseUUIDPipe) id: string, @Body() dto: SaveTripEstimateDto, @Req() req: AuthRequest) {
    return this.costs.saveEstimate(id, dto, req.user);
  }

  @Post('actual')
  @RequirePermission('trips.publish')
  record(@Param('tripId', ParseUUIDPipe) id: string, @Body() dto: RecordTripCostDto, @Req() req: AuthRequest) {
    return this.costs.record(id, dto, req.user);
  }

  @Patch('actual/:entryId')
  @RequirePermission('trips.approve')
  review(@Param('tripId', ParseUUIDPipe) id: string, @Param('entryId', ParseUUIDPipe) entryId: string, @Body() dto: ReviewTripCostDto, @Req() req: AuthRequest) {
    return this.costs.review(id, entryId, dto, req.user);
  }
}

@Controller('trip-costs/optimization-jobs')
@RequirePermission('trips.plan')
export class TripCostOptionController {
  constructor(private readonly costs: TripCostService) {}

  @Post(':jobId/apply')
  apply(@Param('jobId', ParseUUIDPipe) jobId: string, @Body() dto: SelectCostOptionDto, @Req() req: AuthRequest) {
    return this.costs.applyOption(jobId, dto, req.user);
  }
}

@Controller('trip-costs/actual')
@RequirePermission('trips.approve')
export class TripActualCostController {
  constructor(private readonly costs: TripCostService) {}

  @Get() @Header('Cache-Control', 'private, no-store')
  list(@Req() req: AuthRequest, @Query() query: HubPageDto) {
    return this.costs.listActualCosts(req.user, query);
  }

  @Post(':tripId/confirm')
  confirm(@Param('tripId', ParseUUIDPipe) id: string, @Body() body: ConfirmTripActualCostsDto, @Req() req: AuthRequest) {
    return this.costs.confirmActualCosts(id, body.confirmationToken, req.user);
  }
}
