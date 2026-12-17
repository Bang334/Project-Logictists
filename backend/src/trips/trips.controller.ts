import { TransportMode } from '../orders/hub-order-mode';
import { AuthRequest, RequirePermission, TRIP_SCHEDULE_PUBLISH } from '../auth/access';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  ParseEnumPipe,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import { TripsService } from './trips.service';
import { HubCommandService, hubJson } from '../hub/hub-command.service';
import { CreateTripDto } from './dto/create-trip.dto';
import { Role, TripStatus } from '@prisma/client';
import { OptimizeTripDto } from './dto/optimize-trip.dto';
import { RunAutomaticOptimizationDto } from './dto/run-automatic-optimization.dto';
import { RunDemoOptimizationDto } from './dto/run-demo-optimization.dto';
import {
  ApplyDriverScheduleDemoDayDto,
  ApplyDriverScheduleDemoDto,
  CancelDriverScheduleReplanDto,
  DEMO_DATASET_IDS,
  ReplanDriverScheduleDemoDto,
  StartDriverScheduleDemoDto,
} from './dto/replan-driver-schedule-demo.dto';
import { OptimizationJobsService } from './optimization-jobs.service';
import { Roles } from '../auth/roles.decorator';
import { PublishTripDto } from './dto/publish-trip.dto';
import { UpdateTripPlanDto } from './dto/update-trip-plan.dto';
import { ApplyOptimizationCandidateDto } from './dto/apply-optimization-candidate.dto';
import { DetachUnpickedOrdersDto } from './dto/detach-unpicked-orders.dto';
import { ReplaceTripDriverDto } from './dto/replace-trip-driver.dto';

@Controller('trips')
@RequirePermission('trips.read')
export class TripsController {
  constructor(
    private readonly tripsService: TripsService,
    private readonly optimizationJobs: OptimizationJobsService,
    private readonly commands: HubCommandService,
  ) {}

  @Get()
  findAll(
    @Req() req: AuthRequest,
    @Query('status') status?: TripStatus,
    @Query('branchId') branchId?: string,
  ) {
    return this.tripsService.findAll(req.user, status, branchId);
  }

  @Post()
  @RequirePermission('trips.plan')
  create(
    @Req() req: AuthRequest,
    @Body() createTripDto: CreateTripDto,
  ) {
    return this.tripsService.create(createTripDto, req.user);
  }

  @Get('demo/cases')
  @RequirePermission('trips.read')
  getDemoCases() {
    return this.tripsService.getDemoCases();
  }

  @Get('demo/cases/:caseId')
  @RequirePermission('trips.read')
  getDemoCasePayload(@Param('caseId') caseId: string) {
    return this.tripsService.getDemoCasePayload(caseId);
  }

  @Post('demo/run')
  @RequirePermission('trips.plan')
  runDemoOptimization(@Body() body: RunDemoOptimizationDto) {
    return this.tripsService.runDemoOptimization(body);
  }

  @Post('demo/run/jobs')
  @HttpCode(202)
  @RequirePermission('trips.plan')
  startDemoOptimizationJob(
    @Req() req: AuthRequest,
    @Body() body: RunDemoOptimizationDto,
  ) {
    return this.tripsService.startDemoOptimizationJob(body, req.user);
  }

  @Get('demo/run/jobs/:id')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('trips.plan')
  getDemoOptimizationJob(
    @Req() req: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.tripsService.getDemoOptimizationJob(id, req.user);
  }

  @Post('demo/run/jobs/:id/stop')
  @HttpCode(200)
  @RequirePermission('trips.plan')
  stopDemoOptimizationJob(
    @Req() req: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.tripsService.stopDemoOptimizationJob(id, req.user);
  }

  @Post('demo/run/jobs/:id/cancel')
  @HttpCode(200)
  @RequirePermission('trips.plan')
  cancelDemoOptimizationJob(
    @Req() req: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.tripsService.cancelDemoOptimizationJob(id, req.user);
  }

  @Get('demo/driver-schedule')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('trips.plan')
  getDriverScheduleDemo(@Query('datasetId') datasetId?: string) {
    if (datasetId !== undefined && !DEMO_DATASET_IDS.includes(datasetId as (typeof DEMO_DATASET_IDS)[number])) {
      throw new BadRequestException('Bộ dữ liệu demo không hợp lệ.');
    }
    return this.tripsService.requestDriverScheduleDemo(
      '',
      undefined,
      datasetId ? { dataset_id: datasetId } : undefined,
    );
  }

  @Get('demo/database-schedule')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('trips.plan')
  getDatabaseScheduleDemo() {
    return this.tripsService.requestDatabaseScheduleDemo();
  }

  @Post('demo/database-schedule/jobs')
  @HttpCode(202)
  @RequirePermission('trips.plan')
  startDatabaseScheduleDemo(@Req() req: AuthRequest, @Body() body: StartDriverScheduleDemoDto) {
    return this.tripsService.requestDatabaseScheduleDemo({
      owner_id: req.user.id, request_id: body.requestId, optimize_all: body.optimizeAll ?? false,
    });
  }

  @Post('demo/driver-schedule/jobs')
  @HttpCode(202)
  @RequirePermission('trips.plan')
  startDriverScheduleDemo(@Req() req: AuthRequest, @Body() body: StartDriverScheduleDemoDto) {
    return this.tripsService.requestDriverScheduleDemo('/jobs', {
      optimize_all: body.optimizeAll ?? false,
      owner_id: req.user.id,
      request_id: body.requestId,
      ...(body.datasetId ? { dataset_id: body.datasetId } : {}),
    });
  }

  @Get('demo/driver-schedule/jobs/:id')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('trips.plan')
  getDriverScheduleDemoJob(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.tripsService.requestDriverScheduleDemo(`/jobs/${id}`, undefined, { owner_id: req.user.id });
  }

  @Post('demo/driver-schedule/jobs/:id/stop')
  @HttpCode(200)
  @RequirePermission('trips.plan')
  stopDriverScheduleDemoJob(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.tripsService.requestDriverScheduleDemo(`/jobs/${id}/stop`, { owner_id: req.user.id });
  }

  @Post('demo/driver-schedule/jobs/:id/cancel')
  @HttpCode(200)
  @RequirePermission('trips.plan')
  cancelDriverScheduleDemoJob(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.tripsService.requestDriverScheduleDemo(`/jobs/${id}/cancel`, { owner_id: req.user.id });
  }

  @Post('demo/driver-schedule/jobs/:id/apply')
  @HttpCode(200)
  @RequirePermission('trips.plan')
  applyDriverScheduleDemoJob(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: ApplyDriverScheduleDemoDto) {
    return this.tripsService.requestDriverScheduleDemo(`/jobs/${id}/apply`, {
      owner_id: req.user.id,
      candidate_number: body.candidateNumber,
      ...(body.datasetId ? { dataset_id: body.datasetId } : {}),
    });
  }

  @Post('demo/driver-schedule/snapshots/:id/apply')
  @HttpCode(200)
  @RequirePermission('trips.plan')
  async applyDriverScheduleDemoDay(
    @Req() req: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body?: ApplyDriverScheduleDemoDayDto,
  ) {
    if (body?.sourceJobId) await this.optimizationJobs.authorizeRollingScheduleDemo(req.user, body.sourceJobId);
    return this.tripsService.requestDriverScheduleDemo(`/snapshots/${id}/apply`, {
      owner_id: req.user.id,
      ...(body?.sourceJobId ? { source_job_id: body.sourceJobId } : {}),
      ...(body?.datasetId ? { dataset_id: body.datasetId } : {}),
    });
  }

  @Post('demo/driver-schedule/replan')
  @HttpCode(200)
  @RequirePermission('trips.plan')
  async replanDriverScheduleDemo(@Req() req: AuthRequest, @Body() body: ReplanDriverScheduleDemoDto) {
    if (body.sourceJobId) await this.optimizationJobs.authorizeRollingScheduleDemo(req.user, body.sourceJobId);
    return this.tripsService.requestDriverScheduleDemo('/replan', {
      day: body.day,
      previous_snapshot_id: body.previousSnapshotId,
      added_order_ids: body.addedOrderIds,
      owner_id: req.user.id,
      ...(body.sourceJobId ? { source_job_id: body.sourceJobId } : {}),
      ...(body.datasetId ? { dataset_id: body.datasetId } : {}),
    });
  }

  @Post('demo/driver-schedule/replan/jobs')
  @HttpCode(202)
  @RequirePermission('trips.plan')
  async startDriverScheduleReplan(@Req() req: AuthRequest, @Body() body: ReplanDriverScheduleDemoDto) {
    if (body.sourceJobId) await this.optimizationJobs.authorizeRollingScheduleDemo(req.user, body.sourceJobId);
    return this.tripsService.requestDriverScheduleDemo('/replan/jobs', {
      day: body.day,
      previous_snapshot_id: body.previousSnapshotId,
      added_order_ids: body.addedOrderIds,
      owner_id: req.user.id,
      ...(body.sourceJobId ? { source_job_id: body.sourceJobId } : {}),
      ...(body.datasetId ? { dataset_id: body.datasetId } : {}),
    });
  }

  @Get('demo/driver-schedule/replan/jobs/:id')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('trips.plan')
  async getDriverScheduleReplan(
    @Req() req: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('sourceJobId', new ParseUUIDPipe({ optional: true })) sourceJobId?: string,
  ) {
    if (sourceJobId) await this.optimizationJobs.authorizeRollingScheduleDemo(req.user, sourceJobId);
    return this.tripsService.requestDriverScheduleDemo(`/replan/jobs/${id}`, undefined, {
      owner_id: req.user.id,
      ...(sourceJobId ? { source_job_id: sourceJobId } : {}),
    });
  }

  @Post('demo/driver-schedule/replan/jobs/:id/stop')
  @HttpCode(200)
  @RequirePermission('trips.plan')
  async stopDriverScheduleReplan(
    @Req() req: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body?: CancelDriverScheduleReplanDto,
  ) {
    if (body?.sourceJobId) await this.optimizationJobs.authorizeRollingScheduleDemo(req.user, body.sourceJobId);
    return this.tripsService.requestDriverScheduleDemo(`/replan/jobs/${id}/stop`, {
      owner_id: req.user.id,
      ...(body?.sourceJobId ? { source_job_id: body.sourceJobId } : {}),
    });
  }

  @Post('demo/driver-schedule/replan/jobs/:id/cancel')
  @HttpCode(200)
  @RequirePermission('trips.plan')
  async cancelDriverScheduleReplan(
    @Req() req: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body?: CancelDriverScheduleReplanDto,
  ) {
    if (body?.sourceJobId) await this.optimizationJobs.authorizeRollingScheduleDemo(req.user, body.sourceJobId);
    return this.tripsService.requestDriverScheduleDemo(`/replan/jobs/${id}/cancel`, {
      owner_id: req.user.id,
      ...(body?.sourceJobId ? { source_job_id: body.sourceJobId } : {}),
    });
  }

  @Post('optimize')
  @RequirePermission('trips.plan')
  optimize(@Req() req: AuthRequest, @Body() body: OptimizeTripDto) {
    return this.tripsService.runOptimization(body, req.user);
  }

  @Post('automatic-optimization')
  @RequirePermission('trips.plan')
  runAutomaticOptimization(
    @Req() req: AuthRequest,
    @Body() body: RunAutomaticOptimizationDto,
  ) {
    return this.optimizationJobs.create(req.user, body);
  }

  @Get('automatic-optimization/jobs')
  @RequirePermission('trips.plan')
  listAutomaticOptimizationJobs(
    @Req() req: AuthRequest,
    @Query('branchId') branchId?: string,
  ) {
    return this.optimizationJobs.list(req.user, branchId);
  }

  @Get('automatic-optimization/jobs/latest')
  @RequirePermission('trips.plan')
  getLatestAutomaticOptimizationJob(
    @Req() req: AuthRequest,
    @Query('branchId') branchId?: string,
    @Query('transportMode', new ParseEnumPipe(TransportMode, { optional: true })) transportMode?: TransportMode,
  ) {
    return this.optimizationJobs.getLatestRestorable(req.user, branchId, transportMode);
  }

  @Get('automatic-optimization/jobs/:jobId')
  @RequirePermission('trips.plan')
  getAutomaticOptimizationJob(
    @Req() req: AuthRequest,
    @Param('jobId') jobId: string,
  ) {
    return this.optimizationJobs.get(req.user, jobId);
  }

  @Post('automatic-optimization/jobs/:jobId/stop')
  @HttpCode(200)
  @RequirePermission('trips.plan')
  stopAutomaticOptimizationJob(
    @Req() req: AuthRequest,
    @Param('jobId') jobId: string,
  ) {
    return this.optimizationJobs.stopAndTakeBest(req.user, jobId);
  }

  @Post('automatic-optimization/jobs/:jobId/cancel')
  @RequirePermission('trips.plan')
  cancelAutomaticOptimizationJob(
    @Req() req: AuthRequest,
    @Param('jobId') jobId: string,
  ) {
    return this.optimizationJobs.cancel(req.user, jobId);
  }

  @Post('automatic-optimization/jobs/:jobId/apply')
  @RequirePermission('trips.plan')
  applyAutomaticOptimizationJob(
    @Req() req: AuthRequest,
    @Param('jobId') jobId: string,
    @Body() body: ApplyOptimizationCandidateDto,
  ) {
    return this.optimizationJobs.apply(req.user, jobId, body.candidateNumber);
  }

  @Get('automatic-optimization/jobs/:jobId/candidates/:candidateNumber')
  @RequirePermission('trips.plan')
  getAutomaticOptimizationCandidate(
    @Req() req: AuthRequest,
    @Param('jobId') jobId: string,
    @Param('candidateNumber', ParseIntPipe) candidateNumber: number,
  ) {
    return this.optimizationJobs.getCandidate(req.user, jobId, candidateNumber);
  }

  @Post('automatic-optimization/jobs/:jobId/candidates/:candidateNumber/schedule-demo')
  @HttpCode(200)
  @RequirePermission('trips.plan')
  openRollingScheduleDemo(
    @Req() req: AuthRequest,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('candidateNumber', ParseIntPipe) candidateNumber: number,
  ) {
    return this.optimizationJobs.openRollingScheduleDemo(req.user, jobId, candidateNumber);
  }

  @Get('automatic-optimization/jobs/:jobId/schedule-demo/snapshots/:snapshotId')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('trips.plan')
  async getRollingScheduleDemoSnapshot(
    @Req() req: AuthRequest,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @Param('snapshotId', ParseUUIDPipe) snapshotId: string,
  ) {
    await this.optimizationJobs.authorizeRollingScheduleDemo(req.user, jobId);
    return this.tripsService.requestDriverScheduleDemo(`/rolling-snapshots/${snapshotId}`, undefined, {
      owner_id: req.user.id, source_job_id: jobId,
    });
  }

  @Get('automatic-optimization/jobs/:jobId/export')
  @RequirePermission('trips.plan')
  async exportAutomaticOptimizationCandidates(
    @Req() req: AuthRequest,
    @Param('jobId') jobId: string,
  ) {
    const exported = await this.optimizationJobs.exportCandidates(req.user, jobId);
    return new StreamableFile(exported.buffer, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: `attachment; filename="${exported.filename}"`,
    });
  }

  @Get(':id/load-profile')
  getLoadProfile(
    @Req() req: AuthRequest,
    @Param('id') id: string,
  ) {
    return this.tripsService.getLoadProfile(id, req.user);
  }

  @Get(':id/load-plan')
  @RequirePermission('authenticated')
  @Roles(Role.ADMIN, Role.DISPATCHER, Role.DRIVER)
  getLoadPlan(
    @Req() req: AuthRequest,
    @Param('id') id: string,
  ) {
    return this.tripsService.getLoadPlan(id, req.user);
  }

  @Get(':id')
  findOne(
    @Req() req: AuthRequest,
    @Param('id') id: string,
  ) {
    return this.tripsService.findOneAuthorized(id, req.user);
  }

  @Patch(':id/approve')
  @RequirePermission('trips.approve')
  approve(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: PublishTripDto) {
    return this.tripsService.approvePlan(id, body, req.user);
  }

  @Get(':id/driver-replacement/candidates')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('trips.publish')
  driverReplacementCandidates(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.tripsService.replacementDriverCandidates(id, req.user);
  }

  @Post(':id/driver-replacement')
  @HttpCode(200)
  @RequirePermission('trips.publish')
  replaceTripDriver(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: ReplaceTripDriverDto) {
    return this.tripsService.replaceTripDriver(id, body, req.user);
  }

  @Patch(':id/publish')
  @RequirePermission(TRIP_SCHEDULE_PUBLISH)
  publish(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: PublishTripDto,
    @Headers('idempotency-key') key?: string,
  ) {
    if (key === undefined) return this.tripsService.publish(id, body, req.user);
    return this.commands.run(req.user, 'PUBLISH_TRIP', key, { id, ...body },
      (tx, actor) => this.tripsService.authorizePublishReceipt(tx, id, actor),
      async (tx, _commandId, actor) => {
        const published = await this.tripsService.publish(id, body, actor, tx);
        return hubJson({ id: published.id, tripNumber: published.tripNumber, status: published.status,
          version: published.version, publishedAt: published.publishedAt });
      });
  }

  @Patch(':id/plan')
  @RequirePermission('trips.plan')
  updatePlan(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: UpdateTripPlanDto,
  ) {
    return this.tripsService.updatePlan(id, body, req.user);
  }

  @Post(':id/detach-unpicked')
  @RequirePermission('trips.plan')
  detachUnpicked(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: DetachUnpickedOrdersDto,
  ) {
    return this.tripsService.detachUnpickedOrders(id, body, req.user);
  }
}
