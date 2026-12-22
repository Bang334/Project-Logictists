import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { counterPhone, counterPhonePattern, CreateCounterOrderDto } from './counter-order.dto';

const account = { select: { active: true, role: true } } satisfies Prisma.UserDefaultArgs;
const customerSelect = {
  id: true, name: true, phone: true, user: account,
  userAccounts: { select: { active: true, user: account } },
} satisfies Prisma.CustomerSelect;
type CounterCustomer = Prisma.CustomerGetPayload<{ select: typeof customerSelect }>;

function accountStatus(customer: CounterCustomer) {
  if (customer.user?.active && customer.user.role === 'CUSTOMER' || customer.userAccounts.some(link =>
    link.active && link.user.active && link.user.role === 'CUSTOMER')) return 'ACTIVE';
  if (customer.user || customer.userAccounts.length) return 'UNAVAILABLE';
  return 'UNLINKED';
}

function matchingPhone(phone: string): Prisma.CustomerWhereInput {
  const formats = [phone, '+84' + phone.slice(1)];
  return { OR: [{ phone: { in: formats } }, { retailPhoneKey: { in: formats } }] };
}

export async function lookupCounterCustomers(tx: Prisma.TransactionClient, phone: string) {
  const matches = await tx.customer.findMany({ where: matchingPhone(phone),
    select: customerSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 21 });
  if (matches.length > 20) throw new ConflictException('Có quá nhiều hồ sơ trùng số. Cần đối chiếu hồ sơ khách trước khi đặt đơn.');
  return matches.map(customer => ({
    id: customer.id, name: customer.name, phone: customer.phone, email: null, accountStatus: accountStatus(customer),
  }));
}

export async function prepareCounterCustomer(tx: Prisma.TransactionClient, branchId: string, actorId: string, input: CreateCounterOrderDto) {
  const phone = counterPhone(input.sender.phone);
  const name = input.sender.name.trim();
  if (!counterPhonePattern.test(phone) || !name || /\p{Cc}/u.test(name)) {
    throw new BadRequestException('Cần họ tên và số điện thoại hợp lệ của khách gửi.');
  }
  // Serialize counter commands for the same phone, including both create and link.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(4271, hashtext(${phone}))`;
  const match = matchingPhone(phone);
  let customerId = input.customerId;
  if (!customerId) {
    const matching = await tx.customer.findMany({ where: match, select: { id: true }, take: 2 });
    if (matching.length > 1) throw new ConflictException({ code: 'COUNTER_CUSTOMER_AMBIGUOUS',
      message: 'Có nhiều hồ sơ cùng số điện thoại. Hãy chọn hồ sơ đã đối chiếu với khách.' });
    customerId = matching[0]?.id;
  }
  let customer: CounterCustomer;
  if (customerId) {
    await tx.$queryRaw`SELECT id FROM customers WHERE id=${customerId} FOR UPDATE`;
    const selected = await tx.customer.findFirst({
      where: { id: customerId, ...match }, select: customerSelect,
    });
    if (!selected) throw new NotFoundException('Hồ sơ khách và số điện thoại không khớp.');
    customer = selected;
  } else {
    if (await tx.user.findFirst({ where: { username: { in: [phone, '+84' + phone.slice(1)] } }, select: { id: true } })) {
      throw new ConflictException({ code: 'COUNTER_CUSTOMER_EXISTS',
        message: 'Số điện thoại đã có hồ sơ hoặc tài khoản. Hãy chọn hồ sơ hiện có hoặc nhờ quản trị viên kiểm tra.' });
    }
    customer = await tx.customer.create({ data: {
      code: 'SHOP-' + randomUUID(), name, phone, retailPhoneKey: phone, email: input.sender.email,
    }, select: customerSelect });
  }
  if (accountStatus(customer) === 'ACTIVE') return { id: customer.id, createdUsername: null };
  if (accountStatus(customer) === 'UNAVAILABLE' ||
    await tx.user.findFirst({ where: { username: { in: [phone, '+84' + phone.slice(1)] } }, select: { id: true } }) ||
    await tx.customer.findFirst({ where: { ...match, id: { not: customer.id } }, select: { id: true } })) {
    throw new ConflictException({ code: 'COUNTER_ACCOUNT_UNAVAILABLE',
      message: 'Không thể cấp tài khoản với số này. Hãy nhờ quản trị viên đối chiếu tài khoản hoặc hồ sơ trùng.' });
  }
  const password = await bcrypt.hash('123456', 12);
  const user = await tx.user.create({ data: { username: phone, phone, fullName: customer.name, password, role: 'CUSTOMER' }, select: { id: true } });
  await tx.customerUser.create({ data: { customerId: customer.id, userId: user.id } });
  await tx.auditLog.create({ data: { entityType: 'User', entityId: user.id, action: 'ACCOUNT_CREATED',
    actorUserId: actorId, performedBy: actorId, changeSummary: { source: 'HUB_COUNTER_ORDER_CREATE', customerId: customer.id, branchId } } });
  return { id: customer.id, createdUsername: phone };
}
