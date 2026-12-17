import { BadRequestException, ConflictException, ServiceUnavailableException, ForbiddenException, HttpException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { RegisterCustomerDto } from './register-customer.dto';
import { createHmac, randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { authConfig } from './auth.config';
import { AccessGrant, Principal, TRIP_SCHEDULE_PUBLISH, activeLoginScope, grantAllows, isWarehouseGrant } from './access';
import { LoginDto } from './login.dto';
import { Prisma, User } from '@prisma/client';
import { DEMO_ACCOUNTS, DemoRole } from './demo-login.dto';
import { ChangePasswordDto } from './change-password.dto';
import { customerAccountFilter } from './customer-access';

type RawScopeRow = {
  scopeType: 'COMPANY' | 'BRANCH' | 'LOCATION';
  branchId: string | null;
  locationId: string | null;
  role: {
    code: string;
    permissions: Array<{ permission: { code: string } }>;
  };
  location: { managingBranchId: string | null } | null;
  user?: { driver: { homeBranchId: string } | null } | null;
};

@Injectable()
export class AuthService {
  private readonly settings;
  private readonly dummyHash = bcrypt.hashSync('timing-only-not-an-account', 12);
  constructor(private readonly prisma: PrismaService, private readonly jwt: JwtService, private readonly config: ConfigService) {
    this.settings = authConfig(config);
  }
  async registerCustomer(dto: RegisterCustomerDto, ip: string, key?: string) {
    if (!key || !/^[a-zA-Z0-9_-]{16,100}$/.test(key)) {
      throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Thiếu hoặc sai Idempotency-Key.' });
    }
    await this.limitLogin(dto.username, ip, 'register');
    const { username, fullName, phone } = dto;
    const password = await bcrypt.hash(dto.password, 12);
    const commandType = 'SHOP_REGISTER';
    const requestHash = createHmac('sha256', this.settings.secret)
      .update(JSON.stringify([commandType, username, fullName, phone, dto.password])).digest('hex');
    const result = { username, loginRequired: true };
    try {
      return await this.prisma.$transaction(async tx => {
        // Registration has no authenticated actor yet. Serialize retries across all new users.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(4217, hashtext(${key}))`;
        const prior = await tx.processedCommand.findFirst({ where: { commandType, idempotencyKey: key },
          select: { requestHash: true } });
        if (prior) {
          if (prior.requestHash !== requestHash) throw new ConflictException({
            code: 'IDEMPOTENCY_CONFLICT', message: 'Yêu cầu đăng ký đã được dùng cho nội dung khác.',
          });
          return result;
        }
        const branches = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM branches WHERE active ORDER BY id FOR SHARE`;
        if (!branches.length) throw new ServiceUnavailableException({ code: 'NO_ACTIVE_BRANCH', message: 'Chưa có chi nhánh phục vụ.' });
        const user = await tx.user.create({ data: { username, fullName, password, phone, role: 'CUSTOMER' }, select: { id: true } });
        // Contact data is not proof of ownership. Never attach a pre-existing customer by phone.
        const customer = await tx.customer.create({ data: {
          code: 'SHOP-' + randomUUID(), name: fullName, phone,
          userAccounts: { create: { userId: user.id } },
          branches: { createMany: { data: branches.map(({ id }) => ({ branchId: id })) } },
        }, select: { id: true } });
        await tx.auditLog.create({ data: { entityType: 'User', entityId: user.id, action: 'ACCOUNT_CREATED',
          performedBy: user.id, actorUserId: user.id, changeSummary: { source: commandType, customerId: customer.id } } });
        await tx.processedCommand.create({ data: { actorUserId: user.id, commandType,
          idempotencyKey: key, requestHash, status: 'COMPLETED', result } });
        return result;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' &&
        Array.isArray(error.meta?.target) && error.meta.target.includes('username')) {
        throw new ConflictException({ code: 'USERNAME_EXISTS', message: 'Tên đăng nhập đã tồn tại.' });
      }
      throw error;
    }
  }
  async login(dto: LoginDto, ip: string) {
    await this.limitLogin(dto.username, ip);
    const user = await this.prisma.user.findUnique({ where: { username: dto.username } });
    const valid = await bcrypt.compare(dto.password, user?.password ?? this.dummyHash);
    if (!user || !valid) throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Sai tên đăng nhập hoặc mật khẩu' });
    return this.createSession(user);
  }
  async demoAccounts() {
    if (this.config.get<string>('TMS_DEMO_LOGIN_ENABLED') !== 'true') return [];
    const entries = await Promise.all(
      (Object.keys(DEMO_ACCOUNTS) as DemoRole[]).map(async (role) => {
        const user = await this.prisma.user.findUnique({ where: { username: DEMO_ACCOUNTS[role] } });
        if (!user?.active) return null;
        const grants = await this.loadGrants(user.id);
        return grants.some((grant) => grant.role === role)
          ? { role, username: user.username }
          : null;
      }),
    );
    return entries.filter((item): item is { role: DemoRole; username: string } => item !== null);
  }
  async loginDemo(role: DemoRole, ip: string) {
    if (this.config.get<string>('TMS_DEMO_LOGIN_ENABLED') !== 'true') {
      throw new ForbiddenException({ code: 'DEMO_LOGIN_DISABLED', message: 'Đăng nhập demo đang tắt.' });
    }
    if (!Object.prototype.hasOwnProperty.call(DEMO_ACCOUNTS, role)) throw new BadRequestException('Vai trò demo không hợp lệ');
    const username = DEMO_ACCOUNTS[role];
    await this.limitLogin(username, ip);
    const user = await this.prisma.user.findUnique({ where: { username } });
    if (!user) throw new ForbiddenException('Tài khoản demo chưa được cấu hình.');
    return this.createSession(user, role);
  }
  private async createSession(user: User, requiredRole?: DemoRole) {
    const expiresAt = new Date(Date.now() + this.settings.ttl * 1000);
    const { session, grants, role } = await this.prisma.$transaction(async tx => {
      const rows = await tx.$queryRaw<Array<Pick<User, 'active' | 'password' | 'role'>>>`SELECT active, password, role FROM users WHERE id = ${user.id} FOR UPDATE`;
      if (!rows[0]?.active) throw new UnauthorizedException({ code: 'ACCOUNT_DISABLED', message: 'Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên' });
      // A password verified before this lock may have been replaced concurrently.
      if (rows[0].password !== user.password) throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Thông tin đăng nhập đã thay đổi. Vui lòng đăng nhập lại' });
      const role = rows[0].role;
      const grants = await this.sessionGrants({ id: user.id, role }, tx);
      if (!grants) throw new ForbiddenException({ code: 'NO_SCOPE', message: 'Tài khoản chưa được cấp vai trò và phạm vi đang áp dụng' });
      if (requiredRole && !grants.some(grant => grant.role === requiredRole)) throw new ForbiddenException('Tài khoản không có vai trò demo được yêu cầu.');
      return { grants, role, session: await tx.authSession.create({ data: { userId: user.id, expiresAt } }) };
    });
    const accessToken = this.jwt.sign({ sub: user.id, sid: session.id }, { expiresIn: this.settings.ttl });
    return { accessToken, expiresAt: expiresAt.toISOString(), user: await this.profile({ id: user.id, username: user.username, fullName: user.fullName, sessionId: session.id, grants, role, branchId: user.branchId, locationId: user.locationId, phone: user.phone, email: user.email }) };
  }
  // Shared counters survive restarts and expire without permanently locking an account.
  private async limitLogin(username: string, ip: string, action: 'login' | 'register' = 'login') {
    const prefix = action === 'register' ? 'register:' : '';
    const keys = [`account:${username}`, `ip:${ip}`].map(value => createHmac('sha256', this.settings.secret).update(prefix + value).digest('hex'));
    const counts = await this.prisma.$transaction(async tx => {
      const result: number[] = [];
      for (const key of keys) {
        const rows = await tx.$queryRaw<Array<{ attempts: number }>>`
          INSERT INTO auth_login_limits (key, attempts, "expiresAt")
          VALUES (${key}, 1, now() + ${this.settings.window} * interval '1 second')
          ON CONFLICT (key) DO UPDATE SET
            attempts = CASE WHEN auth_login_limits."expiresAt" <= now() THEN 1 ELSE auth_login_limits.attempts + 1 END,
            "expiresAt" = CASE WHEN auth_login_limits."expiresAt" <= now() THEN now() + ${this.settings.window} * interval '1 second' ELSE auth_login_limits."expiresAt" END
          RETURNING attempts`;
        result.push(rows[0].attempts);
      }
      // Leave counters locked by other logins alone so cleanup cannot block their refresh.
      await tx.$executeRaw`
        WITH stale AS (
          SELECT key FROM auth_login_limits
          WHERE "expiresAt" < now() - ${this.settings.window} * interval '1 second'
          ORDER BY "expiresAt", key
          LIMIT 100
          FOR UPDATE SKIP LOCKED
        )
        DELETE FROM auth_login_limits AS counters USING stale WHERE counters.key = stale.key`;
      return result;
    });
    if (counts[0] > this.settings.limit || counts[1] > this.settings.ipLimit) throw new HttpException({ code: action === 'register' ? 'REGISTER_RATE_LIMITED' : 'LOGIN_RATE_LIMITED', message: 'Quá nhiều lần thử đăng nhập. Vui lòng thử lại sau cửa sổ giới hạn', retryAfterSeconds: this.settings.window }, 429);
  }
  private mapScopesToGrants(
    scopes: RawScopeRow[],
    driverHomeBranchId?: string | null,
  ): AccessGrant[] {
    return scopes
      .filter((s) => s.scopeType !== 'LOCATION' || s.location?.managingBranchId === s.branchId)
      .filter((s) => {
        const homeBranchId = s.user ? s.user.driver?.homeBranchId : driverHomeBranchId;
        return s.role.code !== 'DRIVER' || homeBranchId === s.branchId;
      })
      .map((s) => {
        const grant: AccessGrant = {
          role: s.role.code,
          scopeType: s.scopeType,
          branchId: s.branchId,
          ...(s.locationId ? { locationId: s.locationId } : {}),
          permissions: s.role.permissions.map((p) => p.permission.code),
        };
        return {
          ...grant,
          permissions: [...new Set([...grant.permissions, TRIP_SCHEDULE_PUBLISH]
            .filter((permission) => grantAllows(grant, permission)))],
        };
      });
  }
  private async loadGrants(userId: string, db: Prisma.TransactionClient = this.prisma): Promise<AccessGrant[]> {
    const scopes = await db.userRoleScope.findMany({
      where: { userId, ...activeLoginScope },
      select: {
        scopeType: true,
        branchId: true,
        locationId: true,
        role: {
          select: {
            code: true,
            permissions: { select: { permission: { select: { code: true } } } },
          },
        },
        location: { select: { managingBranchId: true } },
        user: { select: { driver: { select: { homeBranchId: true } } } },
      },
    });
    return this.mapScopesToGrants(scopes);
  }
  private async sessionGrants(user: Pick<User, 'id' | 'role'>, db: Prisma.TransactionClient): Promise<AccessGrant[] | null> {
    if (user.role === 'CUSTOMER') {
      const binding = await db.customer.findFirst({ where: customerAccountFilter(user.id), select: { id: true } });
      return binding ? [] : null;
    }
    const grants = await this.loadGrants(user.id, db);
    return grants.length ? grants : null;
  }
  async authenticatePayload(payload: unknown, db: Prisma.TransactionClient = this.prisma): Promise<Principal> {
    if (!payload || typeof payload !== 'object' || !('sub' in payload) || typeof payload.sub !== 'string' || !('sid' in payload) || typeof payload.sid !== 'string') throw new UnauthorizedException({ code: 'SESSION_INVALID', message: 'Phiên không hợp lệ' });
    const session = await db.authSession.findUnique({
      where: { id: payload.sid },
      select: {
        id: true,
        userId: true,
        revokedAt: true,
        expiresAt: true,
        user: {
          select: {
            id: true,
            username: true,
            fullName: true,
            active: true,
            role: true,
            branchId: true,
            locationId: true,
            phone: true,
            email: true,
            driver: { select: { homeBranchId: true } },
            roleScopes: {
              where: activeLoginScope,
              select: {
                scopeType: true,
                branchId: true,
                locationId: true,
                role: {
                  select: {
                    code: true,
                    permissions: { select: { permission: { select: { code: true } } } },
                  },
                },
                location: { select: { managingBranchId: true } },
              },
            },
          },
        },
      },
    });
    const now = Date.now();
    if (!session || session.userId !== payload.sub || session.revokedAt || session.expiresAt.getTime() <= now) throw new UnauthorizedException({ code: 'SESSION_INVALID', message: 'Phiên đã hết hạn hoặc đã đăng xuất' });
    if (!session.user.active) throw new UnauthorizedException({ code: 'ACCOUNT_DISABLED', message: 'Tài khoản đã bị khóa' });
    const sessionWithScopes = session.user as typeof session.user & {
      roleScopes?: RawScopeRow[];
      driver?: { homeBranchId: string } | null;
    };
    const grants = session.user.role !== 'CUSTOMER' && Array.isArray(sessionWithScopes.roleScopes)
      ? (() => {
          const mapped = this.mapScopesToGrants(sessionWithScopes.roleScopes, sessionWithScopes.driver?.homeBranchId);
          return mapped.length ? mapped : null;
        })()
      : await this.sessionGrants(session.user, db);
    if (!grants) throw new UnauthorizedException({ code: 'NO_SCOPE', message: 'Tài khoản chưa được cấp vai trò và phạm vi đang áp dụng' });
    return { id: session.userId, username: session.user.username, fullName: session.user.fullName, sessionId: session.id, role: session.user.role, branchId: session.user.branchId, locationId: session.user.locationId, phone: session.user.phone, email: session.user.email, grants };
  }
  async refreshSession(user: Principal) {
    const expiresAt = new Date(Date.now() + this.settings.ttl * 1000);
    const updated = await this.prisma.authSession.updateMany({
      where: { id: user.sessionId, userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
      data: { expiresAt },
    });
    if (updated.count === 0) {
      throw new UnauthorizedException({ code: 'SESSION_INVALID', message: 'Phiên đã hết hạn hoặc đã đăng xuất' });
    }
    const accessToken = this.jwt.sign({ sub: user.id, sid: user.sessionId }, { expiresIn: this.settings.ttl });
    return { accessToken, expiresAt: expiresAt.toISOString(), user: await this.profile(user) };
  }
  async authenticateToken(token: string, db: Prisma.TransactionClient = this.prisma) {
    let payload: unknown;
    try { payload = this.jwt.verify(token); } catch { throw new UnauthorizedException('Phiên không hợp lệ hoặc hết hạn'); }
    return this.authenticatePayload(payload, db);
  }
  async profile(user: Principal) {
    const company = user.grants.some(g => g.role === 'ADMIN' && g.scopeType === 'COMPANY');
    const [branches, customers] = await Promise.all([
      this.prisma.branch.findMany({ where: { active: true, ...(company ? {} : { id: { in: user.grants.flatMap(g => g.branchId ? [g.branchId] : []) } }) }, select: { id: true, code: true, name: true }, orderBy: { code: 'asc' } }),
      user.role === 'CUSTOMER' ? this.prisma.customer.findMany({
        where: customerAccountFilter(user.id),
        select: { id: true, code: true, name: true },
        orderBy: { code: 'asc' },
      }) : [],
    ]);
    return { id: user.id, username: user.username, fullName: user.fullName, role: user.role, branchId: user.branchId, locationId: user.locationId, phone: user.phone, email: user.email, grants: user.grants, branches, customers, warehouseIds: user.grants.filter(isWarehouseGrant).map(g => g.locationId), companyScope: company, permissions: [...new Set(user.grants.flatMap(g => g.permissions))] };
  }
  async principalForWorker(userId: string): Promise<Principal> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.active) throw new ForbiddenException('Worker account is inactive');
    return { id: user.id, username: user.username, fullName: user.fullName, sessionId: '', role: user.role, branchId: user.branchId, locationId: user.locationId, grants: await this.loadGrants(user.id) };
  }
  async logout(user: Principal) {
    await this.prisma.authSession.updateMany({ where: { id: user.sessionId, userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    return { loggedOut: true };
  }

  async changePassword(user: Principal, dto: ChangePasswordDto) {
    const password = await bcrypt.hash(dto.newPassword, 12);
    await this.prisma.$transaction(async tx => {
      const rows = await tx.$queryRaw<Array<{ active: boolean; password: string }>>`SELECT active, password FROM users WHERE id = ${user.id} FOR UPDATE`;
      if (!rows[0]?.active) throw new UnauthorizedException({ code: 'ACCOUNT_DISABLED', message: 'Tài khoản không hoạt động' });
      await this.authenticatePayload({ sub: user.id, sid: user.sessionId }, tx);
      if (!await bcrypt.compare(dto.currentPassword, rows[0].password)) throw new ForbiddenException({ code: 'CURRENT_PASSWORD_INVALID', field: 'currentPassword', message: 'Mật khẩu hiện tại không đúng' });
      if (dto.newPassword === dto.currentPassword) throw new BadRequestException({ code: 'PASSWORD_UNCHANGED', field: 'newPassword', message: 'Mật khẩu mới phải khác mật khẩu hiện tại' });
      await tx.user.update({ where: { id: user.id }, data: { password } });
      await tx.authSession.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.auditLog.create({ data: { entityType: 'User', entityId: user.id, action: 'PASSWORD_CHANGED', performedBy: user.id, actorUserId: user.id, changeSummary: { sessionsRevoked: true } } });
    }, { timeout: 15000 });
    return { changed: true, loginRequired: true };
  }
}
