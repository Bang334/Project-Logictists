import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { validate } from 'class-validator';
import { AuthService } from './auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { DemoLoginDto } from './demo-login.dto';

describe('demo authentication', () => {
  let service: AuthService;
  let enabled: string;
  const findUser = jest.fn();
  const scopes = jest.fn();
  const create = jest.fn();
  const tx = {
    $queryRaw: jest.fn(async (sql: TemplateStringsArray) => sql.join('').includes('RETURNING attempts')
      ? [{ attempts: 1 }] : [{ active: true, password: 'stored-hash', role: 'ADMIN' }]),
    $executeRaw: jest.fn().mockResolvedValue(0),
    userRoleScope: { findMany: scopes },
    authSession: { create },
  };
  beforeEach(async () => {
    jest.clearAllMocks(); enabled = 'true';
    findUser.mockResolvedValue({ id: 'admin-id', username: 'admin', password: 'stored-hash', role: 'ADMIN', active: true });
    scopes.mockResolvedValue([{ scopeType: 'COMPANY', branchId: null, role: { code: 'ADMIN', permissions: [] } }]);
    create.mockResolvedValue({ id: 'session-id' });
    const module = await Test.createTestingModule({ providers: [AuthService,
      { provide: PrismaService, useValue: { user: { findUnique: findUser }, userRoleScope: { findMany: scopes },
        branch: { findMany: jest.fn().mockResolvedValue([]) }, $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } },
      { provide: JwtService, useValue: { sign: jest.fn().mockReturnValue('signed-session-token') } },
      { provide: ConfigService, useValue: { get: (key: string) => key === 'JWT_SECRET' ? 'x'.repeat(32) : key === 'TMS_DEMO_LOGIN_ENABLED' ? enabled : undefined } },
    ] }).compile();
    service = module.get(AuthService);
  });
  it('defaults to disabled and never creates a session when disabled', async () => {
    enabled = '';
    expect(await service.demoAccounts()).toEqual([]);
    await expect(service.loginDemo('ADMIN', '127.0.0.1')).rejects.toThrow('Đăng nhập demo đang tắt');
    expect(findUser).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
  });
  it('uses the fixed account mapping and persists a normal authenticated session', async () => {
    const result = await service.loginDemo('ADMIN', '127.0.0.1');
    expect(findUser).toHaveBeenCalledWith({ where: { username: 'admin' } });
    expect(create).toHaveBeenCalledWith({ data: { userId: 'admin-id', expiresAt: expect.any(Date) } });
    expect(result.accessToken).toBe('signed-session-token');
    expect(result.user.grants[0].role).toBe('ADMIN');
  });
  it('rejects revoked or mismatching roles without creating a session', async () => {
    scopes.mockResolvedValue([]);
    await expect(service.loginDemo('ADMIN', '127.0.0.1')).rejects.toThrow();
    scopes.mockResolvedValue([{ scopeType: 'BRANCH', branchId: 'branch', role: { code: 'TRANSPORT_DISPATCHER', permissions: [] } }]);
    await expect(service.loginDemo('ADMIN', '127.0.0.1')).rejects.toThrow('Tài khoản không có vai trò');
    expect(create).not.toHaveBeenCalled();
  });
  it('checks the account status again while holding the user lock', async () => {
    tx.$queryRaw.mockImplementation(async sql => sql.join('').includes('RETURNING attempts') ? [{ attempts: 1 }] : [{ active: false, password: 'stored-hash', role: 'ADMIN' }]);
    await expect(service.loginDemo('ADMIN', '127.0.0.1')).rejects.toThrow('Tài khoản đã bị khóa');
    expect(create).not.toHaveBeenCalled();
    tx.$queryRaw.mockImplementation(async sql => sql.join('').includes('RETURNING attempts') ? [{ attempts: 1 }] : [{ active: true, password: 'stored-hash', role: 'ADMIN' }]);
  });
  it('rejects arbitrary demo roles at the DTO boundary', async () => {
    const dto = new DemoLoginDto();
    Object.assign(dto, { role: '__proto__' });
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it('authenticates session and roleScopes in a single query without calling loadGrants again', async () => {
    const findSession = jest.fn().mockResolvedValue({
      id: 'sid-1',
      userId: 'u-1',
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: 'u-1',
        username: 'admin',
        fullName: 'Admin',
        active: true,
        role: 'ADMIN',
        branchId: null,
        locationId: null,
        phone: null,
        email: null,
        driver: null,
        roleScopes: [
          {
            scopeType: 'COMPANY',
            branchId: null,
            locationId: null,
            role: { code: 'ADMIN', permissions: [{ permission: { code: 'trips.plan' } }] },
            location: null,
          },
        ],
      },
    });
    const singleQueryDb = {
      authSession: { findUnique: findSession },
      userRoleScope: { findMany: scopes },
    };

    const principal = await service.authenticatePayload(
      { sub: 'u-1', sid: 'sid-1' },
      singleQueryDb as never,
    );

    expect(findSession).toHaveBeenCalledTimes(1);
    expect(scopes).not.toHaveBeenCalled();
    expect(principal.grants[0]).toMatchObject({ role: 'ADMIN', permissions: ['trips.plan'] });
  });
});
