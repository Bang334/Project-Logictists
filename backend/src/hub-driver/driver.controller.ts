import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { AuthRequest, RequirePermission } from '../auth/access';
import { AssignmentResponseDto, DriverPageDto, DriverVersionDto } from './driver.dto';
import { HubDriverService } from './driver.service';

@Controller('hub/driver')
@RequirePermission('authenticated')
export class HubDriverController {
  constructor(private readonly driver: HubDriverService) {}

  @Get('assignments')
  list(@Req() req: AuthRequest, @Query() query: DriverPageDto) {
    return this.driver.list(req.user, query);
  }

  @Get('assignments/:tripId')
  detail(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string) {
    return this.driver.detail(req.user, tripId);
  }

  @Post('assignments/:tripId/:assignmentId/response')
  respond(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @Headers('idempotency-key') key: string | undefined, @Body() body: AssignmentResponseDto) {
    return this.driver.respond(req.user, tripId, assignmentId, body, key);
  }

  @Post('assignments/:tripId/:assignmentId/explicit-start')
  start(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string, @Body() body: DriverVersionDto) {
    return this.driver.start(req.user, tripId, assignmentId, body);
  }

  @Get('assignments/:tripId/package-incidents')
  incidents(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string) {
    return this.driver.incidents(req.user, tripId);
  }
}
