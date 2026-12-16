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
exports.EventsGateway = void 0;
const crypto_1 = require("crypto");
const websockets_1 = require("@nestjs/websockets");
const class_validator_1 = require("class-validator");
const socket_io_1 = require("socket.io");
const auth_service_1 = require("../auth/auth.service");
const resource_access_service_1 = require("../auth/resource-access.service");
const access_1 = require("../auth/access");
const prisma_service_1 = require("../prisma/prisma.service");
let EventsGateway = class EventsGateway {
    constructor(auth, access, prisma) {
        this.auth = auth;
        this.access = access;
        this.prisma = prisma;
        this.identities = new WeakMap();
    }
    afterInit(server) {
        server.use(async (client, next) => {
            try {
                const user = await this.identity(client);
                this.identities.set(client, user.id);
                next();
            }
            catch {
                next(new Error('SESSION_INVALID'));
            }
        });
        this.timer = setInterval(() => {
            for (const client of server.sockets.sockets.values())
                void this.revalidate(client);
        }, 10000);
        this.timer.unref();
    }
    onModuleDestroy() { if (this.timer)
        clearInterval(this.timer); }
    async handleConnection(client) {
        try {
            const user = await this.identity(client);
            this.identities.set(client, user.id);
            await client.join(`user:${user.id}`);
            if (user.locationId && this.canUseLocation(user, user.locationId))
                await client.join(`location:${user.locationId}`);
            await this.revalidate(client);
        }
        catch {
            client.disconnect(true);
        }
    }
    disconnectUser(userId) {
        for (const client of this.server.sockets.sockets.values()) {
            if (this.identities.get(client) === userId)
                client.disconnect(true);
        }
    }
    async emitAuthorized(client, emit) {
        const id = this.identities.get(client);
        if (!id)
            throw new Error('SESSION_INVALID');
        await this.prisma.$transaction(async (tx) => {
            const rows = await tx.$queryRaw `SELECT active FROM users WHERE id = ${id} FOR SHARE`;
            if (!rows[0]?.active)
                throw new Error('SESSION_INVALID');
            const user = await this.identity(client, tx);
            if (client.connected)
                await emit(user, tx);
        });
    }
    identity(client, db = this.prisma) {
        const token = client.handshake.auth.token;
        if (typeof token !== 'string')
            throw new Error('SESSION_INVALID');
        return this.auth.authenticateToken(token, db);
    }
    async revalidate(client) {
        try {
            const user = await this.identity(client);
            for (const room of client.rooms) {
                if (room.startsWith('branch:') && !(0, access_1.hasPermission)(user, 'trips.read', room.slice(7))) {
                    await client.leave(room);
                    client.emit('scope:revoked', { code: 'PERMISSION_DENIED' });
                }
                if (room.startsWith('location:') && !this.canUseLocation(user, room.slice(9))) {
                    await client.leave(room);
                    client.emit('scope:revoked', { code: 'PERMISSION_DENIED' });
                }
            }
        }
        catch {
            client.disconnect(true);
        }
    }
    async handleJoinBranch(client, branchId) {
        try {
            if (typeof branchId !== 'string' || !(0, class_validator_1.isUUID)(branchId))
                return { ok: false, code: 'INVALID_BRANCH' };
            const user = await this.identity(client);
            await this.access.branch(user, 'trips.read', branchId);
            for (const room of client.rooms)
                if (room.startsWith('branch:'))
                    await client.leave(room);
            await client.join(`branch:${branchId}`);
            return { ok: true, branchId };
        }
        catch {
            return { ok: false, code: 'PERMISSION_DENIED' };
        }
    }
    async emitTripUpdate(input) {
        const trip = await this.prisma.trip.findUnique({ where: { id: input.id }, select: { id: true, managingBranchId: true, version: true } });
        if (!trip?.managingBranchId)
            return;
        for (const client of this.server.sockets.sockets.values()) {
            if (!client.rooms.has(`branch:${trip.managingBranchId}`))
                continue;
            try {
                await this.emitAuthorized(client, async (user, db) => {
                    await this.access.trip(user, trip.id, 'trips.read', db);
                    client.emit('trip:updated', { id: trip.id, version: trip.version });
                });
            }
            catch {
                await client.leave(`branch:${trip.managingBranchId}`);
                await this.revalidate(client);
            }
        }
    }
    async emitLocationUpdate(data) {
        const vehicle = await this.prisma.vehicle.findUnique({ where: { id: data.vehicleId }, select: { homeBranchId: true } });
        if (!vehicle)
            return;
        for (const client of this.server.sockets.sockets.values()) {
            if (!client.rooms.has(`branch:${vehicle.homeBranchId}`))
                continue;
            try {
                await this.emitAuthorized(client, async (user) => {
                    if ((0, access_1.hasPermission)(user, 'vehicles.read', vehicle.homeBranchId))
                        client.emit('location:updated', data);
                });
            }
            catch {
                client.disconnect(true);
            }
        }
    }
    canUseLocation(user, locationId) {
        return (user.role === 'STAFF' && user.locationId === locationId) || user.grants.some(g => g.role === 'ADMIN' && g.scopeType === 'COMPANY');
    }
    async handleJoinLocation(client, locationId) {
        try {
            if (typeof locationId !== 'string' || !(0, class_validator_1.isUUID)(locationId))
                return { ok: false, code: 'INVALID_LOCATION' };
            const user = await this.identity(client);
            if (!this.canUseLocation(user, locationId))
                return { ok: false, code: 'PERMISSION_DENIED' };
            await client.join(`location:${locationId}`);
            return { ok: true, locationId };
        }
        catch {
            return { ok: false, code: 'PERMISSION_DENIED' };
        }
    }
    async emitToLocations(locationIds, event, payload) {
        if (!this.server)
            throw new Error('Socket.IO server chưa sẵn sàng');
        for (const client of this.server.sockets.sockets.values()) {
            const matching = locationIds.filter(id => client.rooms.has(`location:${id}`));
            if (!matching.length)
                continue;
            try {
                await this.emitAuthorized(client, async (user) => {
                    if (matching.some(id => this.canUseLocation(user, id)))
                        client.emit(event, payload);
                });
            }
            catch {
                client.disconnect(true);
            }
        }
    }
    async emitOptimizationJobUpdate(branchId, payload) {
        if (!this.server)
            return;
        for (const client of this.server.sockets.sockets.values()) {
            if (branchId !== 'ALL' && !client.rooms.has(`branch:${branchId}`))
                continue;
            try {
                await this.emitAuthorized(client, async (user) => {
                    const allowed = branchId === 'ALL'
                        ? (0, access_1.hasCompanyPermission)(user, 'trips.plan')
                        : (0, access_1.hasPermission)(user, 'trips.plan', branchId);
                    if (allowed)
                        client.emit('optimization:job-updated', { eventId: (0, crypto_1.randomUUID)(), occurredAt: new Date().toISOString(), ...payload });
                });
            }
            catch {
                client.disconnect(true);
            }
        }
    }
};
exports.EventsGateway = EventsGateway;
__decorate([
    (0, websockets_1.WebSocketServer)(),
    __metadata("design:type", socket_io_1.Server)
], EventsGateway.prototype, "server", void 0);
__decorate([
    (0, websockets_1.SubscribeMessage)('join:branch'),
    __param(0, (0, websockets_1.ConnectedSocket)()),
    __param(1, (0, websockets_1.MessageBody)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [socket_io_1.Socket, Object]),
    __metadata("design:returntype", Promise)
], EventsGateway.prototype, "handleJoinBranch", null);
__decorate([
    (0, websockets_1.SubscribeMessage)('join:location'),
    __param(0, (0, websockets_1.ConnectedSocket)()),
    __param(1, (0, websockets_1.MessageBody)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [socket_io_1.Socket, Object]),
    __metadata("design:returntype", Promise)
], EventsGateway.prototype, "handleJoinLocation", null);
exports.EventsGateway = EventsGateway = __decorate([
    (0, websockets_1.WebSocketGateway)(),
    __metadata("design:paramtypes", [auth_service_1.AuthService, resource_access_service_1.ResourceAccess, prisma_service_1.PrismaService])
], EventsGateway);
//# sourceMappingURL=events.gateway.js.map