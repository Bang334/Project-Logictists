import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHmac, randomUUID } from 'node:crypto';
import { hash } from 'bcryptjs';
import { DRIVER_PERMISSIONS } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { readDriverPayPolicy } from '../settings/driver-pay-policy';
import { StaffAccountDto, StaffIdentity, StaffProfileQuery } from './staff-account.dto';

const slug = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]/g, '');
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
const roleNames = {
  DRIVER: 'Tài xế',
  WAREHOUSE_OPERATOR: 'Nhân viên kho',
  TRANSPORT_DISPATCHER: 'Điều phối viên vận tải',
  BRANCH_DISPATCH_LEAD: 'Trưởng chi nhánh',
};

function eligible(role: StaffIdentity['roleCode'], branchId?: string): Prisma.EmployeeWhereInput {
  return {
    userId: null,
    employmentStatus: 'ACTIVE',
    branchId,
    branch: { active: true },
    ...(role === 'DRIVER'
      ? { OR: [{ driverProfile: null }, { driverProfile: { is: { userId: null, homeBranchId: branchId } } }] }
      : { driverProfile: null }),
  };
}

@Injectable()
export class StaffAccountsService {
  constructor(
    private readonly db: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async profiles(query: StaffProfileQuery) {
    const text = { contains: query.search?.trim(), mode: 'insensitive' as const };
    const rows = await this.db.employee.findMany({
      where: {
        ...eligible(query.roleCode, query.branchId),
        ...(query.search ? { AND: [{ OR: [{ fullName: text }, { employeeCode: text }] }] } : {}),
      },
      select: {
        id: true,
        employeeCode: true,
        fullName: true,
        branchId: true,
        version: true,
        phone: true,
        citizenId: true,
        driverProfile: { select: { id: true, homeBranchId: true } },
      },
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
      skip: (query.page - 1) * 25,
      take: 26,
    });
    return {
      more: rows.length > 25,
      items: rows
        .slice(0, 25)
        .filter((r) => !r.driverProfile || r.driverProfile.homeBranchId === r.branchId)
        .map(({ phone, citizenId, driverProfile, ...row }) => ({
          ...row,
          hasPhone: !!phone,
          hasCitizenId: !!citizenId,
          driverId: driverProfile?.id ?? null,
        })),
    };
  }

  async preview(dto: StaffIdentity) {
    return this.db.$transaction(async (tx) => ({
      username: await this.username(tx, dto, false),
      hasDefault: !!this.defaultPassword(),
    }));
  }

  private defaultPassword() {
    const value = this.config.get<string>('TMS_STAFF_INITIAL_PASSWORD');
    return value && Buffer.byteLength(value) >= 12 && Buffer.byteLength(value) <= 72 ? value : undefined;
  }

  private async username(tx: Prisma.TransactionClient, dto: StaffIdentity, lock: boolean) {
    const [branch] = await tx.$queryRaw<
      Array<{ name: string; code: string }>
    >`SELECT name,code FROM branches WHERE id=${dto.branchId} AND active FOR SHARE`;
    if (!branch) throw new BadRequestException('Chi nhánh đã ngừng hoạt động.');
    let base: string;
    if (dto.roleCode === 'WAREHOUSE_OPERATOR') {
      if (!dto.locationId) throw new BadRequestException('Chọn kho làm việc.');
      const [loc] = await tx.$queryRaw<
        Array<{ name: string; code: string }>
      >`SELECT name,code FROM locations WHERE id=${dto.locationId} AND "managingBranchId"=${dto.branchId} AND active AND type='CENTRAL_WAREHOUSE' FOR SHARE`;
      if (!loc) throw new BadRequestException('Kho không thuộc chi nhánh hoặc đã ngừng hoạt động.');
      base =
        'nvk_' +
        (slug(loc.name.split(/\s+[-–—]\s+/)[0]).replace(/^kho(chinhanh|kcn|logistics)?/, '') || slug(loc.code));
    } else {
      if (dto.locationId) throw new BadRequestException('Chỉ nhân viên kho được cấp kho.');
      const region = slug(branch.name.split(/\s+[-–—]\s+/)[0]).replace(/^(khovan|chinhanh)/, '') || slug(branch.code);
      base =
        dto.roleCode === 'DRIVER'
          ? 'driver_' + slug(dto.fullName)
          : (dto.roleCode === 'TRANSPORT_DISPATCHER' ? 'dpv_' : 'tcn_') + region;
    }
    if (base.endsWith('_')) throw new BadRequestException('Họ tên không tạo được tên đăng nhập.');
    base = base.slice(0, 85);
    if (lock) await tx.$executeRaw`SELECT pg_advisory_xact_lock(4220, hashtext(${base}))`;
    const taken = new Set(
      (
        await tx.user.findMany({
          where: { username: { startsWith: base.replace('_', '\\_'), mode: 'insensitive' } },
          select: { username: true },
        })
      ).map((r) => r.username.toLowerCase()),
    );
    let candidate = base;
    for (let n = 2; taken.has(candidate); n++) candidate = base + '_' + n;
    return candidate;
  }

  async create(dto: StaffAccountDto, actor: string, key: string) {
    if (!/^[\w-]{16,100}$/.test(key)) throw new BadRequestException('Thiếu khóa yêu cầu.');
    const {
      roleCode,
      branchId,
      fullName,
      locationId,
      employeeId,
      driverId,
      employeeVersion,
      licenseNumber,
      licenseClass,
      licenseExpiry,
    } = dto;
    const driver = roleCode === 'DRIVER';
    if (dto.mode === 'existing' ? !employeeId || !employeeVersion : employeeId || employeeVersion || driverId)
      throw new BadRequestException('Kiểm tra hồ sơ nhân viên.');
    if (
      (!driver && driverId) ||
      ((!driver || driverId) && (licenseNumber || licenseClass || licenseExpiry || dto.citizenId || dto.phone))
    )
      throw new BadRequestException('Thông tin tài xế không phù hợp.');
    const initial = dto.password ?? this.defaultPassword();
    if (!initial) throw new BadRequestException('Chưa cấu hình mật khẩu mặc định. Vui lòng nhập mật khẩu.');
    const password = await hash(initial, 12);
    const commandType = 'STAFF_ACCOUNT_CREATE';
    const requestHash = createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET'))
      .update(JSON.stringify(dto, Object.keys(dto).sort()))
      .digest('hex');
    try {
      return await this.db.$transaction(
        async (tx) => {
          const unique = { actorUserId: actor, commandType, idempotencyKey: key };
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(4219,hashtext(${actor + key}))`;
          const prior = await tx.processedCommand.findUnique({
            where: { actorUserId_commandType_idempotencyKey: unique },
          });
          if (prior) {
            if (prior.requestHash !== requestHash) throw new ConflictException('Khóa đã dùng cho nội dung khác.');
            return prior.result;
          }
          const [role] = await tx.$queryRaw<
            Array<{ id: string }>
          >`SELECT id FROM roles WHERE code=${roleCode} AND active FOR SHARE`;
          if (
            !role ||
            (driver &&
              !(await tx.accessRole.findFirst({
                where: {
                  id: role.id,
                  AND: DRIVER_PERMISSIONS.map((code) => ({ permissions: { some: { permission: { code } } } })),
                },
              })))
          )
            throw new ConflictException('Vai trò chưa hoạt động hoặc thiếu quyền.');
          const username = await this.username(tx, dto, true);
          if (driverId) await tx.$queryRaw`SELECT id FROM drivers WHERE id=${driverId} FOR UPDATE`;
          if (employeeId) await tx.$queryRaw`SELECT id FROM employees WHERE id=${employeeId} FOR UPDATE`;
          const employee = employeeId
            ? await tx.employee.findFirst({
                where: { ...eligible(roleCode, branchId), id: employeeId, version: employeeVersion, fullName },
                include: { driverProfile: { select: { id: true } } },
              })
            : null;
          if (employeeId && (!employee || (employee.driverProfile?.id ?? null) !== (driverId ?? null)))
            throw new ConflictException('Hồ sơ đã thay đổi hoặc được liên kết. Vui lòng chọn lại.');
          const citizenId = employee?.citizenId || dto.citizenId;
          const phone = employee?.phone || dto.phone;
          const user = await tx.user.create({
            data: {
              username,
              password,
              fullName,
              phone,
              branchId,
              locationId,
              role: driver ? 'DRIVER' : locationId ? 'STAFF' : 'DISPATCHER',
              roleScopes: {
                create: { roleId: role.id, scopeType: locationId ? 'LOCATION' : 'BRANCH', branchId, locationId },
              },
            },
            select: { id: true, username: true },
          });
          const link = { userId: user.id, citizenId, phone };
          const profile = employee
            ? await tx.employee.update({ where: { id: employee.id }, data: { ...link, version: { increment: 1 } } })
            : await tx.employee.create({
                data: {
                  ...link,
                  employeeCode: 'NV-' + randomUUID().slice(0, 8).toUpperCase(),
                  branchId,
                  fullName,
                  positionName: roleNames[roleCode],
                  joinedOn: new Date(today()),
                },
              });
          let linkedDriverId = driverId;
          if (driverId) {
            const linked = await tx.driver.updateMany({
              where: { id: driverId, userId: null, employeeId: profile.id, homeBranchId: branchId },
              data: { userId: user.id },
            });
            if (!linked.count) throw new ConflictException('Tài xế đã được liên kết.');
          } else if (driver) {
            if (!citizenId || !phone || !licenseNumber || !licenseClass || !licenseExpiry || licenseExpiry < today())
              throw new BadRequestException('Cần CCCD, điện thoại và giấy phép lái xe còn hiệu lực.');
            const { fixedSalaryMonthly, tripBasePay, perKmPay } = await readDriverPayPolicy(tx);
            const created = await tx.driver.create({
              data: {
                employeeId: profile.id,
                userId: user.id,
                fullName,
                homeBranchId: branchId,
                citizenId,
                phone,
                licenseNumber,
                licenseClass,
                licenseExpiry: new Date(licenseExpiry),
                fixedSalaryMonthly,
                tripBasePay,
                perKmPay,
              },
            });
            linkedDriverId = created.id;
          }
          const result = {
            ...user,
            employeeId: profile.id,
            employeeCode: profile.employeeCode,
            driverId: linkedDriverId ?? null,
          };
          await tx.auditLog.create({
            data: {
              entityType: 'User',
              entityId: user.id,
              action: 'ACCOUNT_CREATED',
              performedBy: actor,
              actorUserId: actor,
              changeSummary: {
                roleCode,
                branchIds: [branchId],
                locationId: locationId ?? null,
                employeeId: profile.id,
                driverId: result.driverId,
                mode: dto.mode,
              },
            },
          });
          await tx.processedCommand.create({ data: { ...unique, requestHash, status: 'COMPLETED', result } });
          return result;
        },
        { timeout: 15000 },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new ConflictException('Trùng CCCD, giấy phép, tài khoản hoặc mã nhân viên. Vui lòng kiểm tra lại.');
      throw error;
    }
  }
}
