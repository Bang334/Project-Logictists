import { Role } from '@prisma/client';
import { ForbiddenException, BadRequestException } from '@nestjs/common';
import { resolveBranchScope, resolveLocationScope, assertLocationAccess } from '../../src/auth/branch-scope';
import { branchFilter, Principal } from '../../src/auth/access';
const principal = (grants: Principal['grants']): Principal => ({ id: 'u', username: 'u', fullName: 'U', sessionId: 's', grants });
const dispatcher = principal([{ role: 'TRANSPORT_DISPATCHER', scopeType: 'BRANCH', branchId: 'branch-sgn', permissions: ['trips.plan'] }]);
const admin = principal([{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['trips.plan'] }]);
describe('resolveBranchScope with authoritative grants', () => {
  it('cho phép admin chọn chi nhánh khác', () => {
    expect(resolveBranchScope(admin, 'branch-hn')).toBe('branch-hn');
  });
  it('từ chối quyền điều phối cũ kể cả tại chi nhánh từng được cấp', () => {
    expect(() => resolveBranchScope(dispatcher)).toThrow(ForbiddenException);
    expect(() => resolveBranchScope(dispatcher, 'branch-hn')).toThrow(ForbiddenException);
  });
  it('từ chối tài khoản thiếu scope, không mặc định toàn công ty', () => {
    expect(() => resolveBranchScope(principal([]))).toThrow(ForbiddenException);
  });
  it('đọc toàn công ty và yêu cầu Admin chọn chi nhánh khi lập chuyến theo chi nhánh', () => {
    expect(branchFilter(admin, 'trips.plan')).toEqual({});
    expect(resolveBranchScope(admin, 'branch-hn')).toBe('branch-hn');
    expect(() => resolveBranchScope(admin)).toThrow(BadRequestException);
  });
  it('từ chối truy cập ngoài chi nhánh Admin đang chọn', () => {
    const user = { ...admin, selectedBranchId: 'branch-sgn' };
    expect(() => resolveBranchScope(user, 'branch-hn')).toThrow(ForbiddenException);
  });
});

describe('resolveLocationScope', () => {
  it('cho phép admin chọn một địa điểm bất kỳ trong chuỗi', () => {
    expect(
      resolveLocationScope(
        { role: Role.ADMIN, locationId: 'LOC-STORE-D1' },
        'LOC-PKP-D10-KING',
      ),
    ).toBe('LOC-PKP-D10-KING');
  });

  it('giữ nhân viên (STAFF) trong địa điểm được gán', () => {
    expect(
      resolveLocationScope({ role: Role.STAFF, locationId: 'LOC-STORE-D1' }),
    ).toBe('LOC-STORE-D1');
    expect(() =>
      resolveLocationScope(
        { role: Role.STAFF, locationId: 'LOC-STORE-D1' },
        'LOC-STORE-D7',
      ),
    ).toThrow(ForbiddenException);
  });

  it('từ chối tài khoản nhân viên chưa được gán địa điểm làm việc', () => {
    expect(() =>
      resolveLocationScope({ role: Role.STAFF, locationId: null }),
    ).toThrow('Tài khoản chưa được gán địa điểm làm việc');
  });
});

describe('assertLocationAccess', () => {
  it('cho phép ADMIN truy cập tài nguyên ở mọi địa điểm', () => {
    expect(() =>
      assertLocationAccess(
        { role: Role.ADMIN, locationId: null },
        'LOC-STORE-D7',
      ),
    ).not.toThrow();
  });

  it('từ chối STAFF truy cập tài nguyên ngoài địa điểm được gán', () => {
    expect(() =>
      assertLocationAccess(
        { role: Role.STAFF, locationId: 'LOC-STORE-D1' },
        'LOC-STORE-D7',
      ),
    ).toThrow(ForbiddenException);
  });
});
