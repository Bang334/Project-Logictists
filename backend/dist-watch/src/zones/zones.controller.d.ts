import { AuthRequest } from '../auth/access';
import { CreateLoadRestrictionZoneDto, UpdateLoadRestrictionZoneDto } from './dto/zone.dto';
import { ZonesService } from './zones.service';
export declare class ZonesController {
    private readonly zonesService;
    constructor(zonesService: ZonesService);
    list(req: AuthRequest, branchId?: string): Promise<{
        id: string;
        createdAt: Date;
        updatedAt: Date;
        description: string | null;
        branchId: string;
        name: string;
        active: boolean;
        maxPayloadKg: number;
        polygon: import("@prisma/client/runtime/library").JsonValue;
        curfewWindows: import("@prisma/client/runtime/library").JsonValue;
    }[]>;
    create(dto: CreateLoadRestrictionZoneDto, req: AuthRequest): Promise<{
        id: string;
        createdAt: Date;
        updatedAt: Date;
        description: string | null;
        branchId: string;
        name: string;
        active: boolean;
        maxPayloadKg: number;
        polygon: import("@prisma/client/runtime/library").JsonValue;
        curfewWindows: import("@prisma/client/runtime/library").JsonValue;
    }>;
    update(id: string, dto: UpdateLoadRestrictionZoneDto, req: AuthRequest): Promise<{
        id: string;
        createdAt: Date;
        updatedAt: Date;
        description: string | null;
        branchId: string;
        name: string;
        active: boolean;
        maxPayloadKg: number;
        polygon: import("@prisma/client/runtime/library").JsonValue;
        curfewWindows: import("@prisma/client/runtime/library").JsonValue;
    }>;
    remove(id: string, req: AuthRequest): Promise<{
        deleted: boolean;
        id: string;
    }>;
}
