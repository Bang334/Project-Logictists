import { BadRequestException, Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post, Query, Req, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthRequest, RequirePermission } from '../auth/access';
import { AssignmentResponseDto, ConfirmDriverPresenceDto, DriverPackageIncidentDto, DriverPackagePhotoDto, DriverPageDto, DriverPresenceQueryDto, DriverRestDto, DriverVersionDto, maxDriverPhotoBytes } from './driver.dto';
import { HubDriverService } from './driver.service';
import { IncidentPage, ReportTripIncident } from './trip-incidents';
import { GpsBatchDto } from './gps.boundary';
import { HubVersionDto } from '../hub/hub.dto';

@Controller('hub/driver')
@RequirePermission('authenticated')
export class HubDriverController {
  constructor(private readonly driver: HubDriverService) {}

  @Get('presence') @Header('Cache-Control', 'private, no-store')
  presence(@Req() req: AuthRequest, @Query() query: DriverPresenceQueryDto) {
    return this.driver.presence(req.user, query);
  }

  @Post('presence')
  confirmPresence(@Req() req: AuthRequest, @Body() body: ConfirmDriverPresenceDto, @Headers('idempotency-key') key?: string) {
    return this.driver.confirmPresence(req.user, body, key);
  }

  @Get('assignments')
  list(@Req() req: AuthRequest, @Query() query: DriverPageDto) {
    return this.driver.list(req.user, query);
  }

  @Get('assignments/:tripId') @Header('Cache-Control', 'private, no-store')
  detail(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string) {
    return this.driver.detail(req.user, tripId);
  }

  @Post('assignments/:tripId/visits/:stopId/arrive')
  arrive(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('stopId', ParseUUIDPipe) stopId: string, @Body() body: HubVersionDto,
    @Headers('idempotency-key') key?: string) {
    return this.driver.visitMilestone(req.user, tripId, stopId, 'arrive', body.version, key);
  }

  @Post('assignments/:tripId/visits/:stopId/depart')
  depart(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('stopId', ParseUUIDPipe) stopId: string, @Body() body: HubVersionDto,
    @Headers('idempotency-key') key?: string) {
    return this.driver.visitMilestone(req.user, tripId, stopId, 'depart', body.version, key);
  }

  @Get('assignments/:tripId/published-plan')
  @Header('Cache-Control', 'private, no-store')
  publishedPlan(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string) {
    return this.driver.publishedPlan(req.user, tripId);
  }

  @Post('assignments/:tripId/:assignmentId/response')
  respond(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @Headers('idempotency-key') key: string | undefined, @Body() body: AssignmentResponseDto) {
    return this.driver.respond(req.user, tripId, assignmentId, body, key);
  }

  @Post('assignments/:tripId/:assignmentId/explicit-start')
  start(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @Headers('idempotency-key') key: string | undefined, @Body() body: DriverVersionDto) {
    return this.driver.start(req.user, tripId, assignmentId, body, key);
  }

  @Post('assignments/:tripId/executions/:executionId/renew')
  renew(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('executionId', ParseUUIDPipe) executionId: string) {
    return this.driver.renew(req.user, tripId, executionId);
  }

  @Post('assignments/:tripId/executions/:executionId/rest')
  rest(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('executionId', ParseUUIDPipe) executionId: string, @Body() body: DriverRestDto,
    @Headers('idempotency-key') key: string | undefined) {
    return this.driver.recordRest(req.user, tripId, executionId, body, key);
  }

  @Post('assignments/:tripId/executions/:executionId/gps')
  ingest(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('executionId', ParseUUIDPipe) executionId: string, @Body() body: GpsBatchDto) {
    return this.driver.ingest(req.user, tripId, executionId, body);
  }

  @Get('assignments/:tripId/executions/:executionId/gps/latest')
  latest(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('executionId', ParseUUIDPipe) executionId: string) {
    return this.driver.latestPosition(req.user, tripId, executionId);
  }

  @Post('assignments/:tripId/executions/:executionId/proofs')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: maxDriverPhotoBytes, fields: 12, files: 1, fieldSize: 8192 } }))
  photo(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('executionId', ParseUUIDPipe) executionId: string, @Headers('idempotency-key') key: string | undefined,
    @Body() body: DriverPackagePhotoDto, @UploadedFile() file?: Express.Multer.File) {
    if (!file || file.mimetype !== body.mime) throw new BadRequestException({ code: 'INVALID_PHOTO_BYTES' });
    return this.driver.photo(req.user, tripId, executionId, body, file.buffer, key);
  }

  @Get('assignments/:tripId/proof-readiness')
  @Header('Cache-Control', 'private, no-store')
  readiness(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string) {
    return this.driver.proofReadiness(req.user, tripId);
  }

  @Get('assignments/:tripId/proof-history')
  @Header('Cache-Control', 'private, no-store')
  proofHistory(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string, @Query() page: DriverPageDto) {
    return this.driver.proofHistory(req.user, tripId, page);
  }

  @Get('assignments/:tripId/proof-history/:proofId/content')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async historicalPhoto(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('proofId', ParseUUIDPipe) id: string) {
    const { bytes, mime } = await this.driver.readProof(req.user, tripId, null, id);
    return new StreamableFile(bytes, { type: mime, disposition: 'attachment', length: bytes.length });
  }

  @Get('assignments/:tripId/executions/:executionId/proofs/:proofId')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async proof(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('executionId', ParseUUIDPipe) executionId: string, @Param('proofId', ParseUUIDPipe) proofId: string) {
    const { bytes, mime } = await this.driver.readProof(req.user, tripId, executionId, proofId);
    return new StreamableFile(bytes, { type: mime, disposition: 'attachment', length: bytes.length });
  }

  @Get('assignments/:tripId/executions/:executionId/proofs')
  listProofs(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('executionId', ParseUUIDPipe) executionId: string) {
    return this.driver.listProofs(req.user, tripId, executionId);
  }

  @Post('assignments/:tripId/executions/:executionId/package-incidents')
  reportIncident(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('executionId', ParseUUIDPipe) executionId: string, @Headers('idempotency-key') key: string | undefined,
    @Body() body: DriverPackageIncidentDto) {
    return this.driver.reportIncident(req.user, tripId, executionId, body, key);
  }

  @Post('assignments/:tripId/executions/:executionId/trip-incidents')
  reportTrip(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('executionId', ParseUUIDPipe) executionId: string, @Headers('idempotency-key') key: string | undefined,
    @Body() body: ReportTripIncident) {
    return this.driver.reportTripIncident(req.user, tripId, executionId, body, key);
  }

  @Get('assignments/:tripId/trip-incidents') @Header('Cache-Control', 'private, no-store')
  reports(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string, @Query() q: IncidentPage) {
    return this.driver.tripIncidents(req.user, tripId, q);
  }

  @Get('assignments/:tripId/package-incidents')
  incidents(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string) {
    return this.driver.incidents(req.user, tripId);
  }
}
