"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.OptimizationJobsService = exports.OPTIMIZATION_JOB_NAME = exports.OPTIMIZATION_QUEUE = void 0;
const access_1 = require("../auth/access");
const common_1 = require("@nestjs/common");
const bullmq_1 = require("@nestjs/bullmq");
const client_1 = require("@prisma/client");
const crypto_1 = require("crypto");
const bullmq_2 = require("bullmq");
const prisma_service_1 = require("../prisma/prisma.service");
const branch_scope_1 = require("../auth/branch-scope");
const trips_service_1 = require("./trips.service");
const outbox_service_1 = require("../common/services/outbox.service");
const settings_service_1 = require("../settings/settings.service");
const settings_types_1 = require("../settings/settings.types");
const events_gateway_1 = require("../events/events.gateway");
const optimization_job_control_service_1 = require("./optimization-job-control.service");
const ExcelJS = require("exceljs");
const optimization_progress_1 = require("./optimization-progress");
const optimizer_contract_1 = require("./optimizer-contract");
const optimization_result_store_1 = require("./optimization-result-store");
exports.OPTIMIZATION_QUEUE = 'optimization';
exports.OPTIMIZATION_JOB_NAME = 'run-automatic-optimization';
function isCompleteStoredResult(result) {
    if (!result || typeof result !== 'object')
        return false;
    const plan = result;
    return plan.status === 'SUCCESS' && Array.isArray(plan.unassigned_orders) && plan.unassigned_orders.length === 0;
}
let OptimizationJobsService = class OptimizationJobsService {
    constructor(prisma, queue, tripsService, outbox, settingsService, jobControl, events) {
        this.prisma = prisma;
        this.queue = queue;
        this.tripsService = tripsService;
        this.outbox = outbox;
        this.settingsService = settingsService;
        this.jobControl = jobControl;
        this.events = events;
    }
    async create(user, dto) {
        const companyWide = dto.companyWide === true;
        if (companyWide) {
            (0, access_1.assertCompanyPermission)(user, 'trips.plan');
            if (dto.branchId) {
                throw new common_1.BadRequestException('Lượt tối ưu toàn công ty cần phạm vi riêng');
            }
        }
        const anchor = companyWide
            ? await this.prisma.branch.findFirst({ where: { active: true }, orderBy: { id: 'asc' }, select: { id: true } })
            : null;
        if (companyWide && !anchor)
            throw new common_1.NotFoundException('Không có chi nhánh đang hoạt động');
        const branchId = anchor?.id ?? (0, branch_scope_1.resolveBranchScope)(user, dto.branchId);
        const effectiveSettings = this.settingsService
            ? await this.settingsService.resolveEffectiveSettings(companyWide ? null : branchId)
            : null;
        const effectiveSearchBudget = dto.searchBudgetSeconds ??
            (effectiveSettings
                ? (0, settings_types_1.deriveSearchBudgetSeconds)(effectiveSettings.optimization.maxTimeSeconds)
                : null);
        const request = {
            ...(dto.rollingDispatch ? { rollingDispatch: true } : {}),
            ...(dto.reoptimizeRemaining ? { reoptimizeRemaining: true } : {}),
            ...(companyWide ? { companyWide: true } : {}),
            branchId,
            scheduleMode: dto.scheduleMode ?? null,
            customStartTime: dto.customStartTime ?? null,
            searchBudgetSeconds: dto.searchBudgetSeconds ?? null,
        };
        const requestHash = (0, crypto_1.createHash)('sha256')
            .update(JSON.stringify(companyWide ? { ...request, branchId: null } : request))
            .digest('hex');
        const existing = await this.prisma.optimizationJob.findUnique({
            where: {
                createdById_idempotencyKey: {
                    createdById: user.id,
                    idempotencyKey: dto.idempotencyKey,
                },
            },
        });
        if (existing) {
            if (existing.requestHash !== requestHash) {
                throw new common_1.ConflictException('Cùng idempotency key nhưng nội dung yêu cầu tối ưu khác lần gửi trước');
            }
            return existing.status === 'SUCCEEDED' ? this.get(user, existing.id) : this.toPublicJob(existing);
        }
        let job;
        let supersededQueuedIds = [];
        let supersededRunningIds = [];
        try {
            job = await this.prisma.$transaction(async (tx) => {
                const staleCandidates = typeof tx.optimizationJob.findMany === 'function'
                    ? ((await tx.optimizationJob.findMany({
                        where: {
                            ...(companyWide ? { parameters: { path: ['companyWide'], equals: true } } : { branchId }),
                            status: { in: ['PENDING', 'RETRYING', 'RUNNING', 'CANCEL_REQUESTED'] },
                        },
                        select: { id: true, status: true, parameters: true },
                    })) ?? [])
                    : [];
                const branchWideStale = staleCandidates.filter((row) => {
                    const params = row.parameters && typeof row.parameters === 'object' && !Array.isArray(row.parameters)
                        ? row.parameters
                        : {};
                    return (params.companyWide === true) === companyWide;
                });
                supersededQueuedIds = branchWideStale
                    .filter((row) => row.status === 'PENDING' || row.status === 'RETRYING')
                    .map((row) => row.id);
                supersededRunningIds = branchWideStale
                    .filter((row) => row.status === 'RUNNING' || row.status === 'CANCEL_REQUESTED')
                    .map((row) => row.id);
                const cancelledAt = new Date();
                if (supersededQueuedIds.length > 0 && typeof tx.optimizationJob.updateMany === 'function') {
                    await tx.optimizationJob.updateMany({
                        where: {
                            id: { in: supersededQueuedIds },
                            status: { in: ['PENDING', 'RETRYING'] },
                        },
                        data: {
                            status: 'CANCELLED',
                            cancelledAt,
                            completedAt: cancelledAt,
                            leaseUntil: null,
                            leaseOwner: null,
                        },
                    });
                }
                const activeToRequestCancel = branchWideStale
                    .filter((row) => row.status === 'RUNNING')
                    .map((row) => row.id);
                if (activeToRequestCancel.length > 0 && typeof tx.optimizationJob.updateMany === 'function') {
                    await tx.optimizationJob.updateMany({
                        where: {
                            id: { in: activeToRequestCancel },
                            status: 'RUNNING',
                        },
                        data: {
                            status: 'CANCEL_REQUESTED',
                            cancelledAt,
                        },
                    });
                }
                const created = await tx.optimizationJob.create({
                    data: {
                        status: 'PENDING',
                        branchId,
                        createdById: user.id,
                        idempotencyKey: dto.idempotencyKey,
                        requestHash,
                        requestSnapshot: { ...request, searchBudgetSeconds: effectiveSearchBudget },
                        schemaVersion: '2',
                        policyVersion: effectiveSettings?.policyVersion ?? null,
                        parameters: {
                            ...request,
                            searchBudgetSeconds: effectiveSearchBudget,
                            policyVersion: effectiveSettings?.policyVersion ?? null,
                            progress: {
                                stage: 'QUEUED',
                                details: {},
                                updatedAt: new Date().toISOString(),
                            },
                        },
                    },
                });
                await this.outbox.enqueue({
                    aggregateType: 'OptimizationJob',
                    aggregateId: created.id,
                    eventType: 'OPTIMIZATION_JOB_CREATED',
                    payload: { jobId: created.id, branchId },
                }, tx);
                return created;
            });
        }
        catch (error) {
            if (error instanceof client_1.Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
                const concurrent = await this.prisma.optimizationJob.findUnique({
                    where: {
                        createdById_idempotencyKey: {
                            createdById: user.id,
                            idempotencyKey: dto.idempotencyKey,
                        },
                    },
                });
                if (concurrent?.requestHash === requestHash) {
                    return concurrent.status === 'SUCCEEDED' ? this.get(user, concurrent.id) : this.toPublicJob(concurrent);
                }
                throw new common_1.ConflictException('Cùng idempotency key nhưng nội dung yêu cầu tối ưu khác lần gửi trước');
            }
            throw error;
        }
        for (const oldId of supersededQueuedIds) {
            if (typeof this.queue?.getJob === 'function') {
                const queuedJob = await this.queue.getJob(oldId).catch(() => undefined);
                if (queuedJob) {
                    await queuedJob.remove().catch(() => undefined);
                }
            }
            this.events?.emitOptimizationJobUpdate(companyWide ? 'ALL' : branchId, {
                jobId: oldId,
                status: 'CANCELLED',
            });
        }
        for (const runningId of supersededRunningIds) {
            this.jobControl?.abort(runningId);
            void this.jobControl?.notifyPythonCancel(runningId);
            this.events?.emitOptimizationJobUpdate(companyWide ? 'ALL' : branchId, {
                jobId: runningId,
                status: 'CANCEL_REQUESTED',
            });
        }
        return this.toPublicJob(job);
    }
    async list(user, branchId) {
        const companyWide = branchId === 'ALL';
        if (companyWide)
            (0, access_1.assertCompanyPermission)(user, 'trips.plan');
        const scope = companyWide
            ? { parameters: { path: ['companyWide'], equals: true } }
            : { branchId: (0, branch_scope_1.resolveBranchScope)(user, branchId),
                OR: [
                    { parameters: { path: ['companyWide'], equals: client_1.Prisma.AnyNull } },
                    { parameters: { path: ['companyWide'], equals: false } },
                ] };
        const jobs = await this.prisma.optimizationJob.findMany({
            where: scope,
            orderBy: { createdAt: 'desc' },
            take: 50,
        });
        return jobs.map((job) => this.toPublicJob(job));
    }
    async get(user, id) {
        const job = await this.readPublicJob(user, client_1.Prisma.sql `WHERE j.id = ${id}`);
        if (!job)
            throw new common_1.NotFoundException(`Không tìm thấy optimization job ${id}`);
        return job;
    }
    async getLatestRestorable(user, branchId) {
        const companyWide = branchId === 'ALL';
        if (companyWide)
            (0, access_1.assertCompanyPermission)(user, 'trips.plan');
        const scope = companyWide
            ? client_1.Prisma.sql `j.parameters->'companyWide' = 'true'::jsonb`
            : client_1.Prisma.sql `j."branchId" = ${(0, branch_scope_1.resolveBranchScope)(user, branchId)} AND j.parameters->'companyWide' IS DISTINCT FROM 'true'::jsonb`;
        return this.readPublicJob(user, client_1.Prisma.sql `
      WHERE ${scope}
        AND j.status IN ('PENDING','RUNNING','RETRYING','CANCEL_REQUESTED','SUCCEEDED','APPLIED')
      ORDER BY j."createdAt" DESC, j.id DESC LIMIT 1
    `);
    }
    async readPublicJob(user, filter) {
        const [job] = await this.prisma.$queryRaw `
      SELECT j.id, j."branchId", j.status, j."schemaVersion", j.parameters, j.result,
        j."errorCode", j."errorMessage", j."attemptCount", j."startedAt", j."completedAt",
        j."createdAt", j."updatedAt",
        jsonb_build_object(
          'planningEpochIso', j."requestSnapshot"->'planningEpochIso',
          'earliestDepartureAt', j."requestSnapshot"->'earliestDepartureAt',
          'scheduleMode', j."requestSnapshot"->'scheduleMode',
          'searchBudgetSeconds', j."requestSnapshot"->'searchBudgetSeconds'
        ) AS "requestSnapshot",
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'candidateNumber', r."candidateNumber", 'feasibilityStatus', r."feasibilityStatus",
          'objectiveBreakdown', r."objectiveBreakdown",
          'costBreakdown', jsonb_build_object(
            'fuelCostVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'fuel_cost_vnd',
            'vehicleFixedCostVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'vehicle_fixed_cost_vnd',
            'driverCostVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'driver_cost_vnd',
            'cargoHoldingCostVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'cargo_holding_cost_vnd',
            'lateDeliveryPenaltyVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'late_delivery_penalty_vnd',
            'tollCostVnd', CASE
              WHEN jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array' THEN (
                SELECT COALESCE(SUM(COALESCE((rt->'cost'->>'toll_cost_vnd')::bigint, 0)), 0)
                FROM jsonb_array_elements(r."resultSnapshot"->'proposal'->'result'->'routes') rt
              )
              ELSE NULL
            END,
            'overnightAllowanceVnd', CASE
              WHEN jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array' THEN (
                SELECT COALESCE(SUM(COALESCE((rt->'cost'->>'overnight_allowance_vnd')::bigint, 0)), 0)
                FROM jsonb_array_elements(r."resultSnapshot"->'proposal'->'result'->'routes') rt
              )
              ELSE NULL
            END,
            'weightBalancePenaltyVnd', CASE
              WHEN jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array' THEN (
                SELECT COALESCE(SUM(COALESCE((rt->'cost'->>'weight_balance_penalty_vnd')::bigint, 0)), 0)
                FROM jsonb_array_elements(r."resultSnapshot"->'proposal'->'result'->'routes') rt
              )
              ELSE NULL
            END,
            'transferFeeVnd', CASE
              WHEN jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array' THEN (
                SELECT COALESCE(SUM(COALESCE((rt->'cost'->>'transfer_fee_vnd')::bigint, 0)), 0)
                FROM jsonb_array_elements(r."resultSnapshot"->'proposal'->'result'->'routes') rt
              )
              ELSE NULL
            END
          )) ORDER BY r."candidateNumber")
          FROM optimization_results r WHERE r."optimizationJobId" = j.id), '[]'::jsonb) AS summaries
      FROM optimization_jobs j ${filter}`;
        if (!job)
            return null;
        if (this.isCompanyJob(job.parameters))
            (0, access_1.assertCompanyPermission)(user, 'trips.plan');
        if (!(0, access_1.hasPermission)(user, 'trips.plan', job.branchId))
            throw new common_1.ForbiddenException('Không có quyền truy cập job ngoài chi nhánh');
        job.result = await (0, optimization_result_store_1.readCandidateSnapshot)(this.queue, job.result);
        const snapshot = this.toPublicJob(job, job.summaries.map(result => this.toCandidateSummary(result)));
        if (snapshot.status === 'SUCCEEDED' && !snapshot.result) {
            return {
                ...snapshot,
                error: {
                    code: 'OPTIMIZATION_RESULT_UNAVAILABLE',
                    message: 'Không đọc được chi tiết phương án đã lưu của lượt này. Hãy tải lại trang hoặc chạy tối ưu mới.',
                },
            };
        }
        return snapshot;
    }
    async getCandidate(user, id, candidateNumber) {
        if (!Number.isInteger(candidateNumber) || candidateNumber < 1 || candidateNumber > 10) {
            throw new common_1.NotFoundException(`Số thứ tự phương án ${candidateNumber} không hợp lệ`);
        }
        await this.getAuthorizedJob(user, id);
        const candidate = await this.prisma.optimizationResult.findUnique({
            where: {
                optimizationJobId_candidateNumber: {
                    optimizationJobId: id,
                    candidateNumber,
                },
            },
        });
        if (!candidate || candidate.feasibilityStatus !== 'FEASIBLE') {
            throw new common_1.NotFoundException(`Không tìm thấy phương án ${candidateNumber} của optimization job ${id}`);
        }
        const stored = await (0, optimization_result_store_1.readCandidateSnapshot)(this.queue, candidate.resultSnapshot);
        const proposal = stored?.proposal;
        if (!proposal || !isCompleteStoredResult(proposal.result)) {
            throw new common_1.ConflictException(`Phương án ${candidateNumber} có dữ liệu không hợp lệ`);
        }
        return {
            candidateNumber,
            result: proposal.result,
            summary: this.toCandidateSummary({
                ...candidate,
                costBreakdown: (0, optimizer_contract_1.extractCandidateCostBreakdown)(proposal.result),
            }),
        };
    }
    async cancel(user, id) {
        for (let attempt = 0; attempt < 3; attempt++) {
            const job = await this.getAuthorizedJob(user, id);
            if (job.status === 'CANCELLED')
                return this.toPublicJob(job);
            if (job.status === 'CANCEL_REQUESTED') {
                this.jobControl?.abort(id);
                void this.jobControl?.notifyPythonCancel(id);
                return this.toPublicJob(job);
            }
            if (!['RUNNING', 'PENDING', 'RETRYING'].includes(job.status)) {
                throw new common_1.ConflictException(`Không thể hủy job ở trạng thái ${job.status}`);
            }
            const now = new Date();
            const nextStatus = job.status === 'RUNNING' ? 'CANCEL_REQUESTED' : 'CANCELLED';
            const changed = await this.prisma.optimizationJob.updateMany({
                where: { id, status: job.status },
                data: {
                    status: nextStatus,
                    cancelledAt: now,
                    ...(nextStatus === 'CANCELLED' ? { completedAt: now, leaseUntil: null, leaseOwner: null } : {}),
                },
            });
            if (changed.count !== 1)
                continue;
            if (nextStatus === 'CANCELLED') {
                const queuedJob = await this.queue.getJob(id).catch(() => undefined);
                if (queuedJob)
                    await queuedJob.remove().catch(() => undefined);
            }
            else {
                this.jobControl?.abort(id);
                void this.jobControl?.notifyPythonCancel(id);
            }
            const updated = await this.getAuthorizedJob(user, id);
            this.events?.emitOptimizationJobUpdate(this.isCompanyJob(job.parameters) ? 'ALL' : job.branchId, { jobId: id, status: updated.status });
            return this.toPublicJob(updated);
        }
        throw new common_1.ConflictException('Trạng thái job vừa thay đổi. Vui lòng thử hủy lại.');
    }
    async apply(user, id, candidateNumber = 1) {
        const job = await this.getAuthorizedJob(user, id);
        if (job.status !== 'SUCCEEDED') {
            throw new common_1.ConflictException(`Job ${id} chưa sẵn sàng để áp dụng`);
        }
        const selected = await this.prisma.optimizationResult.findUnique({
            where: {
                optimizationJobId_candidateNumber: {
                    optimizationJobId: id,
                    candidateNumber,
                },
            },
            select: { resultSnapshot: true },
        });
        if (!selected && candidateNumber !== 1) {
            throw new common_1.NotFoundException(`Không tìm thấy phương án ${candidateNumber} của job ${id}`);
        }
        const stored = await (0, optimization_result_store_1.readCandidateSnapshot)(this.queue, selected?.resultSnapshot ?? job.result);
        if (!stored?.proposal || !stored.signature) {
            throw new common_1.ConflictException(`Job ${id} thiếu kết quả đã lưu`);
        }
        const applied = await this.tripsService.applyAutomaticOptimization({
            proposal: stored.proposal,
            signature: stored.signature,
        }, { ...user, branchId: user.branchId ?? undefined }, id, candidateNumber);
        return { jobId: id, status: 'APPLIED', ...applied };
    }
    async exportCandidates(user, id) {
        const job = await this.getAuthorizedJob(user, id);
        const candidates = await this.prisma.optimizationResult.findMany({
            where: { optimizationJobId: id, feasibilityStatus: 'FEASIBLE' },
            orderBy: { candidateNumber: 'asc' },
        });
        if (candidates.length === 0) {
            throw new common_1.ConflictException(`Job ${id} chưa có phương án để xuất`);
        }
        const hydratedByCandidate = new Map();
        await Promise.all(candidates.map(async (row) => {
            const stored = await (0, optimization_result_store_1.readCandidateSnapshot)(this.queue, row.resultSnapshot);
            hydratedByCandidate.set(row.candidateNumber, stored);
        }));
        if (candidates.some(row => {
            const stored = hydratedByCandidate.get(row.candidateNumber);
            return !isCompleteStoredResult(stored?.proposal?.result);
        }))
            throw new common_1.ConflictException('Không thể xuất phương án chưa giao đủ.');
        const workbook = new ExcelJS.Workbook();
        workbook.creator = 'TMS Logistics';
        workbook.created = new Date();
        const comparison = workbook.addWorksheet('Chuỗi nghiệm cải thiện', {
            views: [{ state: 'frozen', ySplit: 1 }],
        });
        comparison.columns = [
            { header: 'Hạng', key: 'rank', width: 10 },
            { header: 'Chiến lược tìm kiếm', key: 'searchStrategy', width: 32 },
            { header: 'Objective solver', key: 'solverObjective', width: 22 },
            { header: 'Tổng chi phí (VND)', key: 'cost', width: 22 },
            { header: 'Chênh lệch với hạng 1 (VND)', key: 'gap', width: 30 },
            { header: 'Quãng đường (km)', key: 'distance', width: 20 },
            { header: 'Thời gian (phút)', key: 'duration', width: 20 },
            { header: 'Số lượt chuyến', key: 'routes', width: 18 },
            { header: 'Đơn chưa xếp', key: 'unassigned', width: 18 },
            { header: 'Trạng thái', key: 'status', width: 18 },
        ];
        const summaries = candidates.map((candidate) => this.toCandidateSummary(candidate));
        const bestCost = summaries[0].totalCostVnd;
        for (const summary of summaries) {
            comparison.addRow({
                rank: summary.candidateNumber,
                searchStrategy: summary.searchStrategy ?? 'Khởi tạo',
                solverObjective: summary.solverObjective,
                cost: summary.totalCostVnd,
                gap: summary.totalCostVnd - bestCost,
                distance: summary.totalDistanceKm,
                duration: summary.totalDurationMinutes,
                routes: summary.routeCount,
                unassigned: summary.unassignedOrderCount,
                status: summary.feasibilityStatus,
            });
        }
        comparison.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        comparison.getRow(1).fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FF155E75' },
        };
        comparison.getColumn('cost').numFmt = '#,##0';
        comparison.getColumn('gap').numFmt = '#,##0';
        comparison.getColumn('distance').numFmt = '#,##0.00';
        comparison.getColumn('duration').numFmt = '#,##0.0';
        comparison.autoFilter = 'A1:J1';
        const details = workbook.addWorksheet('Chi tiết tuyến', {
            views: [{ state: 'frozen', ySplit: 1 }],
        });
        details.columns = [
            { header: 'Hạng nghiệm', key: 'rank', width: 18 },
            { header: 'Tuyến', key: 'route', width: 10 },
            { header: 'Ngày phục vụ', key: 'day', width: 16 },
            { header: 'Biển số xe', key: 'plate', width: 18 },
            { header: 'Tài xế', key: 'driver', width: 24 },
            { header: 'Chi phí tuyến (VND)', key: 'cost', width: 24 },
            { header: 'Quãng đường (km)', key: 'distance', width: 20 },
            { header: 'Thời gian (phút)', key: 'duration', width: 20 },
            { header: 'Thứ tự điểm dừng', key: 'stops', width: 60 },
            { header: 'Điểm kết thúc', key: 'end', width: 28 },
            { header: 'Tỉnh đi qua', key: 'provinces', width: 30 },
            { header: 'Phí đường (VND)', key: 'toll', width: 20 },
            { header: 'Phụ cấp qua đêm (VND)', key: 'overnight', width: 24 },
            { header: 'Phạt lệch tải (VND)', key: 'balance', width: 22 },
            { header: 'Giờ nghỉ bắt buộc', key: 'rest', width: 54 },
        ];
        for (const candidate of candidates) {
            const stored = hydratedByCandidate.get(candidate.candidateNumber);
            const result = stored.proposal
                ?.result;
            const epoch = typeof stored.proposal?.planningEpochIso === 'string'
                ? Date.parse(stored.proposal.planningEpochIso)
                : Number.NaN;
            const clock = new Intl.DateTimeFormat('vi-VN', {
                timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short',
            });
            const formatRestTime = (seconds) => Number.isFinite(epoch)
                ? clock.format(new Date(epoch + seconds * 1000))
                : `+${seconds}s`;
            for (const [routeIndex, route] of (result?.routes ?? []).entries()) {
                const stops = Array.isArray(route.stops) ? route.stops : [];
                details.addRow({
                    rank: candidate.candidateNumber,
                    route: routeIndex + 1,
                    day: Number(route.service_day_index ?? 0) + 1,
                    plate: String(route.plate_number ?? ''),
                    driver: String(route.driver_name ?? ''),
                    cost: Number(route.cost?.total_cost_vnd ?? 0),
                    distance: Number(route.total_distance_km ?? 0),
                    duration: Number(route.total_duration_minutes ?? 0),
                    end: route.end_location?.name,
                    provinces: route.province_hops?.join(' → '),
                    toll: route.cost?.toll_cost_vnd,
                    overnight: route.cost?.overnight_allowance_vnd,
                    balance: route.cost?.weight_balance_penalty_vnd,
                    rest: route.rest_breaks?.map(breakEntry => `${formatRestTime(breakEntry.start_time_sec)}–${formatRestTime(breakEntry.end_time_sec)}`).join('\n'),
                    stops: stops
                        .map((stop) => {
                        const isHub = typeof stop.hub_location_id === 'string' && stop.hub_location_id.length > 0;
                        const verb = stop.stop_type === 'PICKUP'
                            ? isHub
                                ? 'Nhận Hub'
                                : 'Lấy'
                            : isHub
                                ? 'Giao Hub'
                                : 'Giao';
                        return `${verb} ${String(stop.order_id ?? '')}`;
                    })
                        .join(' → '),
                });
            }
        }
        details.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        details.getRow(1).fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FF155E75' },
        };
        details.getColumn('cost').numFmt = '#,##0';
        details.getColumn('distance').numFmt = '#,##0.00';
        details.getColumn('duration').numFmt = '#,##0.0';
        for (const column of ['toll', 'overnight', 'balance'])
            details.getColumn(column).numFmt = '#,##0';
        details.getColumn('rest').alignment = { wrapText: true, vertical: 'top' };
        details.autoFilter = 'A1:O1';
        const note = comparison.addRow([]);
        note.getCell(1).value =
            'Các phương án được trích xuất từ các lượt chạy Hybrid ALNS độc lập song song. Hạng 1 là phương án tối ưu chi phí nhất giao đủ 100% đơn.';
        comparison.mergeCells(note.number, 1, note.number, 10);
        note.getCell(1).font = { italic: true, color: { argb: 'FF475569' } };
        return {
            buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
            filename: `chuoi-nghiem-toi-uu-${job.branchId}-${id}.xlsx`,
        };
    }
    isCompanyJob(parameters) {
        return !!parameters && typeof parameters === 'object' && !Array.isArray(parameters)
            && parameters.companyWide === true;
    }
    async getAuthorizedJob(user, id) {
        const job = await this.prisma.optimizationJob.findUnique({ where: { id } });
        if (!job)
            throw new common_1.NotFoundException(`Không tìm thấy optimization job ${id}`);
        if (this.isCompanyJob(job.parameters))
            (0, access_1.assertCompanyPermission)(user, 'trips.plan');
        if (!(0, access_1.hasPermission)(user, 'trips.plan', job.branchId)) {
            throw new common_1.ForbiddenException('Không có quyền truy cập job ngoài chi nhánh');
        }
        return job;
    }
    toPublicJob(job, candidates = []) {
        const stored = job.result;
        const proposal = stored?.proposal;
        const snapshot = job.requestSnapshot;
        const parameters = job.parameters &&
            typeof job.parameters === 'object' &&
            !Array.isArray(job.parameters)
            ? job.parameters
            : {};
        const storedProgress = parameters.progress &&
            typeof parameters.progress === 'object' &&
            !Array.isArray(parameters.progress)
            ? parameters.progress
            : {};
        const progressDetails = storedProgress.details &&
            typeof storedProgress.details === 'object' &&
            !Array.isArray(storedProgress.details)
            ? storedProgress.details
            : {};
        const progressStage = optimization_progress_1.OPTIMIZATION_PROGRESS_STAGES.includes(storedProgress.stage)
            ? storedProgress.stage
            : 'QUEUED';
        return {
            id: job.id,
            branchId: this.isCompanyJob(job.parameters) ? 'ALL' : job.branchId,
            status: job.status,
            schemaVersion: job.schemaVersion,
            planningEpochIso: typeof snapshot.planningEpochIso === 'string'
                ? snapshot.planningEpochIso
                : null,
            earliestDepartureAt: typeof snapshot.earliestDepartureAt === 'string'
                ? snapshot.earliestDepartureAt
                : null,
            scheduleMode: typeof snapshot.scheduleMode === 'string' ? snapshot.scheduleMode : null,
            searchBudgetSeconds: typeof snapshot.searchBudgetSeconds === 'number'
                ? snapshot.searchBudgetSeconds
                : null,
            progress: {
                stage: progressStage,
                details: progressDetails,
                updatedAt: typeof storedProgress.updatedAt === 'string'
                    ? storedProgress.updatedAt
                    : null,
            },
            result: isCompleteStoredResult(proposal?.result) ? proposal?.result : null,
            candidates: candidates.filter(candidate => candidate.feasibilityStatus === 'FEASIBLE' && !candidate.unassignedOrderCount),
            error: job.errorCode
                ? { code: job.errorCode, message: job.errorMessage }
                : null,
            attemptCount: job.attemptCount,
            startedAt: job.startedAt,
            completedAt: job.completedAt,
            createdAt: job.createdAt,
            updatedAt: job.updatedAt,
        };
    }
    toCandidateSummary(result) {
        const objective = result.objectiveBreakdown &&
            typeof result.objectiveBreakdown === 'object' &&
            !Array.isArray(result.objectiveBreakdown)
            ? result.objectiveBreakdown
            : {};
        const costBreakdown = (0, optimizer_contract_1.parseCandidateCostBreakdown)(objective) ??
            (0, optimizer_contract_1.parseCandidateCostBreakdown)(result.costBreakdown);
        return {
            candidateNumber: result.candidateNumber,
            rank: Number(objective.rank ?? result.candidateNumber),
            searchStrategy: typeof objective.searchStrategy === 'string' ? objective.searchStrategy : 'Nghiệm trung gian (cũ)',
            improvementSequence: Number(objective.improvementSequence ?? result.candidateNumber),
            solverObjective: Number(objective.solverObjective ?? 0),
            planningSpanDays: Number(objective.planningSpanDays ?? 0),
            driverCalendarSalaryVnd: Number(objective.driverCalendarSalaryVnd ?? 0),
            driverIdleSalaryAllocationVnd: Number(objective.driverIdleSalaryAllocationVnd ?? 0),
            operationalLatePenaltyVnd: Number(objective.operationalLatePenaltyVnd ?? 0),
            isBestFound: objective.isBestFound === true,
            feasibilityStatus: result.feasibilityStatus,
            totalCostVnd: Number(objective.totalCostVnd ?? 0),
            totalDistanceKm: Number(objective.totalDistanceKm ?? 0),
            totalDurationMinutes: Number(objective.totalDurationMinutes ?? 0),
            routeCount: Number(objective.routeCount ?? 0),
            unassignedOrderCount: Number(objective.unassignedOrderCount ?? 0),
            ...(typeof objective.deferredOrderCount === 'number'
                ? { deferredOrderCount: objective.deferredOrderCount }
                : {}),
            extraOrderTrips: Number(objective.extraOrderTrips ?? 0),
            splitOrderCount: Number(objective.splitOrderCount ?? 0),
            maxTripsPerOrder: Number(objective.maxTripsPerOrder ?? 0),
            extraRequestTrips: Number(objective.extraRequestTrips ?? 0),
            activeRouteCount: Number(objective.activeRouteCount ?? objective.routeCount ?? 0),
            physicalVehicleCount: Number(objective.physicalVehicleCount ?? objective.routeCount ?? 0),
            deliveryVisitCount: Number(objective.deliveryVisitCount ?? 0),
            ...(costBreakdown ? { costBreakdown } : {}),
        };
    }
};
exports.OptimizationJobsService = OptimizationJobsService;
exports.OptimizationJobsService = OptimizationJobsService = __decorate([
    (0, common_1.Injectable)(),
    __param(1, (0, bullmq_1.InjectQueue)(exports.OPTIMIZATION_QUEUE)),
    __param(4, (0, common_1.Optional)()),
    __param(5, (0, common_1.Optional)()),
    __param(6, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        bullmq_2.Queue,
        trips_service_1.TripsService,
        outbox_service_1.OutboxService,
        settings_service_1.SettingsService,
        optimization_job_control_service_1.OptimizationJobControlService,
        events_gateway_1.EventsGateway])
], OptimizationJobsService);
//# sourceMappingURL=optimization-jobs.service.js.map