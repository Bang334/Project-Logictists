import { hubOrderModeSelect, isHubOrder } from '../orders/hub-order-mode';
import { randomUUID } from 'crypto';
import { WebSocketGateway, WebSocketServer, SubscribeMessage, OnGatewayInit, ConnectedSocket, MessageBody } from '@nestjs/websockets';
import { OnModuleDestroy } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { Server, Socket } from 'socket.io';
import { AuthService } from '../auth/auth.service';
import { ResourceAccess } from '../auth/resource-access.service';
import { driverPayrollBranch, grantAllows, hasCompanyPermission, hasPermission, isWarehouseGrant, Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '@prisma/client';

@WebSocketGateway()
export class EventsGateway implements OnGatewayInit, OnModuleDestroy {
  @WebSocketServer() server: Server;
  private timer?: ReturnType<typeof setInterval>;
  private readonly identities = new WeakMap<Socket, string>();
  private readonly payrollSubscribers = new WeakMap<Socket, string | null>();
  constructor(private readonly auth: AuthService, private readonly access: ResourceAccess, private readonly prisma: PrismaService) {}
  afterInit(server: Server) {
    server.use(async (client, next) => {
      try { const user = await this.identity(client); this.identities.set(client, user.id); next(); } catch { next(new Error('SESSION_INVALID')); }
    });
    this.timer = setInterval(() => {
      for (const client of server.sockets.sockets.values()) void this.revalidate(client);
    }, 10000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  async handleConnection(client: Socket) {
    try {
      const user = await this.identity(client);
      this.identities.set(client, user.id);
      await client.join(`user:${user.id}`);
      if (user.locationId && this.canUseLocation(user, user.locationId)) await client.join(`location:${user.locationId}`);
      await this.revalidate(client);
    } catch { client.disconnect(true); }
  }
  disconnectUser(userId: string) {
    for (const client of this.server.sockets.sockets.values()) {
      if (this.identities.get(client) === userId) client.disconnect(true);
    }
  }
  private async emitAuthorized(client: Socket, emit: (user: Principal, db: Prisma.TransactionClient) => Promise<void>) {
    const id = this.identities.get(client);
    if (!id) throw new Error('SESSION_INVALID');
    // Serialize delivery with account locking, including across backend processes.
    // A lock waits for an already authorized send; later sends see active=false.
    await this.prisma.$transaction(async tx => {
      const rows = await tx.$queryRaw<Array<{ active: boolean }>>`SELECT active FROM users WHERE id = ${id} FOR SHARE`;
      if (!rows[0]?.active) throw new Error('SESSION_INVALID');
      const user = await this.identity(client, tx);
      if (client.connected) await emit(user, tx);
    });
  }
  private identity(client: Socket, db: Prisma.TransactionClient = this.prisma) {
    const token: unknown = client.handshake.auth.token;
    if (typeof token !== 'string') throw new Error('SESSION_INVALID');
    return this.auth.authenticateToken(token, db);
  }
  private async revalidate(client: Socket) {
    try {
      const user = await this.identity(client);
      for (const room of client.rooms) {
        if (room.startsWith('location:') && !this.canUseLocation(user, room.slice(9))) {
          await client.leave(room);
          client.emit('scope:revoked', { code: 'PERMISSION_DENIED' });
        }
        if (room.startsWith('branch:') && !hasPermission(user, 'trips.read', room.slice(7))) {
          await client.leave(room);
          client.emit('scope:revoked', { code: 'PERMISSION_DENIED' });
        }
        if (room.startsWith('location:') && !this.canUseLocation(user, room.slice(9))) {
          await client.leave(room);
          client.emit('scope:revoked', { code: 'PERMISSION_DENIED' });
        }
      }
    } catch { client.disconnect(true); }
  }
  @SubscribeMessage('join:branch')
  async handleJoinBranch(@ConnectedSocket() client: Socket, @MessageBody() branchId: unknown) {
    try {
      if (typeof branchId !== 'string' || !isUUID(branchId)) return { ok: false, code: 'INVALID_BRANCH' };
      const user = await this.identity(client);
      await this.access.branch(user, 'trips.read', branchId);
      for (const room of client.rooms) if (room.startsWith('branch:')) await client.leave(room);
      await client.join(`branch:${branchId}`);
      return { ok: true, branchId };
    } catch { return { ok: false, code: 'PERMISSION_DENIED' }; }
  }
  // Only invalidation metadata is sent; authorized clients reload the scoped HTTP snapshot.
  async emitTripUpdate(input: { id: string }, event: 'trip:updated' | 'trip:gps' = 'trip:updated') {
    const trip = await this.prisma.trip.findUnique({ where: { id: input.id }, select: { id: true, managingBranchId: true, version: true } });
    if (!trip?.managingBranchId) return;
    for (const client of this.server.sockets.sockets.values()) {
      if (!client.rooms.has(`branch:${trip.managingBranchId}`)) continue;
      try {
        await this.emitAuthorized(client, async (user, db) => {
          await this.access.trip(user, trip.id, 'trips.read', db);
          client.emit(event, { id: trip.id, version: trip.version });
        });
      } catch {
        await client.leave(`branch:${trip.managingBranchId}`);
        // Revalidation cannot notify about a room after it has been removed.
        // Clear protected HTTP/POD views when authorization fails during delivery.
        client.emit('scope:revoked', { code: 'PERMISSION_DENIED' });
        await this.revalidate(client);
      }
    }
  }

  @SubscribeMessage('join:driver-payroll')
  async joinDriverPayroll(@ConnectedSocket() client: Socket, @MessageBody() requested: unknown) {
    try {
      const user = await this.identity(client);
      if (hasCompanyPermission(user, 'settings.manage')) this.payrollSubscribers.set(client, null);
      else {
        if (requested != null && (typeof requested !== 'string' || !isUUID(requested))) return { ok: false };
        const branchId = driverPayrollBranch({ ...user, selectedBranchId: typeof requested === 'string' ? requested : undefined });
        if (!branchId) return { ok: false };
        this.payrollSubscribers.set(client, branchId);
      }
      return { ok: true };
    } catch { return { ok: false }; }
  }

  @SubscribeMessage('leave:driver-payroll')
  leaveDriverPayroll(@ConnectedSocket() client: Socket) {
    this.payrollSubscribers.delete(client);
  }

  async emitDriverPayrollUpdate(branchId: string) {
    if (!this.server) throw new Error('Socket.IO server chưa sẵn sàng');
    for (const client of this.server.sockets.sockets.values()) {
      const selected = this.payrollSubscribers.get(client);
      if (selected !== null && selected !== branchId) continue;
      try { await this.emitAuthorized(client, async user => {
        if (selected === null ? hasCompanyPermission(user, 'settings.manage') :
          driverPayrollBranch({ ...user, selectedBranchId: selected }) === branchId) client.emit('driver-payroll:updated');
      }); } catch { await this.revalidate(client); }
    }
  }
  async emitLocationUpdate(data: { vehicleId: string; lat: number; lng: number; speed?: number }) {
    const vehicle = await this.prisma.vehicle.findUnique({ where: { id: data.vehicleId }, select: { homeBranchId: true } });
    if (!vehicle) return;
    for (const client of this.server.sockets.sockets.values()) {
      if (!client.rooms.has(`branch:${vehicle.homeBranchId}`)) continue;
      try {
        await this.emitAuthorized(client, async user => {
          if (hasPermission(user, 'vehicles.read', vehicle.homeBranchId)) client.emit('location:updated', data);
        });
      } catch { client.disconnect(true); }
    }
  }

  private canUseLocation(user: Principal, locationId: string) {
    return user.grants.some(g => grantAllows(g, 'warehouses.read') && ((isWarehouseGrant(g) && g.locationId === locationId) || (g.role === 'ADMIN' && g.scopeType === 'COMPANY')));
  }
  @SubscribeMessage('join:location')
  async handleJoinLocation(@ConnectedSocket() client: Socket, @MessageBody() locationId: unknown) {
    try {
      if (typeof locationId !== 'string' || !isUUID(locationId)) return { ok: false, code: 'INVALID_LOCATION' };
      const user = await this.identity(client);
      if (!this.canUseLocation(user, locationId)) return { ok: false, code: 'PERMISSION_DENIED' };
      await client.join(`location:${locationId}`);
      return { ok: true, locationId };
    } catch { return { ok: false, code: 'PERMISSION_DENIED' }; }
  }
  async emitToLocations(locationIds: string[], event: string, payload: unknown) {
    if (!this.server) throw new Error('Socket.IO server chưa sẵn sàng');
    for (const client of this.server.sockets.sockets.values()) {
      const matching = locationIds.filter(id => client.rooms.has(`location:${id}`));
      if (!matching.length) continue;
      try { await this.emitAuthorized(client, async user => {
        if (matching.some(id => this.canUseLocation(user, id))) client.emit(event, payload);
      }); } catch { client.disconnect(true); }
    }
  }
  async emitOptimizationJobUpdate(branchId: string, payload: { jobId: string; status: string }) {
    if (!this.server) return;
    for (const client of this.server.sockets.sockets.values()) {
      if (!client.rooms.has(`branch:${branchId}`)) continue;
      try { await this.emitAuthorized(client, async user => {
        if (hasPermission(user, 'trips.plan', branchId)) client.emit('optimization:job-updated', { eventId: randomUUID(), occurredAt: new Date().toISOString(), ...payload });
      }); } catch { client.disconnect(true); }
    }
  }
  async emitDeliveryAppointment(customerId: string, appointmentId: string, version: number) {
    if (!this.server) throw new Error('Socket.IO server chưa sẵn sàng');
    for (const client of this.server.sockets.sockets.values()) {
      try { await this.emitAuthorized(client, async (user, tx) => {
        const customer = await tx.customer.findFirst({ where: { id: customerId, OR: [
          { userId: user.id }, { userAccounts: { some: { userId: user.id, active: true } } },
        ] }, select: { id: true } });
        if (user.role === 'CUSTOMER' && customer) client.emit('delivery:appointment-updated', { appointmentId, version });
      }); } catch { await this.revalidate(client); }
    }
  }
  async emitHubOrderUpdate(orderId: string, version: number) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, select: { branchId: true, customerId: true, ...hubOrderModeSelect, stops: { select: { locationId: true } } } });
    if (!order || !isHubOrder(order)) return;
    const locations = order.stops.flatMap(s => s.locationId ? [s.locationId] : []);
    await this.emitToLocations(locations, 'hub:order-updated', { orderId, version });
    for (const client of this.server.sockets.sockets.values()) {
      try { await this.emitAuthorized(client, async (user, tx) => {
        const customer = user.role === 'CUSTOMER' && await tx.customer.findFirst({ where: { id: order.customerId, OR: [{ userId: user.id }, { userAccounts: { some: { userId: user.id, active: true } } }] }, select: { id: true } });
        if (customer || (client.rooms.has(`branch:${order.branchId}`) && hasPermission(user, 'orders.read', order.branchId))) client.emit('hub:order-updated', { orderId, version });
        // The global planning queue is invalidated with no foreign order/customer details.
        else if (hasPermission(user, 'trips.plan')) client.emit('hub:planning-queue-updated', { eventId: randomUUID() });
      }); } catch { await this.revalidate(client); }
    }
  }
}
