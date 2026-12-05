import { Prisma } from '@prisma/client';
import { assertProvinceBranch, provinceRegion } from './hub-geography';
import * as geography from './hub-geography-data.json';

describe('province and branch contract', () => {
  it('normalizes internal codes and maps every province to exactly one approved branch', () => {
    const codes = Object.values(geography).flatMap(v => v.provinces);
    expect(new Set(codes).size).toBe(codes.length);
    expect(provinceRegion(' ld ')).toEqual({ provinceCode: 'LD', regionCode: 'CENTRAL', branchCode: 'BRANCH-DAD' });
    for (const [regionCode, value] of Object.entries(geography)) for (const code of value.provinces) expect(provinceRegion(code)).toEqual({ provinceCode: code, regionCode, branchCode: value.branchCode });
    expect(() => provinceRegion('UNKNOWN')).toThrow();
  });
  it('locks the owning branch and rejects inactive, unconfigured or geographically wrong ownership', async () => {
    const branch = { code: 'BRANCH-DAD', active: true, region: { code: 'CENTRAL', active: true } };
    const tx = { $queryRaw: jest.fn(), branch: { findUnique: jest.fn().mockResolvedValue(branch) } };
    const db = tx as unknown as Prisma.TransactionClient;
    expect((await assertProvinceBranch(db, 'LD', 'dad')).branch.code).toBe('BRANCH-DAD');
    expect(tx.$queryRaw).toHaveBeenCalled();
    await expect(assertProvinceBranch(db, 'SG', 'dad')).rejects.toMatchObject({ status: 409 });
    branch.active = false;
    await expect(assertProvinceBranch(db, 'LD', 'dad')).rejects.toMatchObject({ status: 409 });
    branch.active = true; branch.region.active = false;
    await expect(assertProvinceBranch(db, 'LD', 'dad')).rejects.toMatchObject({ status: 409 });
    await expect(assertProvinceBranch(db, 'LD', null)).rejects.toMatchObject({ status: 409 });
  });
});
