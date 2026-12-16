import { Principal } from '../auth/access';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { RunAutomaticOptimizationDto } from './dto/run-automatic-optimization.dto';
import { TripsService } from './trips.service';
import { OutboxService } from '../common/services/outbox.service';
import { SettingsService } from '../settings/settings.service';
import { EventsGateway } from '../events/events.gateway';
import { OptimizationJobControlService } from './optimization-job-control.service';
import * as ExcelJS from 'exceljs';
import { CandidateCostBreakdown } from './optimizer-contract';
export declare const OPTIMIZATION_QUEUE = "optimization";
export declare const OPTIMIZATION_JOB_NAME = "run-automatic-optimization";
type JobUser = Principal;
type CandidateSummary = {
    candidateNumber: number;
    rank?: number;
    searchStrategy?: string;
    improvementSequence: number;
    solverObjective: number;
    planningSpanDays: number;
    driverCalendarSalaryVnd: number;
    driverIdleSalaryAllocationVnd: number;
    operationalLatePenaltyVnd: number;
    isBestFound: boolean;
    feasibilityStatus: string;
    totalCostVnd: number;
    totalDistanceKm: number;
    totalDurationMinutes: number;
    routeCount: number;
    unassignedOrderCount: number;
    deferredOrderCount?: number;
    extraOrderTrips: number;
    splitOrderCount: number;
    maxTripsPerOrder: number;
    extraRequestTrips: number;
    activeRouteCount: number;
    physicalVehicleCount: number;
    deliveryVisitCount: number;
    costBreakdown?: CandidateCostBreakdown;
};
export declare class OptimizationJobsService {
    private readonly prisma;
    private readonly queue;
    private readonly tripsService;
    private readonly outbox;
    private readonly settingsService?;
    private readonly jobControl?;
    private readonly events?;
    constructor(prisma: PrismaService, queue: Queue, tripsService: TripsService, outbox: OutboxService, settingsService?: SettingsService | undefined, jobControl?: OptimizationJobControlService | undefined, events?: EventsGateway | undefined);
    create(user: JobUser, dto: RunAutomaticOptimizationDto): Promise<{
        id: string;
        branchId: string;
        status: string;
        schemaVersion: string;
        planningEpochIso: string | null;
        earliestDepartureAt: string | null;
        scheduleMode: string | null;
        searchBudgetSeconds: number | null;
        progress: {
            stage: unknown;
            details: object;
            updatedAt: string | null;
        };
        result: unknown;
        candidates: CandidateSummary[];
        error: {
            code: string;
            message: string | null;
        } | null;
        attemptCount: number;
        startedAt: Date | null;
        completedAt: Date | null;
        createdAt: Date;
        updatedAt: Date;
    }>;
    list(user: JobUser, branchId?: string): Promise<{
        id: string;
        branchId: string;
        status: string;
        schemaVersion: string;
        planningEpochIso: string | null;
        earliestDepartureAt: string | null;
        scheduleMode: string | null;
        searchBudgetSeconds: number | null;
        progress: {
            stage: unknown;
            details: object;
            updatedAt: string | null;
        };
        result: unknown;
        candidates: CandidateSummary[];
        error: {
            code: string;
            message: string | null;
        } | null;
        attemptCount: number;
        startedAt: Date | null;
        completedAt: Date | null;
        createdAt: Date;
        updatedAt: Date;
    }[]>;
    get(user: JobUser, id: string): Promise<{
        id: string;
        branchId: string;
        status: string;
        schemaVersion: string;
        planningEpochIso: string | null;
        earliestDepartureAt: string | null;
        scheduleMode: string | null;
        searchBudgetSeconds: number | null;
        progress: {
            stage: unknown;
            details: object;
            updatedAt: string | null;
        };
        result: unknown;
        candidates: CandidateSummary[];
        error: {
            code: string;
            message: string | null;
        } | null;
        attemptCount: number;
        startedAt: Date | null;
        completedAt: Date | null;
        createdAt: Date;
        updatedAt: Date;
    }>;
    getLatestRestorable(user: JobUser, branchId?: string): Promise<{
        id: string;
        branchId: string;
        status: string;
        schemaVersion: string;
        planningEpochIso: string | null;
        earliestDepartureAt: string | null;
        scheduleMode: string | null;
        searchBudgetSeconds: number | null;
        progress: {
            stage: unknown;
            details: object;
            updatedAt: string | null;
        };
        result: unknown;
        candidates: CandidateSummary[];
        error: {
            code: string;
            message: string | null;
        } | null;
        attemptCount: number;
        startedAt: Date | null;
        completedAt: Date | null;
        createdAt: Date;
        updatedAt: Date;
    } | null>;
    private readPublicJob;
    getCandidate(user: JobUser, id: string, candidateNumber: number): Promise<{
        candidateNumber: number;
        result: unknown;
        summary: CandidateSummary;
    }>;
    cancel(user: JobUser, id: string): Promise<{
        id: string;
        branchId: string;
        status: string;
        schemaVersion: string;
        planningEpochIso: string | null;
        earliestDepartureAt: string | null;
        scheduleMode: string | null;
        searchBudgetSeconds: number | null;
        progress: {
            stage: unknown;
            details: object;
            updatedAt: string | null;
        };
        result: unknown;
        candidates: CandidateSummary[];
        error: {
            code: string;
            message: string | null;
        } | null;
        attemptCount: number;
        startedAt: Date | null;
        completedAt: Date | null;
        createdAt: Date;
        updatedAt: Date;
    }>;
    apply(user: JobUser, id: string, candidateNumber?: number): Promise<{
        skippedActiveTripCount?: number | undefined;
        pendingActiveTripCount?: number | undefined;
        appliedAt: string;
        trips: {
            id: string;
            tripNumber: string;
            vehicleId: string;
            driverId: string;
            orderIds: string[];
            plannedStartTime: Date;
            plannedEndTime: Date;
        }[];
        jobId: string;
        status: string;
    }>;
    exportCandidates(user: JobUser, id: string): Promise<{
        buffer: Buffer<ExcelJS.Buffer>;
        filename: string;
    }>;
    private isCompanyJob;
    private getAuthorizedJob;
    private toPublicJob;
    private toCandidateSummary;
}
export {};
