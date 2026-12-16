import { Prisma } from '@prisma/client';
import { AuthRequest } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { TollCorridorInputDto, WorkPolicyInputDto } from './dto/transport-settings.dto';
export declare class TransportSettingsController {
    private readonly prisma;
    constructor(prisma: PrismaService);
    listWorkPolicies(req: AuthRequest): Prisma.PrismaPromise<{
        id: string;
        createdAt: Date;
        code: string;
        limits: Prisma.JsonValue;
        revision: number;
        effectiveFrom: Date;
        effectiveTo: Date | null;
        approvalReference: string | null;
        jurisdiction: string;
    }[]>;
    createWorkPolicy(req: AuthRequest, dto: WorkPolicyInputDto): Promise<{
        id: string;
        createdAt: Date;
        code: string;
        limits: Prisma.JsonValue;
        revision: number;
        effectiveFrom: Date;
        effectiveTo: Date | null;
        approvalReference: string | null;
        jurisdiction: string;
    }>;
    updateWorkPolicy(req: AuthRequest, id: string, dto: WorkPolicyInputDto): Promise<{
        id: string;
        createdAt: Date;
        code: string;
        limits: Prisma.JsonValue;
        revision: number;
        effectiveFrom: Date;
        effectiveTo: Date | null;
        approvalReference: string | null;
        jurisdiction: string;
    }>;
    deleteWorkPolicy(req: AuthRequest, id: string): Promise<{
        id: string;
        createdAt: Date;
        code: string;
        limits: Prisma.JsonValue;
        revision: number;
        effectiveFrom: Date;
        effectiveTo: Date | null;
        approvalReference: string | null;
        jurisdiction: string;
    }>;
    listTollCorridors(req: AuthRequest): Prisma.PrismaPromise<{
        id: string;
        createdAt: Date;
        updatedAt: Date;
        active: boolean;
        fromProvinceCode: string;
        toProvinceCode: string;
        highwayName: string | null;
        baseTollVnd: number;
        distanceHintKm: number | null;
    }[]>;
    createTollCorridor(req: AuthRequest, dto: TollCorridorInputDto): Promise<{
        id: string;
        createdAt: Date;
        updatedAt: Date;
        active: boolean;
        fromProvinceCode: string;
        toProvinceCode: string;
        highwayName: string | null;
        baseTollVnd: number;
        distanceHintKm: number | null;
    }>;
    updateTollCorridor(req: AuthRequest, id: string, dto: TollCorridorInputDto): Promise<{
        id: string;
        createdAt: Date;
        updatedAt: Date;
        active: boolean;
        fromProvinceCode: string;
        toProvinceCode: string;
        highwayName: string | null;
        baseTollVnd: number;
        distanceHintKm: number | null;
    }>;
    deleteTollCorridor(req: AuthRequest, id: string): Promise<{
        id: string;
        createdAt: Date;
        updatedAt: Date;
        active: boolean;
        fromProvinceCode: string;
        toProvinceCode: string;
        highwayName: string | null;
        baseTollVnd: number;
        distanceHintKm: number | null;
    }>;
    private workPolicyData;
    private tollCorridorData;
    private write;
    private recordAudit;
}
