import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { EventsGateway } from '../events/events.gateway';
import { AccountVersionDto, CreateUserDto, EmployeeProfileQueryDto, ListUsersDto, ProvisionMobileAccountDto, UpdateUserDto } from './users.dto';
import { createHmac } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { activeLoginScope, DRIVER_PERMISSIONS, isAssignableWebRole } from '../auth/access';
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
const employeeSummary = { id: true, employeeCode: true, fullName: true } satisfies Prisma.EmployeeSelect;

function unlinkedEmployees(branchId: string): Prisma.EmployeeWhereInput {
  return { branchId, branch: { active: true }, userId: null, employmentStatus: 'ACTIVE', driverProfile: null };
}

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
    const user = await this.prisma.user.findUnique({ where: { id }, select: { ...userSelect, employee: { select: employeeSummary }, roleScopes: { select: { active: true, scopeType: true, locationId: true, location: { select: { id: true, code: true, name: true, active: true, type: true, managingBranchId: true } }, role: { select: { code: true, name: true, active: true } }, branch: { select: { id: true, code: true, name: true, active: true } } }, orderBy: { createdAt: 'asc' } } } });
    if (!user) throw new NotFoundException('Không tìm thấy tài khoản');
    const roleScopes = user.roleScopes.filter(scope => {
      if (!scope.active || !scope.role.active) return false;
      if (scope.role.code === 'ADMIN') return scope.scopeType === 'COMPANY' && !scope.branch;
      if (scope.role.code === 'DRIVER') return user.role === 'DRIVER' && scope.scopeType === 'BRANCH' && !!scope.branch?.active;
      if (!isAssignableWebRole(scope.role.code) || !scope.branch?.active) return false;
      if (scope.role.code !== 'WAREHOUSE_OPERATOR') return scope.scopeType === 'BRANCH';
      return scope.scopeType === 'LOCATION' && scope.location?.active && scope.location.type === 'CENTRAL_WAREHOUSE' &&
        scope.location.managingBranchId === scope.branch.id;
    });
    return { ...user, roleScopes, scopeHistory: user.roleScopes };
  }

  employeeProfiles({ branchId, search }: EmployeeProfileQueryDto) {
    return this.prisma.employee.findMany({
      where: { ...unlinkedEmployees(branchId), ...(search ? { OR: [
        { fullName: { contains: search, mode: 'insensitive' } },
        { employeeCode: { contains: search, mode: 'insensitive' } },
      ] } : {}) },
      select: employeeSummary, orderBy: [{ fullName: 'asc' }, { employeeCode: 'asc' }], take: 25,
    });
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
    return this.createAccount(dto, actorId, idempotencyKey, [...dto.branchIds].sort(), dto.locationId ?? null, async (tx, password) => {
      // Hold active role/branches stable until all scopes have been written.
      const roles = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM roles WHERE code = ${dto.roleCode} AND active = true FOR SHARE`;
      if (!roles.length) throw new BadRequestException({ code: 'ROLE_UNAVAILABLE', field: 'roleCode', message: 'Vai trò không tồn tại hoặc đã ngừng hoạt động' });
      const branches = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM branches WHERE id IN (${Prisma.join(dto.branchIds)}) AND active = true ORDER BY id FOR SHARE`;
      if (branches.length !== dto.branchIds.length) throw new BadRequestException({ code: 'BRANCH_UNAVAILABLE', field: 'branchIds', message: 'Một hoặc nhiều chi nhánh không tồn tại hoặc đã ngừng hoạt động' });
      if (dto.locationId) {
        const locations = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM locations WHERE id=${dto.locationId} AND "managingBranchId"=${dto.branchIds[0]} AND active=true AND type='CENTRAL_WAREHOUSE' FOR SHARE`;
        if (!locations.length) throw new BadRequestException('Kho không hoạt động hoặc không thuộc chi nhánh đã chọn.');
      }
      if (dto.employeeId) {
        await tx.$queryRaw`SELECT id FROM employees WHERE id = ${dto.employeeId} FOR UPDATE`;
        if (!await tx.employee.findFirst({ where: { id: dto.employeeId, ...unlinkedEmployees(dto.branchIds[0]) }, select: { id: true } })) {
          throw new ConflictException({ code: 'EMPLOYEE_PROFILE_UNAVAILABLE', field: 'employeeId', message: 'Hồ sơ đã liên kết, đã ngừng hoạt động hoặc không thuộc chi nhánh được cấp.' });
        }
      }
      const user = await tx.user.create({
        data: { role: dto.roleCode === 'WAREHOUSE_OPERATOR' ? 'STAFF' : 'DISPATCHER', username: dto.username, fullName: dto.fullName, password,
          ...(dto.locationId ? { locationId: dto.locationId, branchId: dto.branchIds[0] } : {}),
          roleScopes: { create: dto.branchIds.map(branchId => ({ roleId: roles[0].id, scopeType: dto.roleCode === 'WAREHOUSE_OPERATOR' ? 'LOCATION' : 'BRANCH', branchId, ...(dto.locationId ? { locationId: dto.locationId } : {}) })) } },
        select: { id: true },
      });
      if (dto.employeeId) await tx.employee.update({ where: { id: dto.employeeId }, data: { userId: user.id, version: { increment: 1 } } });
      return { user, summary: { roleCode: dto.roleCode, branchIds: dto.branchIds, ...(dto.employeeId ? { employeeId: dto.employeeId } : {}) } };
    });
  }

  async provisionMobile(dto: ProvisionMobileAccountDto, actorId: string, key: string) {
    if (dto.roleCode !== 'DRIVER' && dto.roleCode !== 'CUSTOMER') throw new BadRequestException('Vai trò Mobile không hợp lệ.');
    const { username, fullName, roleCode, profileId } = dto;
    return this.createAccount(dto, actorId, key, [], null, async (tx, password) => {
      const data = { username, fullName, password, role: roleCode };
      if (roleCode === 'CUSTOMER') {
        await tx.$queryRaw`SELECT id FROM customers WHERE id = ${profileId} FOR UPDATE`;
        const customer = await tx.customer.findUnique({ where: { id: profileId }, select: {
          userId: true, userAccounts: { where: { active: true }, select: { id: true }, take: 1 },
        } });
        if (!customer) throw new NotFoundException('Không tìm thấy hồ sơ khách hàng.');
        if (customer.userId || customer.userAccounts.length) {
          throw new ConflictException({ code: 'PROFILE_ALREADY_LINKED', message: 'Hồ sơ khách hàng đã liên kết tài khoản.' });
        }
        const user = await tx.user.create({
          data: { ...data, customerAccounts: { create: { customerId: profileId } } }, select: { id: true },
        });
        return { user, summary: { roleCode, customerId: profileId } };
      }

      await tx.$queryRaw`SELECT id FROM drivers WHERE id = ${profileId} FOR UPDATE`;
      const driver = await tx.driver.findUnique({ where: { id: profileId }, select: { homeBranchId: true, userId: true, employeeId: true } });
      if (!driver) throw new NotFoundException('Không tìm thấy hồ sơ tài xế.');
      if (driver.userId) throw new ConflictException({ code: 'PROFILE_ALREADY_LINKED', message: 'Hồ sơ tài xế đã liên kết tài khoản.' });
      const branchId = driver.homeBranchId;
      const branches = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM branches WHERE id=${branchId} AND active=true FOR SHARE`;
      if (!branches.length) throw new ConflictException({ code: 'BRANCH_UNAVAILABLE', message: 'Chi nhánh tài xế đã ngừng hoạt động.' });
      const roles = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM roles WHERE code='DRIVER' AND active=true FOR SHARE`;
      const role = roles[0] && await tx.accessRole.findFirst({ where: { id: roles[0].id,
        AND: DRIVER_PERMISSIONS.map(code => ({ permissions: { some: { permission: { code } } } })),
      }, select: { id: true } });
      if (!role) throw new ConflictException({ code: 'ROLE_UNAVAILABLE', message: 'Vai trò DRIVER thiếu cấu hình quyền.' });
      const user = await tx.user.create({
        data: { ...data, roleScopes: { create: { roleId: role.id, scopeType: 'BRANCH', branchId } } }, select: { id: true },
      });
      if (driver.employeeId) {
        const employee = await tx.employee.updateMany({
          where: { id: driver.employeeId, userId: null, branchId, employmentStatus: 'ACTIVE' },
          data: { userId: user.id, version: { increment: 1 } },
        });
        if (!employee.count) throw new ConflictException({ code: 'EMPLOYEE_LINK_CONFLICT', message: 'Hồ sơ nhân viên đã liên kết tài khoản hoặc không hợp lệ.' });
      }
      await tx.driver.update({ where: { id: profileId }, data: { userId: user.id } });
      return { user, summary: { roleCode, driverId: profileId, branchIds: [branchId] } };
    });
  }

  private async createAccount(
    dto: CreateUserDto | ProvisionMobileAccountDto, actorId: string, idempotencyKey: string,
    branchIds: string[], locationId: string | null,
    write: (tx: Prisma.TransactionClient, passwordHash: string) => Promise<{
      user: { id: string };
      summary: Prisma.InputJsonObject;
    }>,
  ) {
    if (!/^[a-zA-Z0-9_-]{16,100}$/.test(idempotencyKey)) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Cần Idempotency-Key từ 16 đến 100 ký tự' });
    const password = await bcrypt.hash(dto.password, 12);
    // Keep credentials out of the command log and preserve the digest used by existing Web clients.
    const requestHash = createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET'))
      .update(JSON.stringify([dto.username, dto.fullName, dto.password, dto.roleCode, branchIds, 'profileId' in dto ? dto.profileId : dto.employeeId ?? null, locationId])).digest('hex');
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
        const { user, summary } = await write(tx, password);
        const account = await tx.user.findUniqueOrThrow({ where: { id: user.id }, select: userSelect });
        await tx.auditLog.create({ data: { entityType: 'User', entityId: user.id, action: 'ACCOUNT_CREATED', performedBy: actorId, actorUserId: actorId, changeSummary: summary } });
        await tx.processedCommand.create({ data: { actorUserId: actorId, commandType: 'CREATE_ACCOUNT', idempotencyKey, requestHash, status: 'COMPLETED', result: { id: user.id } } });
        return account;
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
