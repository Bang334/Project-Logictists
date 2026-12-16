import { Prisma } from '@prisma/client';
import { Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { CreateLoadRestrictionZoneDto, UpdateLoadRestrictionZoneDto } from './dto/zone.dto';
import { ZoneCurfewRecord } from './geo.utils';
export declare class ZonesService {
    private readonly prisma;
    constructor(prisma: PrismaService);
    private validatePolygon;
    private validateCurfewWindows;
    list(user: Principal, branchId?: string): Promise<{
        id: string;
        createdAt: Date;
        updatedAt: Date;
        description: string | null;
        branchId: string;
        name: string;
        active: boolean;
        maxPayloadKg: number;
        polygon: Prisma.JsonValue;
        curfewWindows: Prisma.JsonValue;
    }[]>;
    findActiveByBranch(branchId: string): Promise<ZoneCurfewRecord[]>;
    create(dto: CreateLoadRestrictionZoneDto, user: Principal): Promise<{
        id: string;
        createdAt: Date;
        updatedAt: Date;
        description: string | null;
        branchId: string;
        name: string;
        active: boolean;
        maxPayloadKg: number;
        polygon: Prisma.JsonValue;
        curfewWindows: Prisma.JsonValue;
    }>;
    update(id: string, dto: UpdateLoadRestrictionZoneDto, user: Principal): Promise<{
        id: string;
        createdAt: Date;
        updatedAt: Date;
        description: string | null;
        branchId: string;
        name: string;
        active: boolean;
        maxPayloadKg: number;
        polygon: Prisma.JsonValue;
        curfewWindows: Prisma.JsonValue;
    }>;
    remove(id: string, user: Principal): Promise<{
        deleted: boolean;
        id: string;
    }>;
}
