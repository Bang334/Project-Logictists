import { isTransientDbError, PrismaService } from '../../src/prisma/prisma.service';

describe('PrismaService transient disconnect resilience', () => {
  it('recognizes transient Prisma connection errors and ignores domain errors', () => {
    expect(isTransientDbError({ code: 'P1017', message: 'Server has closed the connection.' })).toBe(true);
    expect(isTransientDbError({ code: 'P1001', message: "Can't reach database server" })).toBe(true);
    expect(isTransientDbError({ code: 'P2024', message: 'Timed out fetching a new connection from the connection pool.' })).toBe(false);
    expect(isTransientDbError(new Error('Server has closed the connection.'))).toBe(true);
    expect(isTransientDbError({ code: 'P2024', message: 'Timed out fetching a new connection from the connection pool' })).toBe(false);
    expect(isTransientDbError({ code: 'P2002', message: 'Unique constraint failed' })).toBe(false);
    expect(isTransientDbError(new Error('Validation failed'))).toBe(false);
  });

  it('retries transient read errors outside transactions and never retries writes or in-tx calls', async () => {
    const prisma = new PrismaService();
    const useSpy = (prisma as unknown as {
      _engine?: unknown;
      $use: (fn: (params: any, next: (p: any) => Promise<any>) => Promise<any>) => void;
    });

    // Extract registered middleware by re-registering via spy on a fresh instance
    const middlewares: Array<(params: any, next: (p: any) => Promise<any>) => Promise<any>> = [];
    const origUse = PrismaService.prototype.$use;
    PrismaService.prototype.$use = function (fn: any) {
      middlewares.push(fn);
    };
    try {
      new PrismaService();
    } finally {
      PrismaService.prototype.$use = origUse;
    }

    expect(middlewares).toHaveLength(1);
    const middleware = middlewares[0];

    let readAttempts = 0;
    const ok = await middleware(
      { model: 'Order', action: 'findMany', runInTransaction: false },
      async () => {
        readAttempts += 1;
        if (readAttempts < 3) {
          throw Object.assign(new Error('Server has closed the connection.'), { code: 'P1017' });
        }
        return ['ok'];
      },
    );
    expect(ok).toEqual(['ok']);
    expect(readAttempts).toBe(3);

    const poolTimeout = Object.assign(new Error('Timed out fetching a new connection from the connection pool.'), { code: 'P2024' });
    const saturatedRead = jest.fn().mockRejectedValue(poolTimeout);
    await expect(middleware({ model: 'Order', action: 'findMany', runInTransaction: false }, saturatedRead))
      .rejects.toBe(poolTimeout);
    expect(saturatedRead).toHaveBeenCalledTimes(1);

    let writeAttempts = 0;
    await expect(
      middleware(
        { model: 'Order', action: 'create', runInTransaction: false },
        async () => {
          writeAttempts += 1;
          throw Object.assign(new Error('Server has closed the connection.'), { code: 'P1017' });
        },
      ),
    ).rejects.toThrow('Server has closed the connection.');
    expect(writeAttempts).toBe(1);

    let txReadAttempts = 0;
    await expect(
      middleware(
        { model: 'Order', action: 'findFirst', runInTransaction: true },
        async () => {
          txReadAttempts += 1;
          throw Object.assign(new Error('Server has closed the connection.'), { code: 'P1017' });
        },
      ),
    ).rejects.toThrow('Server has closed the connection.');
    expect(txReadAttempts).toBe(1);

    await prisma.$disconnect().catch(() => undefined);
    void useSpy;
  });
});
