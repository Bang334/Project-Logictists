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
Object.defineProperty(exports, "__esModule", { value: true });
exports.AuthService = void 0;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const jwt_1 = require("@nestjs/jwt");
const bcrypt = require("bcryptjs");
const crypto_1 = require("crypto");
const prisma_service_1 = require("../prisma/prisma.service");
const auth_config_1 = require("./auth.config");
let AuthService = class AuthService {
    constructor(prisma, jwt, config) {
        this.prisma = prisma;
        this.jwt = jwt;
        this.dummyHash = bcrypt.hashSync('timing-only-not-an-account', 12);
        this.settings = (0, auth_config_1.authConfig)(config);
    }
    async login(dto, ip) {
        await this.limitLogin(dto.username, ip);
        const user = await this.prisma.user.findUnique({ where: { username: dto.username } });
        const valid = await bcrypt.compare(dto.password, user?.password ?? this.dummyHash);
        if (!user || !valid)
            throw new common_1.UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Sai tên đăng nhập hoặc mật khẩu' });
        const expiresAt = new Date(Date.now() + this.settings.ttl * 1000);
        const { session, grants } = await this.prisma.$transaction(async (tx) => {
            const rows = await tx.$queryRaw `SELECT active FROM users WHERE id = ${user.id} FOR UPDATE`;
            if (!rows[0]?.active)
                throw new common_1.UnauthorizedException({ code: 'ACCOUNT_DISABLED', message: 'Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên' });
            const grants = await this.loadGrants(user.id, tx);
            if (!grants.length && !['STAFF', 'CUSTOMER'].includes(user.role))
                throw new common_1.ForbiddenException({ code: 'NO_SCOPE', message: 'Tài khoản chưa có phạm vi hoạt động được cấp' });
            return { grants, session: await tx.authSession.create({ data: { userId: user.id, expiresAt } }) };
        });
        const accessToken = this.jwt.sign({ sub: user.id, sid: session.id }, { expiresIn: this.settings.ttl });
        return { accessToken, expiresAt: expiresAt.toISOString(), user: await this.profile({ id: user.id, username: user.username, fullName: user.fullName, sessionId: session.id, grants, role: user.role, branchId: user.branchId, locationId: user.locationId, phone: user.phone, email: user.email }) };
    }
    async limitLogin(username, ip) {
        const keys = [`account:${username}`, `ip:${ip}`].map(value => (0, crypto_1.createHmac)('sha256', this.settings.secret).update(value).digest('hex'));
        const counts = await this.prisma.$transaction(async (tx) => {
            const result = [];
            for (const key of keys) {
                const rows = await tx.$queryRaw `
          INSERT INTO auth_login_limits (key, attempts, "expiresAt")
          VALUES (${key}, 1, now() + ${this.settings.window} * interval '1 second')
          ON CONFLICT (key) DO UPDATE SET
            attempts = CASE WHEN auth_login_limits."expiresAt" <= now() THEN 1 ELSE auth_login_limits.attempts + 1 END,
            "expiresAt" = CASE WHEN auth_login_limits."expiresAt" <= now() THEN now() + ${this.settings.window} * interval '1 second' ELSE auth_login_limits."expiresAt" END
          RETURNING attempts`;
                result.push(rows[0].attempts);
            }
            await tx.authLoginLimit.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - this.settings.window * 1000) } } });
            return result;
        });
        if (counts[0] > this.settings.limit || counts[1] > this.settings.ipLimit)
            throw new common_1.HttpException({ code: 'LOGIN_RATE_LIMITED', message: 'Quá nhiều lần thử đăng nhập. Vui lòng thử lại sau cửa sổ giới hạn', retryAfterSeconds: this.settings.window }, 429);
    }
    async loadGrants(userId, db = this.prisma) {
        const scopes = await db.userRoleScope.findMany({
            where: { userId, active: true, role: { active: true }, OR: [{ scopeType: 'COMPANY', branchId: null }, { scopeType: 'BRANCH', branch: { active: true } }] },
            include: { role: { include: { permissions: { include: { permission: true } } } } },
        });
        const driver = scopes.some(s => s.role.code === 'DRIVER') ? await db.driver.findUnique({ where: { userId }, select: { homeBranchId: true } }) : null;
        return scopes.filter(s => (s.role.code === 'ADMIN' && s.scopeType === 'COMPANY' && s.branchId === null) || (s.role.code === 'DISPATCHER' && s.scopeType === 'BRANCH' && !!s.branchId) || (s.role.code === 'DRIVER' && s.scopeType === 'BRANCH' && !!driver && s.branchId === driver.homeBranchId))
            .map(s => ({ role: s.role.code, scopeType: s.scopeType, branchId: s.branchId, permissions: s.role.permissions.map(p => p.permission.code) }));
    }
    async authenticatePayload(payload, db = this.prisma) {
        if (!payload || typeof payload !== 'object' || !('sub' in payload) || typeof payload.sub !== 'string' || !('sid' in payload) || typeof payload.sid !== 'string')
            throw new common_1.UnauthorizedException({ code: 'SESSION_INVALID', message: 'Phiên không hợp lệ' });
        const session = await db.authSession.findUnique({ where: { id: payload.sid }, include: { user: true } });
        const now = Date.now();
        if (!session || session.userId !== payload.sub || session.revokedAt || session.expiresAt.getTime() <= now)
            throw new common_1.UnauthorizedException({ code: 'SESSION_INVALID', message: 'Phiên đã hết hạn hoặc đã đăng xuất' });
        if (!session.user.active)
            throw new common_1.UnauthorizedException({ code: 'ACCOUNT_DISABLED', message: 'Tài khoản đã bị khóa' });
        if (db === this.prisma && session.expiresAt.getTime() - now < (this.settings.ttl * 1000) / 2) {
            await this.prisma.authSession
                .updateMany({
                where: { id: session.id, revokedAt: null },
                data: { expiresAt: new Date(now + this.settings.ttl * 1000) },
            })
                .catch(() => undefined);
        }
        return { id: session.userId, username: session.user.username, fullName: session.user.fullName, sessionId: session.id, role: session.user.role, branchId: session.user.branchId, locationId: session.user.locationId, phone: session.user.phone, email: session.user.email, grants: await this.loadGrants(session.userId, db) };
    }
    async refreshSession(user) {
        const expiresAt = new Date(Date.now() + this.settings.ttl * 1000);
        const updated = await this.prisma.authSession.updateMany({
            where: { id: user.sessionId, userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
            data: { expiresAt },
        });
        if (updated.count === 0) {
            throw new common_1.UnauthorizedException({ code: 'SESSION_INVALID', message: 'Phiên đã hết hạn hoặc đã đăng xuất' });
        }
        const accessToken = this.jwt.sign({ sub: user.id, sid: user.sessionId }, { expiresIn: this.settings.ttl });
        return { accessToken, expiresAt: expiresAt.toISOString(), user: await this.profile(user) };
    }
    async authenticateToken(token, db = this.prisma) {
        let payload;
        try {
            payload = this.jwt.verify(token);
        }
        catch {
            throw new common_1.UnauthorizedException('Phiên không hợp lệ hoặc hết hạn');
        }
        return this.authenticatePayload(payload, db);
    }
    async profile(user) {
        const company = user.grants.some(g => g.role === 'ADMIN' && g.scopeType === 'COMPANY');
        const branches = await this.prisma.branch.findMany({ where: { active: true, ...(company ? {} : { id: { in: user.grants.flatMap(g => g.branchId ? [g.branchId] : []) } }) }, select: { id: true, code: true, name: true }, orderBy: { code: 'asc' } });
        return { id: user.id, username: user.username, fullName: user.fullName, role: user.role, branchId: user.branchId, locationId: user.locationId, phone: user.phone, email: user.email, grants: user.grants, branches, companyScope: company, permissions: [...new Set(user.grants.flatMap(g => g.permissions))] };
    }
    async principalForWorker(userId) {
        const user = await this.prisma.user.findUnique({ where: { id: userId } });
        if (!user?.active)
            throw new common_1.ForbiddenException('Worker account is inactive');
        return { id: user.id, username: user.username, fullName: user.fullName, sessionId: '', role: user.role, branchId: user.branchId, locationId: user.locationId, grants: await this.loadGrants(user.id) };
    }
    async logout(user) {
        await this.prisma.authSession.updateMany({ where: { id: user.sessionId, userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
        return { loggedOut: true };
    }
};
exports.AuthService = AuthService;
exports.AuthService = AuthService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService, jwt_1.JwtService, config_1.ConfigService])
], AuthService);
//# sourceMappingURL=auth.service.js.map