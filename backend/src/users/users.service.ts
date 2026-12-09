import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { EventsGateway } from '../events/events.gateway';
import { AccountVersionDto, CreateUserDto, ListUsersDto, UpdateUserDto } from './users.dto';
import { createHmac } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { activeLoginScope, isAssignableWebRole } from '../auth/access';
import { customerAccountFilter } from '../auth/customer-access';
// Allowlist keeps credentials and session IDs out; role describes account type, not authority.
const userSelect = {
  id: true, username: true, fullName: true, role: true, active: true, createdAt: true, updatedAt: true,
  roleScopes: {
    where: activeLoginScope,
    select: { scopeType: true, locationId: true, location: { select: { id: true, code: true, name: true } }, role: { select: { code: true, name: true } }, branch: { select: { id: true, code: true, name: true } } },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.UserSelect;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService, private readonly events: EventsGateway, private readonly config: ConfigService) {}

  async list(query: ListUsersDto) {
    const where: Prisma.UserWhereInput = {
      ...(query.search ? { OR: [{ username: { contains: query.search, mode: 'insensitive' } }, { fullName: { contains: query.search, mode: 'insensitive' } }] } : {}),
      ...(query.status ? { active: query.status === 'active' } : {}),
      ...(query.branchId ? { roleScopes: { some: { ...activeLoginScope, branchId: query.branchId } } } : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({ where, select: { ...userSelect, _count: { select: { roleScopes: { where: { role: { code: 'ADMIN' } } } } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
      this.prisma.user.count({ where }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return { items: items.map(({ _count, ...item }) => ({ ...item, lockable: item.role !== 'ADMIN' && _count.roleScopes === 0 })),
      total, page: query.page, pageSize: query.pageSize };
  }

  async detail(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id }, select: { ...userSelect, roleScopes: { select: { active: true, scopeType: true, locationId: true, location: { select: { id: true, code: true, name: true, active: true, type: true, managingBranchId: true } }, role: { select: { code: true, name: true, active: true } }, branch: { select: { id: true, code: true, name: true, active: true } } }, orderBy: { createdAt: 'asc' } } } });
    if (!user) throw new NotFoundException('Không tìm thấy tài khoản');
    const roleScopes = user.roleScopes.filter(scope => {
      if (!scope.active || !scope.role.active) return false;
      if (scope.role.code === 'ADMIN') return scope.scopeType === 'COMPANY' && !scope.branch;
      if (!isAssignableWebRole(scope.role.code) || !scope.branch?.active) return false;
      if (scope.role.code !== 'WAREHOUSE_OPERATOR') return scope.scopeType === 'BRANCH';
      return scope.scopeType === 'LOCATION' && scope.location?.active && scope.location.type === 'CENTRAL_WAREHOUSE' &&
        scope.location.managingBranchId === scope.branch.id;
    });
    return { ...user, roleScopes, scopeHistory: user.roleScopes };
  }

  async edit(id: string, dto: UpdateUserDto | AccountVersionDto, actorId: string, unlock = false) {
    if (id === actorId) throw new ForbiddenException({ code: 'SELF_EDIT_DENIED', message: 'Không được tự sửa quyền hoặc trạng thái tài khoản' });
    const result = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${id} FOR UPDATE`;
      const target = await tx.user.findUnique({ where: { id }, include: { roleScopes: { include: { role: true } } } });
      if (!target) throw new NotFoundException('Không tìm thấy tài khoản');
      if (target.role === 'ADMIN' || target.roleScopes.some(scope => scope.role.code === 'ADMIN') ||
          (!unlock && !['DISPATCHER', 'STAFF'].includes(target.role))) throw new ForbiddenException('Không được chỉnh sửa tài khoản này');
      if (unlock && target.active) return tx.user.findUniqueOrThrow({ where: { id }, select: userSelect });
      if (target.updatedAt.toISOString() !== new Date(dto.expectedUpdatedAt).toISOString()) throw new ConflictException({ code: 'VERSION_CONFLICT', message: 'Tài khoản đã thay đổi. Hãy tải lại' });
      const roleCode = 'roleCode' in dto ? dto.roleCode : undefined;
      if (roleCode && !isAssignableWebRole(roleCode)) throw new BadRequestException('Vai trò không được hỗ trợ.');
      if ('locationId' in dto && dto.locationId && !('branchIds' in dto && dto.branchIds)) throw new BadRequestException('Đổi kho phải chỉ định chi nhánh và vai trò.');
      let changedLocation: string | null | undefined;
      let changedRole: 'STAFF' | 'DISPATCHER' | undefined;
      if (roleCode && (!('branchIds' in dto) || !dto.branchIds)) throw new BadRequestException('Cần chọn chi nhánh khi gán vai trò');
      if ('branchIds' in dto && dto.branchIds) {
        if (dto.branchIds.length !== 1) throw new BadRequestException('Tài khoản chỉ được gán một chi nhánh');
        const branches = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM branches WHERE id IN (${Prisma.join(dto.branchIds)}) AND active = true ORDER BY id FOR SHARE`;
        if (branches.length !== dto.branchIds.length) throw new BadRequestException({ code: 'BRANCH_UNAVAILABLE', field: 'branchIds', message: 'Chi nhánh không tồn tại hoặc đã ngừng hoạt động' });
        const currentCodes = [...new Set(target.roleScopes.filter(scope => scope.active && isAssignableWebRole(scope.role.code)).map(scope => scope.role.code))];
        const code = roleCode ?? (currentCodes.length === 1 ? currentCodes[0] : undefined);
        const role = code ? await tx.accessRole.findUnique({ where: { code } }) : null;
        if (!role?.active) throw new BadRequestException('Hãy chọn vai trò quản lý đang hoạt động');
        const locationId = code === 'WAREHOUSE_OPERATOR' ? ('locationId' in dto ? dto.locationId : undefined) ?? target.locationId : undefined;
        if (code === 'WAREHOUSE_OPERATOR') {
          if (!locationId) throw new BadRequestException('Nhân viên kho phải có kho làm việc.');
          const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM locations WHERE id=${locationId} AND "managingBranchId"=${dto.branchIds[0]} AND active=true AND type='CENTRAL_WAREHOUSE' FOR SHARE`;
          if (!rows.length) throw new BadRequestException('Kho không hoạt động hoặc không thuộc chi nhánh.');
        } else if ('locationId' in dto && dto.locationId) throw new BadRequestException('Chỉ vai trò kho được gán locationId.');
        const scopeType = code === 'WAREHOUSE_OPERATOR' ? 'LOCATION' as const : 'BRANCH' as const;
        changedLocation = locationId ?? null;
        changedRole = code === 'WAREHOUSE_OPERATOR' ? 'STAFF' : 'DISPATCHER';
        await tx.userRoleScope.updateMany({ where: { userId: id, scopeType: { in: ['BRANCH', 'LOCATION'] } }, data: { active: false } });
        for (const branchId of dto.branchIds) {
          await tx.userRoleScope.upsert({ where: { userId_roleId_scopeType_branchId: { userId: id, roleId: role.id, scopeType, branchId } }, create: { userId: id, roleId: role.id, scopeType, branchId, locationId }, update: { active: true, locationId: locationId ?? null } });
        }
      }
      if (unlock && target.role === 'CUSTOMER') {
        if (!await tx.customer.findFirst({ where: customerAccountFilter(id), select: { id: true } })) {
          throw new ConflictException({ code: 'NO_SCOPE', message: 'Cần liên kết hồ sơ khách hàng hợp lệ trước khi mở khóa.' });
        }
      } else if (unlock) {
        const scopes = await tx.userRoleScope.findMany({ where: { userId: id, ...activeLoginScope }, include: { location: true } });
        if (!scopes.some(scope => scope.scopeType !== 'LOCATION' || scope.location?.managingBranchId === scope.branchId)) {
          throw new ConflictException({ code: 'NO_SCOPE', message: 'Cần cấp vai trò và phạm vi hợp lệ trước khi mở khóa tài khoản.' });
        }
      }
      const user = await tx.user.update({ where: { id }, data: { updatedAt: new Date(Math.max(Date.now(), target.updatedAt.getTime() + 1)), ...(changedRole ? { role: changedRole, locationId: changedLocation } : {}), ...(unlock ? { active: true } : { ...('fullName' in dto ? { fullName: dto.fullName } : {}) }) }, select: userSelect });
      if (!unlock) await tx.authSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.auditLog.create({ data: { entityType: 'User', entityId: id, action: unlock ? 'ACCOUNT_UNLOCKED' : 'ACCOUNT_UPDATED', performedBy: actorId, actorUserId: actorId, changeSummary: { fields: Object.keys(dto).filter(key => key !== 'expectedUpdatedAt'), ...(roleCode || ('branchIds' in dto && dto.branchIds) ? { previousScopes: target.roleScopes.filter(scope => scope.active).map(scope => ({ roleCode: scope.role.code, scopeType: scope.scopeType, branchId: scope.branchId })), nextRoleCode: roleCode ?? null, nextBranchIds: 'branchIds' in dto ? dto.branchIds ?? [] : [] } : {}) } } });
      return user;
    });
    if (!unlock) this.events.disconnectUser(id);
    return result;
  }

  async create(dto: CreateUserDto, actorId: string, idempotencyKey: string) {
    if (!isAssignableWebRole(dto.roleCode)) throw new BadRequestException('Vai trò không được hỗ trợ.');
    if ((dto.roleCode === 'WAREHOUSE_OPERATOR') !== !!dto.locationId) throw new BadRequestException('Nhân viên kho phải chọn kho; vai trò khác không nhận locationId.');
    if (dto.branchIds.length !== 1) throw new BadRequestException('Tài khoản chỉ được gán một chi nhánh');
    if (!/^[a-zA-Z0-9_-]{16,100}$/.test(idempotencyKey)) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Cần Idempotency-Key từ 16 đến 100 ký tự' });
    const password = await bcrypt.hash(dto.password, 12);
    // A keyed digest prevents the command log from becoming a password guessing oracle.
    const requestHash = createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET')).update(JSON.stringify([dto.username, dto.fullName, dto.password, dto.roleCode, [...dto.branchIds].sort(), null, dto.locationId ?? null])).digest('hex');
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(4204, hashtext(${actorId + ':' + idempotencyKey}))`;
        const prior = await tx.processedCommand.findUnique({ where: { actorUserId_commandType_idempotencyKey: { actorUserId: actorId, commandType: 'CREATE_ACCOUNT', idempotencyKey } } });
        if (prior) {
          if (prior.requestHash !== requestHash) throw new ConflictException({ code: 'IDEMPOTENCY_CONFLICT', message: 'Khóa yêu cầu đã dùng cho nội dung khác' });
          const result = prior.result;
          if (!result || typeof result !== 'object' || Array.isArray(result) || typeof result.id !== 'string') throw new ConflictException('Kết quả lệnh không hợp lệ');
          return tx.user.findUniqueOrThrow({ where: { id: result.id }, select: userSelect });
        }
        // Hold active role/branches stable until all scopes have been written.
        const roles = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM roles WHERE code = ${dto.roleCode} AND active = true FOR SHARE`;
        if (!roles.length) throw new BadRequestException({ code: 'ROLE_UNAVAILABLE', field: 'roleCode', message: 'Vai trò không tồn tại hoặc đã ngừng hoạt động' });
        const branches = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM branches WHERE id IN (${Prisma.join(dto.branchIds)}) AND active = true ORDER BY id FOR SHARE`;
        if (branches.length !== dto.branchIds.length) throw new BadRequestException({ code: 'BRANCH_UNAVAILABLE', field: 'branchIds', message: 'Một hoặc nhiều chi nhánh không tồn tại hoặc đã ngừng hoạt động' });
        if (dto.locationId) {
          const locations = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM locations WHERE id=${dto.locationId} AND "managingBranchId"=${dto.branchIds[0]} AND active=true AND type='CENTRAL_WAREHOUSE' FOR SHARE`;
          if (!locations.length) throw new BadRequestException('Kho không hoạt động hoặc không thuộc chi nhánh đã chọn.');
        }
        const user = await tx.user.create({
          data: { role: dto.roleCode === 'WAREHOUSE_OPERATOR' ? 'STAFF' : 'DISPATCHER', username: dto.username, fullName: dto.fullName, password,
            ...(dto.locationId ? { locationId: dto.locationId, branchId: dto.branchIds[0] } : {}),
            roleScopes: { create: dto.branchIds.map(branchId => ({ roleId: roles[0].id, scopeType: dto.roleCode === 'WAREHOUSE_OPERATOR' ? 'LOCATION' : 'BRANCH', branchId, ...(dto.locationId ? { locationId: dto.locationId } : {}) })) } },
          select: userSelect,
        });
        await tx.auditLog.create({ data: { entityType: 'User', entityId: user.id, action: 'ACCOUNT_CREATED', performedBy: actorId, actorUserId: actorId, changeSummary: { roleCode: dto.roleCode, branchIds: dto.branchIds } } });
        await tx.processedCommand.create({ data: { actorUserId: actorId, commandType: 'CREATE_ACCOUNT', idempotencyKey, requestHash, status: 'COMPLETED', result: { id: user.id } } });
        return user;
      }, { timeout: 15000 });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({ code: 'USERNAME_EXISTS', field: 'username', message: 'Tên đăng nhập đã tồn tại' });
      }
      throw error;
    }
  }

  async lock(id: string, actorId: string, expectedUpdatedAt: string) {
    if (id === actorId) throw new BadRequestException({ code: 'SELF_LOCK_DENIED', message: 'Không thể tự khóa tài khoản của bạn' });
    const result = await this.prisma.$transaction(async tx => {
      // Same row lock as login: a concurrent login cannot leave an unrevoked session behind.
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE id = ${id} FOR UPDATE`;
      if (!rows.length) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'Tài khoản không tồn tại' });
      const target = await tx.user.findUniqueOrThrow({ where: { id }, select: { active: true, updatedAt: true, role: true, roleScopes: { select: { role: { select: { code: true } } } } } });
      if (target.role === 'ADMIN' || target.roleScopes.some(scope => scope.role.code === 'ADMIN')) {
        throw new ForbiddenException({ code: 'ACCOUNT_TARGET_DENIED', message: 'Tài khoản có quyền Quản trị viên được bảo vệ.' });
      }
      if (target.active && target.updatedAt.toISOString() !== new Date(expectedUpdatedAt).toISOString()) throw new ConflictException({ code: 'VERSION_CONFLICT', message: 'Tài khoản đã thay đổi. Hãy tải lại' });
      const user = target.active ? await tx.user.update({ where: { id }, data: { active: false, updatedAt: new Date(Math.max(Date.now(), target.updatedAt.getTime() + 1)) }, select: userSelect }) : await tx.user.findUniqueOrThrow({ where: { id }, select: userSelect });
      await tx.authSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      if (target.active) await tx.auditLog.create({ data: { entityType: 'User', entityId: id, action: 'ACCOUNT_LOCKED', performedBy: actorId, actorUserId: actorId, changeSummary: { active: false } } });
      return user;
    });
    this.events.disconnectUser(id);
    return result;
  }
}
