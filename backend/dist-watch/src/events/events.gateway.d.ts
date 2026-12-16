import { OnGatewayInit } from '@nestjs/websockets';
import { OnModuleDestroy } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { AuthService } from '../auth/auth.service';
import { ResourceAccess } from '../auth/resource-access.service';
import { PrismaService } from '../prisma/prisma.service';
export declare class EventsGateway implements OnGatewayInit, OnModuleDestroy {
    private readonly auth;
    private readonly access;
    private readonly prisma;
    server: Server;
    private timer?;
    private readonly identities;
    constructor(auth: AuthService, access: ResourceAccess, prisma: PrismaService);
    afterInit(server: Server): void;
    onModuleDestroy(): void;
    handleConnection(client: Socket): Promise<void>;
    disconnectUser(userId: string): void;
    private emitAuthorized;
    private identity;
    private revalidate;
    handleJoinBranch(client: Socket, branchId: unknown): Promise<{
        ok: boolean;
        code: string;
        branchId?: undefined;
    } | {
        ok: boolean;
        branchId: string;
        code?: undefined;
    }>;
    emitTripUpdate(input: {
        id: string;
    }): Promise<void>;
    emitLocationUpdate(data: {
        vehicleId: string;
        lat: number;
        lng: number;
        speed?: number;
    }): Promise<void>;
    private canUseLocation;
    handleJoinLocation(client: Socket, locationId: unknown): Promise<{
        ok: boolean;
        code: string;
        locationId?: undefined;
    } | {
        ok: boolean;
        locationId: string;
        code?: undefined;
    }>;
    emitToLocations(locationIds: string[], event: string, payload: unknown): Promise<void>;
    emitOptimizationJobUpdate(branchId: string, payload: {
        jobId: string;
        status: string;
    }): Promise<void>;
}
