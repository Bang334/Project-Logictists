import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as geography from './hub-geography-data.json';

export function provinceRegion(province: string) {
  const code = province.trim().toUpperCase();
  const match = Object.entries(geography).find(([, value]) => value.provinces.includes(code));
  if (!match) throw new BadRequestException({ code: 'HUB_PROVINCE_UNKNOWN', message: 'Mã tỉnh không thuộc danh mục nội bộ đã cấu hình.' });
  return { provinceCode: code, regionCode: match[0], branchCode: match[1].branchCode };
}

export async function assertProvinceBranch(tx: Prisma.TransactionClient, province: string, branchId: string | null) {
  const expected = provinceRegion(province);
  if (branchId) await tx.$queryRaw`SELECT id FROM branches WHERE id=${branchId} FOR SHARE`;
  const branch = branchId ? await tx.branch.findUnique({ where: { id: branchId }, include: { region: true } }) : null;
  if (!branch?.active || !branch.region?.active || branch.code !== expected.branchCode || branch.region.code !== expected.regionCode) {
    throw new ConflictException({ code: 'HUB_PROVINCE_BRANCH_MISMATCH', message: `Tỉnh ${expected.provinceCode} phải thuộc ${expected.branchCode} (${expected.regionCode}).` });
  }
  return { ...expected, branch };
}
