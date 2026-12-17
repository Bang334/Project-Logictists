import { Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post, Query, Req, StreamableFile } from '@nestjs/common';
import { AuthRequest, RequirePermission } from '../auth/access';
import { IncidentPage, ProofQuery, ReportInboxQuery, TripIncidentAction } from './trip-incidents';
import { TripMonitoringService } from './trip-monitoring.service';

@Controller('hub/trip-incidents')
export class TripIncidentInboxController {
  constructor(private readonly service: TripMonitoringService) {}

  @Get() @RequirePermission('trips.read') @Header('Cache-Control', 'private, no-store')
  list(@Req() req: AuthRequest, @Query() query: ReportInboxQuery) {
    return this.service.inbox(req.user, query);
  }
}

@Controller('hub/trips/:tripId')
export class TripMonitoringController {
  constructor(private readonly service: TripMonitoringService) {}

  @Get('driver-proofs') @RequirePermission('trips.read') @Header('Cache-Control','private, no-store')
  photos(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId:string, @Query() q:ProofQuery) {
    return this.service.photos(req.user,tripId,q);
  }

  @Get('driver-proofs/:proofId/content') @RequirePermission('trips.read')
  @Header('Cache-Control','private, no-store') @Header('X-Content-Type-Options','nosniff')
  async content(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId:string, @Param('proofId', ParseUUIDPipe) id:string,
    @Query('view') view?: string) {
    const {bytes,mime}=await this.service.content(req.user,tripId,id,view === 'HISTORY');
    return new StreamableFile(bytes,{type:mime,length:bytes.length,disposition:'inline'});
  }

  @Get('trip-incidents') @RequirePermission('trips.read') @Header('Cache-Control','private, no-store')
  reports(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId:string, @Query() q:IncidentPage) {
    return this.service.reports(req.user,tripId,q);
  }

  @Post('trip-incidents/:id/actions') @RequirePermission('trips.publish')
  respond(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId:string, @Param('id', ParseUUIDPipe) id:string,
    @Body() body:TripIncidentAction, @Headers('idempotency-key') key?:string) {
    return this.service.respond(req.user,tripId,id,body,key);
  }
}
