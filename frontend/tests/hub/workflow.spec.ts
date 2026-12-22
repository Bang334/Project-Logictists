import { expect, test, type Page } from '@playwright/test';
import type { HubOrder, HubOrderInput, HubReadyOrder, Receipt, ReceiptInput } from '../../src/types/hub';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const branchId = '00000000-0000-4000-8000-000000000001', sourceId = '00000000-0000-4000-8000-000000000002', destId = '00000000-0000-4000-8000-000000000003';
const customerId = '00000000-0000-4000-8000-000000000004', orderId = '00000000-0000-4000-8000-000000000005', packageId = '00000000-0000-4000-8000-000000000006';
const vehicleId = '00000000-0000-4000-8000-000000000008';
const warehouses = [{ id: sourceId, code: 'HCM', name: 'Kho HCM', address: 'Kho nguồn HCM', managingBranchId: branchId, latitude: 10.8, longitude: 106.6, active: true },
  { id: destId, code: 'DL', name: 'Kho Đà Lạt', address: 'Kho đích Đà Lạt', managingBranchId: '00000000-0000-4000-8000-000000000007', latitude: 11.9, longitude: 108.4, active: true }];
const customer = { id: customerId, code: 'SHOP-1', name: 'Shop thử nghiệm', phone: '0000000000', email: null, address: null, contactPerson: null, taxCode: null, version: 1, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', branches: [{ id: branchId, code: 'HCM', name: 'Chi nhánh HCM', active: true }], canEdit: true, canManageScope: false };

test('driver payroll statistics follows the branch selected by Admin', async ({ page }) => {
  await fixture(page, false);
  let notifyCompletion: (() => void) | undefined;
  await page.routeWebSocket('wss://hub-api.test/socket.io/**', socket => {
    socket.send('0{"sid":"qa-engine","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}');
    socket.onMessage(raw => {
      if (typeof raw !== 'string') return;
      if (raw.startsWith('40')) socket.send('40{"sid":"qa-driver-payroll"}');
      const join = /^42(\d+)\["join:driver-payroll"/.exec(raw);
      if (join) {
        socket.send(`43${join[1]}[{"ok":true}]`);
        notifyCompletion = () => socket.send('42["driver-payroll:updated"]');
      }
    });
  });
  let trips = 1;
  await page.route('**/settings/driver-pay/statistics?**', route => {
    const query = new URL(route.request().url()).searchParams;
    const row = { id: orderId, code: 'NV-QA', fullName: 'Tài xế QA', branchName: 'Chi nhánh HCM', tripCount: trips,
      mealCount: trips, reviewIssues: ['ACTUAL_DISTANCE_MISSING'], amounts: { base: '10000000', trip: '100000',
        meals: '40000', overtime: '0', gross: '10140000' } };
    const items = query.get('search') === 'missing' ? [] : [row];
    return route.fulfill({ json: { total: items.length, reviewTotal: items.length, grossTotal: items.length ? '10140000' : '0',
      excludedCount: 0, branchName: query.has('branchId') ? 'Chi nhánh HCM' : null, items,
      branches: [{ id: branchId, code: 'HCM', name: 'Chi nhánh HCM' }] } });
  });
  await page.goto('/driver-payroll');
  await expect(page.getByRole('heading', { name: 'Bảng lương tài xế' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Chi nhánh', exact: true })).toHaveCount(0);
  const scope = page.getByRole('combobox', { name: 'Chi nhánh làm việc' });
  await expect(scope).toHaveCount(1);
  const row = page.getByRole('row').filter({ hasText: 'Tài xế QA' });
  await expect(row.getByText('1 suất')).toBeVisible();
  {
    const payrollRequest = (id: string | null) => page.waitForRequest(request => {
      const url = new URL(request.url());
      return url.pathname === '/settings/driver-pay/statistics' && url.searchParams.get('branchId') === id;
    });
    await page.locator('.tms-navbar-branch').getByText('Toàn công ty').click();
    const filtered = payrollRequest(branchId);
    await page.locator('.ant-select-dropdown:visible').getByText('Chi nhánh HCM', { exact: true }).click();
    await filtered;
    const restored = payrollRequest(branchId);
    await page.reload();
    await restored;
    await page.locator('.tms-navbar-branch').getByText('Chi nhánh HCM').click();
    const all = payrollRequest(null);
    await page.locator('.ant-select-dropdown:visible').getByText('Toàn công ty', { exact: true }).click();
    await all;
    await expect(row.getByText('1 suất')).toBeVisible();
  }
  await expect.poll(() => !!notifyCompletion).toBe(true);
  trips = 2;
  notifyCompletion?.();
  await expect(row.getByText('2 suất')).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Tìm tài xế' });
  await search.fill('missing');
  await search.press('Enter');
  await expect(page.getByText('Không có tài xế phù hợp với bộ lọc.')).toBeVisible();
});

test('retired branch lead cannot open driver payroll', async ({ page }) => {
  await fixture(page, false, false, true);
  await page.goto('/driver-payroll');
  await expect(page.getByText('Không có quyền truy cập trong phạm vi đang chọn')).toBeVisible();
});

test('handoff search and reload align with receipt management and wrap without overlap', async ({ page }) => {
  await fixture(page, true);
  await page.goto('/warehouses');
  const search = page.getByRole('searchbox', { name: 'Tìm mã đơn bàn giao' });
  await search.focus();
  for (const width of [1440, 820]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(async () => {
      const boxes = await Promise.all([
        page.getByRole('button', { name: 'Quản lý phiếu kiểm đếm' }),
        page.locator('.ant-input-search').filter({ has: search }),
        page.getByRole('button', { name: 'Tải lại danh sách', exact: true }),
      ].map(control => control.evaluate(el => el.getBoundingClientRect().toJSON())));
      for (const [i, box] of boxes.entries()) {
        expect(box.right).toBeLessThanOrEqual(width);
        if (width === 1440) expect(Math.abs(box.top - boxes[0].top)).toBeLessThan(2);
        if (i) expect(box.left >= boxes[i - 1].right + 8 || box.top >= boxes[i - 1].bottom + 8).toBe(true);
      }
    }).toPass({ timeout: 3000 });
  }
});

test('warehouse confirms a saved draft from the handoff row before payment', async ({ page }) => {
  await fixture(page, true);
  let confirmed = false;
  const draft = { id: 'draft-1', version: 2, receiptNumber: 'WRC-ROW', pending: false, shared: false, count: 3 };
  let notes = 'Kiểm lần đầu';
  await page.route(`**/warehouses/${sourceId}/receipts/draft-1`, route => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({ version: 2, notes: 'Đã kiểm lại' });
      expect(body.items).toHaveLength(3);
      notes = body.notes;
      draft.version = 3;
    }
    return route.fulfill({ json: { ...draft, notes, status: 'DRAFT', receiptType: 'FROM_SHIPPER',
      items: [1, 2, 3].map(n => ({ packageId: 'p' + n, result: 'RECEIVED', condition: 'GOOD',
        package: { id: 'p' + n, orderId, packageCode: 'PKG-' + n, declaredLengthMm: 100, declaredWidthMm: 100, declaredHeightMm: 100, declaredWeightG: '1000' } })) } });
  });
  await page.route(`**/warehouses/${sourceId}/inbound-orders?**`, route => {
    const items = [{ id: orderId, orderNumber: 'HUB-ROW', customer, packages: [],
      ...(confirmed ? { handoffStep: 'PAY', payment: { version: 4, amountVnd: 149176 } }
        : { handoffStep: 'WAIT_FINAL', draftReceipts: [draft] }) }];
    return route.fulfill({ json: { items, total: 1, page: 1, pageSize: 25 } });
  });
  await page.route(`**/warehouses/${sourceId}/receipts/draft-1/confirm`, route => {
    expect(route.request().postDataJSON()).toEqual({ version: 3 });
    expect(route.request().headers()['idempotency-key']).toBeTruthy();
    confirmed = true;
    return route.fulfill({ json: { ...draft, status: 'CONFIRMED', receiptType: 'FROM_SHIPPER',
      items: [{ packageId, result: 'RECEIVED', condition: 'GOOD' }] } });
  });
  await page.goto('/warehouses');
  const row = page.getByRole('row').filter({ hasText: 'HUB-ROW' });
  await expect(row.getByText('Chờ xác nhận phiếu')).toBeVisible();
  await expect(row.getByRole('button', { name: 'Xác nhận thanh toán' })).toBeDisabled();
  await page.reload();
  const edit = row.getByRole('button', { name: 'Sửa', exact: true });
  await edit.click();
  const dialog = page.getByRole('dialog', { name: 'Sửa phiếu WRC-ROW' });
  await expect(dialog.getByLabel('Ghi chú phiếu')).toHaveValue('Kiểm lần đầu');
  await dialog.getByLabel('Ghi chú phiếu').fill('Đã kiểm lại');
  await dialog.getByRole('button', { name: 'Lưu phiếu kiểm đếm' }).click();
  await expect(dialog).toHaveCount(0);
  await edit.click();
  await expect(dialog.getByLabel('Ghi chú phiếu')).toHaveValue('Đã kiểm lại');
  await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();
  await row.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect(page.getByText(/WRC-ROW · 3 kiện/)).toBeVisible();
  await page.getByRole('button', { name: 'Xác nhận thực nhận' }).click();
  await expect(row.getByRole('button', { name: 'Xác nhận thanh toán' })).toBeEnabled();
  await expect(row.getByText('Đã kiểm đếm')).toBeVisible();
  await expect(edit).toHaveCount(0);
});

test('warehouse staff can report a full warehouse and reopen receiving after reload', async ({ page }) => {
  await fixture(page, true);
  let status = { full: false, updatedAt: '2026-12-01T00:00:00.000Z' };
  let writes = 0;
  await page.route(`**/warehouses/${sourceId}/receiving-status`, async route => {
    if (route.request().method() === 'PATCH') {
      expect(route.request().headers()['idempotency-key']).toBeTruthy();
      expect(route.request().postDataJSON()).toEqual({ full: !status.full, expectedUpdatedAt: status.updatedAt });
      status = { full: !status.full, updatedAt: new Date(Date.parse(status.updatedAt) + 1000).toISOString() };
      writes++;
    }
    await route.fulfill({ json: status });
  });
  await page.goto('/warehouses');
  await expect(page.getByText('Tiếp nhận bình thường', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Xác nhận kho đầy' }).click();
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect(page.getByText('Kho đầy', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Kho đầy', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Chuyển về bình thường' }).click();
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect(page.getByText('Tiếp nhận bình thường', { exact: true })).toBeVisible();
  expect(writes).toBe(2);
});

test('warehouse staff can confirm a quoted bill', async ({ page }) => {
  await fixture(page, true);
  let paidAt: string | null = null;
  await page.route(`**/warehouses/${sourceId}/intake-invoices?**`, route => {
    const items = paidAt ? [{ id: orderId, orderNumber: 'HUB-PAY-QA', customerName: customer.name, amountVnd: 100000,
      paidAt, refusedAt: null, refusalReason: null, operatorName: 'NVK QA' }] : [];
    return route.fulfill({ json: { items, total: items.length, page: 1, pageSize: 25 } });
  });
  await page.route(`**/warehouses/${sourceId}/receipts?**`, route => {
    expect(new URL(route.request().url()).searchParams.get('orderId')).toBe(orderId);
    const items = [{ id: 'invoice-receipt', receiptNumber: 'WRC-PAID', version: 2, status: 'CONFIRMED',
      receiptType: 'FROM_SHIPPER', items: [{ packageId, result: 'RECEIVED', condition: 'GOOD' }] }];
    return route.fulfill({ json: { items, total: 1, page: 1, pageSize: 25 } });
  });
  await page.route(`**/warehouses/${sourceId}/inbound-orders?**`, route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get('view')).toBe('handoff');
    const items = paidAt ? [] : [
      { id: orderId, orderNumber: 'HUB-PAY-QA', customer, packages: [], handoffStep: 'PAY', payment: { version: 7, amountVnd: 100000 } },
      { id: 'quote-wait', orderNumber: 'HUB-WAIT-QUOTE', customer, packages: [], handoffStep: 'AWAITING_QUOTE' },
    ];
    const results = items.filter(item => item.orderNumber.includes(query.get('orderNumber') || ''));
    return route.fulfill({ json: { items: results, total: results.length, page: 1, pageSize: 25 } });
  });
  await page.route(`**/warehouses/${sourceId}/intake-bills/${orderId}/confirm-payment`, route => {
    expect(route.request().postDataJSON()).toEqual({ version: 7, amountVnd: 100000 });
    paidAt = '2026-12-15T01:02:00Z';
    return route.fulfill({ status: 201, json: { paidAt } });
  });
  await page.goto('/warehouses');
  const waiting = page.getByRole('row').filter({ hasText: 'HUB-WAIT-QUOTE' });
  await expect(waiting.getByText('Chờ điều phối báo cước')).toBeVisible();
  await expect(waiting.getByRole('button', { name: 'Xác nhận thanh toán' })).toBeDisabled();
  await expect(waiting.getByRole('button', { name: 'Hủy do khách từ chối cước' })).toBeDisabled();
  await page.getByRole('searchbox', { name: 'Tìm mã đơn bàn giao' }).fill('HUB-PAY');
  await page.getByRole('searchbox', { name: 'Tìm mã đơn bàn giao' }).press('Enter');
  await expect(waiting).toHaveCount(0);
  const handoff = page.getByRole('row').filter({ hasText: 'HUB-PAY-QA' });
  await expect(handoff.getByText('Đã kiểm đếm')).toBeVisible();
  await handoff.getByRole('button', { name: 'Xác nhận thanh toán' }).click();
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect(handoff).toHaveCount(0);
  await page.getByRole('tab', { name: 'Hóa đơn' }).click();
  await expect(page.getByText('Đã thanh toán', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận thanh toán' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Xem chi tiết' }).click();
  const paidInvoice = page.getByRole('dialog', { name: 'Chi tiết hóa đơn' });
  await expect(paidInvoice.getByText('NVK QA')).toBeVisible();
  await expect(paidInvoice.getByText('WRC-PAID')).toBeVisible();
  await expect(paidInvoice.getByRole('button', { name: 'Sửa kiểm đếm' })).toHaveCount(0);
  await page.reload();
  await page.getByRole('tab', { name: 'Hóa đơn' }).click();
  await expect(page.getByText('Đã thanh toán', { exact: true })).toBeVisible();
});

test('warehouse records customer consent for sound packages before payment', async ({ page }) => {
  await fixture(page, true);
  let accepted = false;
  let paid = false;
  await page.route(`**/warehouses/${sourceId}/inbound-orders?**`, route => {
    const pending = { id: orderId, orderNumber: 'HUB-DAMAGED', customer, packages: [], handoffStep: 'DAMAGE_REVIEW',
      damageReview: { version: 8, packages: [{ id: packageId, packageCode: 'PKG-DAMAGED' }],
        shippableCount: 2, missingCount: 0, amountVnd: 120000 } };
    const items = paid ? [] : [accepted
      ? { ...pending, handoffStep: 'PAY', damageReview: undefined, payment: { version: 9, amountVnd: 120000 } }
      : pending];
    return route.fulfill({ json: { items, total: items.length, page: 1, pageSize: 25 } });
  });
  await page.route(`**/warehouses/${sourceId}/inbound-orders/${orderId}/accept-remaining`, route => {
    expect(route.request().headers()['idempotency-key']).toBeTruthy();
    expect(route.request().postDataJSON()).toEqual({ version: 8, acceptedAmountVnd: 120000 });
    accepted = true;
    return route.fulfill({ status: 201, json: { id: orderId, version: 9, status: 'CONFIRMED', amountVnd: 120000 } });
  });
  await page.route(`**/warehouses/${sourceId}/intake-bills/${orderId}/confirm-payment`, route => {
    expect(route.request().postDataJSON()).toEqual({ version: 9, amountVnd: 120000 });
    paid = true;
    return route.fulfill({ status: 201, json: { id: orderId, version: 10, amountVnd: 120000 } });
  });
  await page.goto('/warehouses');
  const row = page.getByRole('row').filter({ hasText: 'HUB-DAMAGED' });
  await expect(row.getByText('1 kiện hư hỏng · 2 kiện đủ điều kiện')).toBeVisible();
  await expect(row.getByRole('button', { name: 'Xác nhận thanh toán' })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Từ chối do hư hỏng nặng' })).toHaveCount(0);
  await row.getByRole('button', { name: 'Đồng ý gửi các kiện còn lại' }).click();
  await page.getByRole('button', { name: 'Ghi nhận khách đồng ý' }).click();
  await expect(row.getByText('Chờ kho thu tiền')).toBeVisible();
  await row.getByRole('button', { name: 'Xác nhận thanh toán' }).click();
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect(row).toHaveCount(0);
});

test('warehouse cancels declined freight and records the physical return', async ({ page }) => {
  await fixture(page, true);
  let version = 7;
  let cancelled = false;
  let returned = false;
  await page.route(`**/warehouses/${sourceId}/inbound-orders?**`, route => {
    const items = cancelled ? [] : [
      { id: orderId, orderNumber: 'HUB-DECLINED', customer, packages: [], handoffStep: 'PAY',
        payment: { version, amountVnd: 100000 }, canCancelAtWarehouse: true },
      { id: 'with-discrepancy', orderNumber: 'HUB-ACCEPTED-INTAKE', customer, packages: [], handoffStep: 'PAY',
        payment: { version: 5, amountVnd: 50000 } },
    ];
    return route.fulfill({ json: { items, total: items.length, page: 1, pageSize: 25 } });
  });
  await page.route(`**/warehouses/${sourceId}/inbound-orders/${orderId}/cancel`, route => {
    expect(route.request().headers()['idempotency-key']).toBeTruthy();
    expect(route.request().postDataJSON()).toEqual({ version, reason: 'Khách không đồng ý cước chính thức tại kho' });
    if (version === 7) {
      version = 8;
      return route.fulfill({ status: 409, json: { message: 'Đơn đã thay đổi. Hãy tải lại.' } });
    }
    cancelled = true;
    return route.fulfill({ status: 201, json: { id: orderId, version: 9, status: 'CANCELLED', pendingPackageCount: 1 } });
  });
  await page.route(`**/warehouses/${sourceId}/intake-invoices?**`, route => {
    const items = cancelled ? [{ id: orderId, orderNumber: 'HUB-DECLINED', customerName: customer.name, amountVnd: 100000,
      paidAt: null, refusedAt: '2026-12-15T01:05:00Z', refusalReason: 'Khách không đồng ý cước chính thức tại kho', operatorName: 'NVK QA' }] : [];
    return route.fulfill({ json: { items, total: items.length, page: 1, pageSize: 25 } });
  });
  await page.route(`**/warehouses/${sourceId}/receipts?**`, route => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } }));
  await page.route(`**/warehouses/${sourceId}/packages?**`, route => {
    const items = cancelled && !returned ? [{ id: packageId, packageCode: 'PKG-DECLINED', orderId,
      status: 'RETURN_HELD', version: 3, intakeReturnPending: true }] : [];
    return route.fulfill({ json: { items, total: items.length, page: 1, pageSize: 25 } });
  });
  await page.route(`**/warehouses/${sourceId}/packages/${packageId}/intake-return`, route => {
    expect(route.request().postDataJSON()).toEqual({ version: 3, reason: 'Người gửi QA' });
    returned = true;
    return route.fulfill({ status: 201, json: { id: packageId, version: 4 } });
  });
  await page.goto('/warehouses');
  const declined = page.getByRole('row').filter({ hasText: 'HUB-DECLINED' });
  const discrepancy = page.getByRole('row').filter({ hasText: 'HUB-ACCEPTED-INTAKE' });
  const cancelAction = 'Hủy do khách từ chối cước';
  await expect(discrepancy).toBeVisible();
  await expect(discrepancy.getByRole('button', { name: cancelAction })).toBeDisabled();
  await declined.getByRole('button', { name: cancelAction }).click();
  await page.getByRole('button', { name: 'Hủy đơn', exact: true }).click();
  await expect(page.getByText('Đơn đã thay đổi. Hãy tải lại.', { exact: true })).toBeVisible();
  await declined.getByRole('button', { name: cancelAction }).click();
  await page.getByRole('button', { name: 'Hủy đơn', exact: true }).click();
  await expect(declined).toHaveCount(0);
  await page.getByRole('button', { name: 'Kiện tại kho', exact: true }).click();
  const held = page.getByRole('row').filter({ hasText: 'PKG-DECLINED' });
  await expect(held.getByText('Chờ trả khách')).toBeVisible();
  await held.getByRole('button', { name: 'Trả kiện cho khách' }).click();
  await page.getByLabel('Người nhận lại kiện').fill('Người gửi QA');
  await page.getByRole('button', { name: 'Xác nhận đã trả kiện' }).click();
  await expect(held).toHaveCount(0);
  await page.reload();
  await page.getByRole('tab', { name: 'Hóa đơn' }).click();
  await page.getByRole('row').filter({ hasText: 'HUB-DECLINED' }).getByRole('button', { name: 'Xem chi tiết' }).click();
  const invoice = page.getByRole('dialog', { name: 'Chi tiết hóa đơn' });
  await expect(invoice.getByText('Cước khách từ chối')).toBeVisible();
  await expect(invoice.getByText('Khách không đồng ý cước chính thức tại kho')).toBeVisible();
});

test('admin creates a branch using the location selected on the map', async ({ page }) => {
  await fixture(page, false, true);
  const location = { address: 'Kho thử nghiệm, Dĩ An', latitude: 10.8924, longitude: 106.7582 };
  await page.route('https://tiles.openfreemap.org/styles/liberty', route => route.fulfill({
    json: { version: 8, sources: {}, layers: [] }, headers: { 'access-control-allow-origin': '*' },
  }));
  await page.route(url => url.pathname === '/routing/geocode', route => route.fulfill({ json: [location] }));
  await page.route(url => url.pathname === '/branches/admin-list', route => route.fulfill({ json: { items: [], total: 0 } }));
  await page.route('https://hub-api.test/branches', route => route.fulfill({
    json: { ...location, id: branchId, code: 'MAP-BRANCH', name: 'Chi nhánh thử', active: true, timezone: 'Asia/Ho_Chi_Minh', updatedAt: '2026-12-15T01:00:00Z' },
  }));
  await page.goto('/branches');
  await page.getByRole('button', { name: 'Tạo chi nhánh', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Tạo chi nhánh quản lý' });
  await form.getByLabel('Mã chi nhánh').fill('MAP-BRANCH');
  await form.getByLabel('Tên chi nhánh').fill('Chi nhánh thử');
  await form.getByRole('button', { name: 'Chọn trên bản đồ' }).click();
  const picker = page.getByRole('dialog', { name: 'Chọn vị trí chi nhánh' });
  const confirm = picker.getByRole('button', { name: 'Xác nhận vị trí này' });
  await expect(confirm).toBeDisabled();
  await picker.getByLabel('Địa chỉ tìm kiếm').fill('Kho thử nghiệm');
  await picker.getByRole('button', { name: 'Tìm địa chỉ' }).click();
  await picker.getByRole('button', { name: location.address }).click();
  await confirm.click();
  await expect(form.getByLabel('Địa chỉ quản lý')).toHaveValue(location.address);
  await expect(form.getByLabel('Vĩ độ thực tế')).toHaveValue(String(location.latitude));
  await expect(form.getByLabel('Kinh độ thực tế')).toHaveValue(String(location.longitude));
  const created = page.waitForRequest(request => new URL(request.url()).pathname === '/branches' && request.method() === 'POST');
  await form.getByRole('button', { name: 'Lưu chi nhánh' }).click();
  expect((await created).postDataJSON()).toMatchObject(location);
  await expect(form).toBeHidden();
});
function makeOrder(input: HubOrderInput): HubOrder {
  const packages = input.items.flatMap(i => i.packages);
  return { ...input, id: orderId, orderNumber: 'HUB-TEST', transportMode: 'HUB_TO_HUB', reviewStatus: null, status: 'DRAFT', version: 1, branchId, customer,
    packageDataStatus: 'COMPLETE', protectionFeeVnd: 0, totalPackages: packages.length, totalWeightKg: packages.reduce((s, p) => s + Number(p.weightG) / 1000, 0), totalVolumeM3: 0.001,
    totalWeightG: '1000', totalVolumeMm3: '1000000', operationalTimezone: 'Asia/Ho_Chi_Minh', totalAmount: '0', orderedAt: '2026-12-01T00:00:00Z', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    stops: warehouses.map((w, i) => ({ id: 'stop-' + i, orderId, type: i ? 'DELIVERY' : 'PICKUP', sequence: i + 1, locationId: w.id, address: w.address, latitude: w.latitude, longitude: w.longitude,
      contactName: i ? input.recipient.name : input.sender.name, contactPhone: i ? input.recipient.phone : input.sender.phone, contactEmail: null, windowStart: null, windowEnd: null, serviceDurationMinutes: i ? input.deliveryServiceDurationMinutes : input.pickupServiceDurationMinutes })),
    items: input.items.map((i, index) => ({ id: 'line-' + index, description: i.description, packageType: i.packageType, quantity: i.packages.length, weightKg: 1, volumeM3: 0.001, lengthCm: null, widthCm: null, heightCm: null,
      packages: i.packages.map(p => ({ ...p, id: packageId, packageCode: 'PKG-TEST', orderId, orderItemId: 'line-' + index, status: 'DRAFT', version: 1, pickupStopId: 'stop-0', deliveryStopId: 'stop-1' })) })),
  };
}
test('dispatcher filters orders affected by full warehouses and previews the replacement quote', async ({ page }, testInfo) => {
  await fixture(page, false);
  const base = makeOrder({ customerId, sourceLocationId: sourceId, destinationLocationId: destId,
    sender: { name: 'Người gửi mẫu', phone: '000' }, recipient: { name: 'Người nhận mẫu', phone: '000' },
    pickupServiceDurationMinutes: 10, deliveryServiceDurationMinutes: 10,
    items: [{ description: 'Hàng mẫu', packageType: 'CARTON', packages: [{ lengthMm: 100, widthMm: 100, heightMm: 100, weightG: '1000' }] }] });
  const incoming = { ...base, orderNumber: 'HUB-DEMO-KHO-NGUON', reviewStatus: 'SUBMITTED' as const,
    fullWarehouseStops: ['stop-0'], warehouseFullReportedAt: { [sourceId]: '2026-12-15T01:30:00Z' } };
  const forOrder = (id: string) => ({ ...base, id, stops: base.stops.map(stop => ({ ...stop, orderId: id })),
    items: base.items.map(item => ({ ...item, packages: item.packages.map(pkg => ({ ...pkg, orderId: id })) })) });
  const moving = { ...forOrder(customerId), orderNumber: 'HUB-DEMO-KHO-DICH', status: 'IN_TRANSIT' as const,
    reviewStatus: 'APPROVED' as const, fullWarehouseStops: ['stop-1'] };
  const blocked = { ...forOrder(packageId), reviewStatus: 'SUBMITTED' as const, orderNumber: 'HUB-DEMO-CHO-KHO',
    fullWarehouseStops: ['stop-1'] };
  const normal = { ...forOrder(vehicleId), orderNumber: 'HUB-DEMO-BINH-THUONG' };
  let sent = false;
  await page.route('**/hub/orders?**', route => {
    const filtered = new URL(route.request().url()).searchParams.get('warehouseReceiving') === 'FULL';
    const items = filtered ? [incoming, moving, blocked] : [incoming, moving, blocked, normal];
    return route.fulfill({ json: { items, total: items.length, page: 1, pageSize: 25 } });
  });
  await page.route(`**/hub/orders/${orderId}`, route => route.fulfill({ json: incoming }));
  for (const id of [orderId, blocked.id]) {
    await page.route(`**/hub/orders/${id}/warehouse-options`, route => route.fulfill({ json: {
      version: 1, hasRequestedAddresses: true, source: { full: id === orderId, options: id === orderId
        ? [{ id: vehicleId, code: 'WH-DEMO-02', name: 'Kho dự phòng mẫu', distanceMeters: 8700 }] : [] },
      destination: { full: id === blocked.id, options: [] },
    } }));
  }
  await page.route(`**/hub/orders/${orderId}/warehouse-quote`, route => {
    expect(route.request().postDataJSON()).toEqual({ version: 1, sourceReplacementId: vehicleId });
    return route.fulfill({ json: { amountVnd: 185000 } });
  });
  await page.route(`**/hub/orders/${orderId}/review`, route => {
    expect(route.request().postDataJSON()).toMatchObject({ sourceReplacementId: vehicleId, expectedAutomaticAmountVnd: 185000 });
    sent = true;
    return route.fulfill({ json: { ...incoming, reviewStatus: 'APPROVED', hubEstimatedAmountVnd: 185000 } });
  });

  await page.goto('/hub-orders');
  await expect(page.getByText(normal.orderNumber)).toBeVisible();
  await page.getByRole('combobox', { name: 'Tiếp nhận kho' }).click();
  await page.getByText('Có kho đầy', { exact: true }).click();
  await page.getByRole('button', { name: 'Lọc đơn', exact: true }).click();
  await expect(page.getByText(normal.orderNumber)).toHaveCount(0);
  const incomingRow = page.getByRole('row').filter({ hasText: incoming.orderNumber });
  const movingRow = page.getByRole('row').filter({ hasText: moving.orderNumber });
  await expect(incomingRow.getByText(/Lấy:.*Kho đầy/)).toBeVisible();
  await expect(movingRow.getByText(/Giao:.*Kho đầy/)).toBeVisible();
  await expect(movingRow.getByRole('button', { name: 'Duyệt yêu cầu' })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('01-danh-sach-kho-day.png'), fullPage: true });

  await incomingRow.getByRole('button', { name: 'Chi tiết' }).click();
  await expect(page.getByText(/Báo đầy lúc.*08:30/)).toBeVisible();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Đóng', exact: true }).last().click();
  await incomingRow.getByRole('button', { name: 'Duyệt yêu cầu' }).click();
  await dialog.getByRole('combobox', { name: 'Quyết định' }).click();
  await page.getByText('Thông tin đầy đủ — duyệt', { exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Kho nguồn thay thế' }).click();
  await page.getByText(/WH-DEMO-02.*8.7 km/).click();
  await dialog.getByText('Duyệt yêu cầu vận chuyển').click();
  await expect(dialog.getByText('Cước dự kiến 185.000 ₫')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Gửi phương án cho khách' })).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('02-goi-y-kho-va-cuoc.png') });
  await dialog.getByRole('button', { name: 'Gửi phương án cho khách' }).click();
  await expect(dialog).toHaveCount(0);
  expect(sent).toBe(true);

  await page.getByRole('row').filter({ hasText: blocked.orderNumber }).getByRole('button', { name: 'Duyệt yêu cầu' }).click();
  await dialog.getByRole('combobox', { name: 'Quyết định' }).click();
  await page.getByText('Thông tin đầy đủ — duyệt', { exact: true }).click();
  await expect(dialog.getByText(/Chưa có kho thay thế trong 20 km/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Gửi phương án cho khách' })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('03-chua-co-kho-thay-the.png') });
});
test('review prefills the estimated freight for the original warehouses and allows editing it', async ({ page }) => {
  await fixture(page, false);
  const order = { ...makeOrder({ customerId, sourceLocationId: sourceId, destinationLocationId: destId,
    sender: { name: 'Người gửi', phone: '000' }, recipient: { name: 'Người nhận', phone: '000' },
    pickupServiceDurationMinutes: 10, deliveryServiceDurationMinutes: 10,
    items: [{ description: 'Hàng mẫu', packageType: 'CARTON', packages: [{ lengthMm: 100, widthMm: 100, heightMm: 100, weightG: '1000' }] }],
  }), reviewStatus: 'SUBMITTED' as const, hubEstimatedAmountVnd: null };
  await page.route('**/hub/orders?**', route => route.fulfill({ json: { items: [order], total: 1, page: 1, pageSize: 25 } }));
  await page.route(`**/hub/orders/${order.id}/warehouse-options`, route => route.fulfill({ json: {
    version: order.version, hasRequestedAddresses: true,
    source: { full: false, options: [] }, destination: { full: false, options: [] },
  } }));
  await page.route(`**/hub/orders/${order.id}/warehouse-quote`, async route => {
    expect(route.request().postDataJSON()).toEqual({ version: order.version });
    await route.fulfill({ json: { amountVnd: 9000 } });
  });
  await page.route(`**/hub/orders/${order.id}/review`, route => route.fulfill({ json: {
    ...order, reviewStatus: 'APPROVED', hubEstimatedAmountVnd: 11000,
  } }));

  await page.goto('/hub-orders');
  await page.getByRole('button', { name: 'Duyệt yêu cầu' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Quyết định' }).click();
  await page.getByText('Thông tin đầy đủ — duyệt', { exact: true }).click();
  const estimate = dialog.getByRole('spinbutton', { name: 'Cước dự kiến gửi khách (VND)' });
  await expect(estimate).toHaveValue('9000');
  await estimate.fill('11000');
  const reviewed = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/review'));
  await dialog.getByRole('button', { name: 'Lưu quyết định' }).click();
  expect((await reviewed).postDataJSON()).toMatchObject({
    decision: 'APPROVED', version: order.version, estimatedAmountVnd: 11000, expectedAutomaticAmountVnd: 9000,
  });
  await expect(dialog).toHaveCount(0);
});

test('warehouse staff send the resolved destination and recipient address with a counter order', async ({ page }) => {
  await fixture(page, true);
  const base = `https://hub-api.test/warehouses/${sourceId}/counter`;
  const point = { address: '12 Nguyễn Huệ, Quy Nhơn, Bình Định', latitude: 13.77, longitude: 109.22 };
  await page.route(base + '/customers/lookup', route => route.fulfill({ json: [] }));
  await page.route('https://hub-api.test/routing/geocode?**', route => route.fulfill({ json: [point] }));
  await page.route(base + '/destination', route => {
    expect(route.request().postDataJSON()).toEqual(point);
    return route.fulfill({ json: { id: destId, code: 'WH-QN', name: 'Kho Quy Nhơn', address: 'KCN Phú Tài', distanceMeters: 8500 } });
  });
  let submitted: unknown;
  await page.route(url => url.origin === 'https://hub-api.test' && url.pathname === `/warehouses/${sourceId}/counter/orders`, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } });
    submitted = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: { id: orderId, orderNumber: 'HUB-COUNTER-QA', customerName: 'Người gửi QA',
      destinationAddress: 'KCN Phú Tài', amountVnd: 25000, protectionFeeVnd: 0, version: 1,
      stage: 'PENDING_REVIEW', reviewNote: null, createdUsername: null } });
  });
  await page.goto('/warehouses');
  await page.getByRole('tab', { name: 'Đặt đơn tại quầy' }).click();
  await page.getByLabel('Số điện thoại khách gửi').fill('0900000000');
  const address = page.getByLabel('Địa chỉ gửi đến', { exact: true });
  const submit = page.getByRole('button', { name: 'Tạo đơn và gửi Admin duyệt' });
  await expect(submit).toBeDisabled();
  await address.fill('12 Nguyễn Huệ, Quy Nhơn');
  await page.getByRole('button', { name: 'Tìm địa chỉ' }).click();
  await page.getByRole('combobox', { name: 'Kết quả tìm địa chỉ' }).click();
  await page.getByRole('option', { name: point.address }).click();
  await expect(page.getByText('Kho đích · WH-QN — Kho Quy Nhơn', { exact: true })).toBeVisible();
  await page.getByLabel('Họ tên khách gửi').fill('Người gửi QA');
  await page.getByLabel('Họ tên người nhận').fill('Người nhận QA');
  await page.getByLabel('Số điện thoại người nhận').fill('0910000000');
  await page.getByLabel('Mô tả hàng').fill('Hàng thử');
  await page.getByLabel('Dài mỗi kiện (mm)', { exact: true }).fill('500');
  await page.getByLabel('Rộng mỗi kiện (mm)', { exact: true }).fill('400');
  await page.getByLabel('Cao mỗi kiện (mm)', { exact: true }).fill('300');
  await page.getByLabel('Khối lượng mỗi kiện (g)', { exact: true }).fill('1000');
  await page.getByRole('checkbox', { name: /Đã kiểm đếm/ }).check();
  await submit.click();
  await expect(page.getByText('Đã gửi đơn HUB-COUNTER-QA chờ Admin duyệt.')).toBeVisible();
  expect(submitted).toMatchObject({ destinationLocationId: destId, recipientAddress: point, packagesVerified: true });
});

test('dispatcher sends a concrete warehouse intake quote using the current order version', async ({ page }) => {
  await fixture(page, false);
  const base = makeOrder({ customerId, sourceLocationId: sourceId, destinationLocationId: destId,
    sender: { name: 'Người gửi', phone: '000' }, recipient: { name: 'Người nhận', phone: '000' },
    pickupServiceDurationMinutes: 10, deliveryServiceDurationMinutes: 10,
    items: [{ description: 'Hàng mẫu', packageType: 'CARTON', packages: [{ lengthMm: 100, widthMm: 100, heightMm: 100, weightG: '1000' }] }] });
  let current: HubOrder = { ...base, status: 'CONFIRMED', reviewStatus: 'APPROVED', version: 4, packageDataStatus: 'INTAKE_REVIEW', hubIntakeReview: {
    state: 'AWAITING_FINAL_QUOTE', declaredCount: 2, receivedCount: 2, damagedCount: 0,
    priorAmountVnd: '200000', amountVnd: null, missingPackageIds: [], extraPackageIds: [],
  } };
  await page.route('**/hub/orders?**', route => route.fulfill({ json: { items: [current], total: 1, page: 1, pageSize: 25 } }));
  await page.route(`**/hub/orders/${orderId}/intake/quote`, route => {
    expect(route.request().postDataJSON()).toEqual({ version: 4, amountVnd: 125000 });
    expect(route.request().headers()['idempotency-key']).toBeTruthy();
    current = { ...current, version: 5, hubIntakeReview: { ...current.hubIntakeReview!, state: 'AWAITING_FINAL_CUSTOMER', amountVnd: 125000 } };
    return route.fulfill({ status: 201, json: current });
  });
  await page.goto('/hub-orders');
  await expect(page.getByText('Chờ đối soát kiện', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Thông tin ghép chuyến' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Gửi cước đối soát', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/Đã nhận 2\/2 kiện/)).toBeVisible();
  await dialog.getByRole('spinbutton', { name: 'Tổng cước khách phải trả (VND)' }).fill('125000');
  await dialog.getByRole('button', { name: 'Gửi cước', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Chờ khách xác nhận cước cuối', { exact: true })).toBeVisible();
  current = { ...current, version: 6, hubIntakeReview: { ...current.hubIntakeReview!, state: 'AWAITING_CUSTOMER',
    receivedCount: 1, amountVnd: null, missingPackageIds: [packageId] } };
  await page.reload();
  await expect(page.getByText('Thiếu kiện · Chờ khách chọn bổ sung hoặc hủy', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Gửi cước đối soát', exact: true })).toHaveCount(0);
});

async function fixture(page: Page, warehouseRole: boolean, admin = !warehouseRole, lead = false, warehouseLookupGrant = false) {
  let receipt: Receipt | undefined, order: HubOrder | undefined, confirmed = false, firstConfirm = true;
  let regionId: string | null = null;
  let visitingArrived = false, visitingDeparted = false;
  let parkedArrival: string | null = null, homeArrival: string | null = null, initialParked = true;
  const vehicleUsePresence = { locationId: destId, warehousePresentSince: '2026-12-07T01:15:00.000Z' };
  let approvedAt: string | null = null;
  const warehouseRows = warehouses.map(w => ({ ...w, timezone: 'Asia/Ho_Chi_Minh', updatedAt: '2026-12-01T00:00:00.000Z' }));
  const confirmations: Array<{ key: string | undefined; body: unknown }> = [];
  const writes: Array<{ path: string; key: string | undefined; body: unknown }> = [];
  const permissions = warehouseRole ? ['warehouses.read','warehouses.receive','warehouses.release'] : admin
    ? ['orders.read','orders.write','customers.read','warehouses.read','warehouses.manage','branches.read','branches.manage',
      'trips.read','trips.plan','trips.approve','trips.publish','vehicles.read','drivers.read','users.read','users.create','users.lock','settings.read','settings.manage']
    : lead ? ['trips.read', 'trips.approve', 'warehouses.read', 'drivers.read'] : ['orders.read','orders.write','customers.read','warehouses.read','trips.read','trips.plan','trips.publish'];
  await page.addInitScript(() => { sessionStorage.setItem('tms_token', 'test-fixture-token'); });
  await page.route('**/*', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (new URL(request.url()).origin === 'https://hub-ui.test') {
      if (request.resourceType() === 'document') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script defer src="/app.js"></script></body></html>' });
      if (path === '/app.js' || path === '/style.css') return route.fulfill({ contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript', body: await readFile(resolve('node_modules/.cache/hub-browser', path.slice(1))) });
      return route.fulfill({ status: 404, body: '' });
    }
    if (!['fetch','xhr'].includes(request.resourceType())) return route.fulfill({ status: 404, body: '' });
    const response = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const paged = (items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 25 });
    if (path.startsWith('/socket.io')) return response({}, 503);
    if (path === '/auth/profile' || path === '/auth/refresh') {
      const profile = { id: 'fixture-user', username: 'fixture', fullName: 'Tài khoản kiểm thử', role: admin ? 'ADMIN' : warehouseRole ? 'STAFF' : 'DISPATCHER', companyScope: admin,
      locationId: warehouseRole ? sourceId : null, permissions, branches: [{ id: branchId, code: 'HCM', name: 'Chi nhánh HCM' }],
      grants: [{ role: admin ? 'ADMIN' : warehouseRole ? 'WAREHOUSE_OPERATOR' : lead ? 'BRANCH_DISPATCH_LEAD' : 'TRANSPORT_DISPATCHER', scopeType: admin ? 'COMPANY' : warehouseRole ? 'LOCATION' : 'BRANCH', branchId: admin ? null : branchId, locationId: warehouseRole ? sourceId : null, permissions }] };
      if (warehouseLookupGrant) profile.grants.push({ role: 'BRANCH_DISPATCH_LEAD', scopeType: 'BRANCH', branchId, locationId: null, permissions: ['warehouses.read'] });
      return response(path === '/auth/profile' ? profile : { user: profile, accessToken: 'test-fixture-token', expiresAt: new Date(Date.now() + 3600000).toISOString() });
    }
    if (path === '/hub/network/regions') return response([{ id: 'hub-region-north', code: 'NORTH', name: 'Miền Bắc', active: true }]);
    if (path === '/hub/network/branches') return response(paged([{ id: branchId, code: 'HAN', name: 'Chi nhánh thử', active: true, regionId, updatedAt: '2026-12-01T00:00:00.000Z', _count: { managedLocations: 1 } }]));
    if (request.method() === 'PATCH') {
      const body = request.postDataJSON();
      writes.push({ path, key: request.headers()['idempotency-key'], body });
      if (path === `/hub/network/branches/${branchId}/region`) { regionId = body.regionId; return response({ id: branchId, regionId }); }
      if (path === `/hub/network/warehouses/${sourceId}/province`) {
        Object.assign(warehouseRows[0], { provinceCode: body.provinceCode, updatedAt: '2026-12-01T00:00:01.000Z' });
        return response({ id: sourceId, provinceCode: body.provinceCode });
      }
    }
    if (path === '/warehouses/network') return response(paged(warehouseRows));
    if (path === `/warehouses/${sourceId}/receiving-status` && request.method() === 'GET') {
      return response({ full: false, updatedAt: warehouseRows[0].updatedAt });
    }
    if (path === '/customers/lookup') return response(paged([customer]));
    if (path === `/customers/${customerId}`) return response(customer);
    if (path === '/warehouses' && request.method() === 'GET') return response(paged([warehouseRows[0]]));
    if (path === `/warehouses/${sourceId}/vehicles` && new URL(request.url()).searchParams.get('view') === 'parking-overview') {
      return response(paged([
        ...(initialParked ? [{ id: 'parked-vehicle', plateNumber: '43C-100.01', status: 'AVAILABLE',
          warehousePresentSince: '2026-12-07T01:15:00.000Z', updatedAt: '2026-12-07T01:20:00.000Z', source: 'TRIP' }] : []),
        { id: 'new-vehicle', plateNumber: '51C-200.02', status: 'AVAILABLE', warehousePresentSince: parkedArrival,
          updatedAt: parkedArrival ?? '2026-12-07T00:00:00.000Z', source: parkedArrival ? 'WAREHOUSE' : 'LAST_POSITION',
          lastLocationAt: '2026-12-07T00:50:00.000Z' },
        { id: 'home-vehicle', plateNumber: '51C-300.03', status: 'AVAILABLE', warehousePresentSince: homeArrival,
          updatedAt: homeArrival ?? '2026-12-07T00:10:00.000Z', source: homeArrival ? 'WAREHOUSE' : 'REGISTERED_DEPOT', lastLocationAt: null },
      ]));
    }
    if (path === `/warehouses/${sourceId}/vehicles/lookup`) {
      const plate = new URL(request.url()).searchParams.get('plateNumber');
      if (plate === 'Other-01') return response({ state: 'OTHER_WAREHOUSE' });
      if (plate === 'On-trip-02') return response({ state: 'TRIP' });
      return response(plate === '51c 20002' ? { state: 'CHECK_IN', vehicle: {
        id: 'new-vehicle', plateNumber: '51C-200.02', updatedAt: '2026-12-07T00:00:00.000Z',
      } } : { state: 'NOT_FOUND' });
    }
    if (path.endsWith('/intake-invoices')) return response(paged([]));
    if (path.endsWith('/inbound-orders')) {
      const packages = [
        { id: packageId, packageCode: 'PKG-TEST', declaredLengthMm: 300, declaredWidthMm: 200, declaredHeightMm: 100, declaredWeightG: '1000' },
        { id: '00000000-0000-4000-8000-000000000007', packageCode: 'PKG-OTHER', declaredLengthMm: 550, declaredWidthMm: 450, declaredHeightMm: 350, declaredWeightG: '9000' },
      ].filter(pkg => !receipt?.items.some(item => item.packageId === pkg.id));
      return response(paged(packages.length ? [{ id: orderId, orderNumber: 'HUB-TEST', customer: { name: 'Shop thử nghiệm' },
        declaredSenderName: 'Người gửi theo bản khai', destinationWarehouseName: 'Kho nhận mẫu', packages }] : []));
    }
    if (path.endsWith('/packages')) return response(paged(confirmed ? [{ id: packageId, packageCode: 'PKG-TEST', status: 'READY', weightG: '1000', lengthMm: 100, widthMm: 100, heightMm: 100 }] : []));
    if (path.endsWith('/stops')) {
      const query = new URL(request.url()).searchParams;
      expect(query.get('pageBy')).toBe('trip');
      const stops = ['visiting', 'planned'].map((id, index) => {
        const plannedArrivalTime = '2026-12-07T02:00:00.000Z';
        return { id: `stop-${id}`, stopType: 'PICKUP', status: index === 0 && visitingArrived ? 'COMPLETED' : 'PENDING', tasks: [],
          plannedArrivalTime, actualArrivalTime: index === 0 && visitingArrived ? plannedArrivalTime : null,
          actualDepartureTime: index === 0 && visitingDeparted ? '2026-12-07T02:15:00.000Z' : null,
          trip: { id: `trip-${id}`, tripNumber: index === 0 ? 'TRIP-GHE-KHO' : 'TRIP-DU-KIEN',
            version: index === 0 && visitingArrived ? 3 : 2, status: index === 0 ? 'IN_PROGRESS' : 'PLANNED',
            vehicle: { plateNumber: index === 0 ? '43C-111.11' : '43C-222.22', status: index === 0 ? 'ON_TRIP' : 'AVAILABLE' } } };
      });
      return response({ ...paged([...stops, { ...stops[1], id: 'stop-planned-pickup', stopType: 'DEPOT_END' }]), total: 2 });
    }
    if (path === '/warehouses/service-routes') return response(paged([]));
    if (path.endsWith('/receipts') && request.method() === 'GET') {
      const number = new URL(request.url()).searchParams.get('receiptNumber')?.toLowerCase() ?? '';
      return response(paged(receipt?.receiptNumber.toLowerCase().includes(number) ? [receipt] : []));
    }
    if (path.endsWith('/receipts/receipt-test') && receipt) {
      if (request.method() === 'GET') return response(receipt);
      if (request.method() === 'PATCH') {
        const body = request.postDataJSON() as ReceiptInput & { version: number };
        if (receipt.status !== 'DRAFT' || body.version !== receipt.version) return response({ message: 'Phiếu đã thay đổi.' }, 409);
        receipt = { ...receipt, ...body, version: receipt.version + 1 };
        return response(receipt);
      }
    }
    if (path === '/trips') return response([]);
    if (path === '/vehicles/hub-use-approvals') return response(admin ? [{ id: vehicleId, plateNumber: '51C-123.45',
      locationName: 'Kho Đà Lạt', ...vehicleUsePresence, approvedAt, tripNumber: null }] : [], admin ? 200 : 403);
    if (request.method() === 'POST') writes.push({ path, key: request.headers()['idempotency-key'], body: request.postDataJSON() });
    if (path === `/warehouses/${sourceId}/vehicles/parked-vehicle/check-out`) { initialParked = false; return response({}, 201); }
    if (path === `/warehouses/${sourceId}/vehicles/new-vehicle/check-in`) {
      parkedArrival = '2026-12-07T01:30:00.000Z';
      return response({}, 201);
    }
    if (path === `/warehouses/${sourceId}/vehicles/home-vehicle/check-in`) {
      homeArrival = '2026-12-07T01:45:00.000Z';
      return response({}, 201);
    }
    if (path === `/vehicles/${vehicleId}/hub-use-approval` && request.method() === 'POST') {
      if (!admin) return response({ message: 'Không có quyền duyệt' }, 403);
      approvedAt = '2026-12-07T02:00:00.000Z';
      return response({ id: 'approval-test', approvedAt }, 201);
    }
    if (path.endsWith('/receipts') && request.method() === 'POST') {
      const input = request.postDataJSON() as ReceiptInput;
      receipt = { ...input, id: 'receipt-test', receiptNumber: 'WRC-TEST', status: 'DRAFT', version: 1 };
      return response(receipt);
    }
    if (path.endsWith('/receipts/receipt-test/confirm') && request.method() === 'POST') {
      confirmations.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      if (firstConfirm) { firstConfirm = false; return response({ message: 'Kiểm thử: chưa xác nhận, hãy thử lại' }, 409); }
      if (!receipt) return response({ message: 'Không có phiếu' }, 409);
      confirmed = true; receipt = { ...receipt, status: 'CONFIRMED', version: 2, receivedAt: new Date().toISOString() }; return response(receipt);
    }
    if (path === '/hub/orders' && request.method() === 'GET') return response(paged(order ? [order] : []));
    if (path === '/hub/orders' && request.method() === 'POST') { order = makeOrder(request.postDataJSON() as HubOrderInput); return response(order); }
    if (path === `/hub/orders/${orderId}` && order) {
      if (request.method() === 'PATCH') {
        const input = request.postDataJSON() as HubOrderInput & { version: number };
        expect(input.version).toBe(order.version);
        order = { ...makeOrder(input), version: order.version + 1 };
      }
      return response(order);
    }
    if (path === `/hub/orders/${orderId}/warehouse-options` && order) {
      return response({ version: order.version, hasRequestedAddresses: false,
        source: { full: false, options: [] }, destination: { full: false, options: [] } });
    }
    if (path === `/hub/orders/${orderId}/warehouse-quote` && order) return response({ amountVnd: null });
    if (path.startsWith(`/hub/orders/${orderId}/`) && request.method() === 'POST' && order) {
      const input = request.postDataJSON();
      expect(input.version).toBe(order.version);
      if (path.endsWith('/submit')) order.reviewStatus = 'SUBMITTED';
      else if (path.endsWith('/review')) order.reviewStatus = input.decision;
      else if (path.endsWith('/confirm-service')) { order.status = 'CONFIRMED'; order.serviceConfirmedAt = new Date().toISOString(); }
      order.version++; return response(order);
    }
    return response({ message: `Endpoint fixture chưa khai báo: ${path}` }, 404);
  });
  return { confirmations, writes, getOrder: () => order, setOrder: (value: HubOrder) => { order = value; },
    getReceipt: () => receipt, setReceipt: (value: Receipt) => { receipt = value; },
    setVisitProgress: (stage: 'arrived' | 'departed') => { visitingArrived = true; visitingDeparted = stage === 'departed'; } };
}

test('reuses the save command after a lost response and hides the saved package after reload', async ({ page }) => {
  const state = await fixture(page, true);
  const draftsByKey = new Map<string, Receipt>();
  const submittedKeys: string[] = [];
  await page.route(url => url.pathname === `/warehouses/${sourceId}/receipts`, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const key = route.request().headers()['idempotency-key'];
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    submittedKeys.push(key);
    const input = route.request().postDataJSON() as ReceiptInput;
    let saved = draftsByKey.get(key);
    if (saved) expect(saved.notes).toBe(input.notes);
    else {
      saved = { ...input, id: `receipt-${draftsByKey.size + 1}`, receiptNumber: 'WRC-TEST', status: 'DRAFT', version: 1 };
      draftsByKey.set(key, saved);
      state.setReceipt(saved);
    }
    if (submittedKeys.length === 1) return route.abort('failed');
    return route.fulfill({ status: 201, json: saved });
  });

  const openReceipt = async (packageCode: string, notes: string) => {
    await page.getByRole('button', { name: 'Chọn kiện lập phiếu nhận', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'Chọn các kiện đang được bàn giao' });
    await picker.getByRole('row').filter({ hasText: packageCode }).getByRole('checkbox').check();
    await picker.getByRole('button', { name: 'Lập phiếu kiểm đếm', exact: true }).click();
    await page.getByLabel('Ghi chú phiếu').fill(notes);
  };
  const dialog = page.getByRole('dialog', { name: 'Kiểm đếm hàng vào kho nguồn' });
  const save = dialog.getByRole('button', { name: 'Lưu phiếu kiểm đếm' });
  await page.goto('/warehouses');
  await openReceipt('PKG-TEST', 'Đối chiếu khi gián đoạn');
  await save.click();
  await expect(dialog.getByRole('alert').filter({ hasText: /kết nối|Network Error/i })).toBeVisible();
  expect(draftsByKey.size).toBe(1);

  await save.click();
  await expect(dialog).toBeHidden();
  expect(submittedKeys).toEqual([submittedKeys[0], submittedKeys[0]]);
  expect(draftsByKey.size).toBe(1);

  await page.reload();
  await openReceipt('PKG-OTHER', 'Đối chiếu khi gián đoạn');
  expect(draftsByKey.size).toBe(1);
  await save.click();
  await expect(dialog).toBeHidden();
  expect(submittedKeys[2]).not.toBe(submittedKeys[0]);
  expect(draftsByKey.size).toBe(2);
});

test('loads an old monitoring URL with its supported filters only', async ({ page }) => {
  await fixture(page, false);
  await page.addInitScript(id => sessionStorage.setItem('tms_branch:fixture-user', id), branchId);
  const queries: Record<string, string>[] = [];
  await page.route(url => url.pathname === '/trip-monitoring', route => {
    const params = new URL(route.request().url()).searchParams;
    queries.push(Object.fromEntries(params));
    if (params.has('tab')) return route.fulfill({ status: 400, json: { message: 'Tham số không được hỗ trợ' } });
    return route.fulfill({ json: { fetchedAt: '2026-12-01T00:00:00.000Z', items: [], total: 0, page: 2, pageSize: 20 } });
  });
  await page.goto('/trips?tab=history&status=PLANNED&page=2');
  await expect(page.getByRole('table')).toBeVisible();
  await expect.poll(() => queries[0]).toEqual({ status: 'PLANNED', page: '2', pageSize: '20', branchId });
  await page.getByRole('button', { name: 'Tải lại', exact: true }).click();
  await expect.poll(() => queries.length).toBeGreaterThanOrEqual(2);
  expect(queries.every(query => query.tab === undefined && query.status === 'PLANNED')).toBe(true);
});

test('monitoring only scrolls the dispatcher table when the columns cannot fit', async ({ page }) => {
  await fixture(page, false);
  await page.route(url => url.pathname === '/trip-monitoring', route => route.fulfill({
    json: { fetchedAt: '2026-12-01T00:00:00Z', items: [], total: 0, page: 1, pageSize: 20 },
  }));
  await page.goto('/trips');
  await expect(page.locator('.trip-monitor-list-footer')).toBeVisible();
  const table = page.locator('.trip-monitor-table');
  const content = table.locator('.ant-table-content');
  const search = page.getByPlaceholder('Tìm mã chuyến, biển số, tài xế');
  await search.fill('Đang nhập');

  for (const width of [1396, 1406, 1920, 1000, 1396]) {
    await page.setViewportSize({ width, height: 760 });
    await expect(content).toHaveCSS('overflow-x', width === 1000 ? 'auto' : 'visible');
    await expect.poll(() => content.evaluate(element => element.scrollWidth > element.clientWidth + 1))
      .toBe(width === 1000);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(1);
    await expect(search).toHaveValue('Đang nhập');
  }
});

test('monitoring refreshes in the background without resetting the dispatcher list', async ({ page }) => {
  await fixture(page, false);
  await page.clock.install();
  let release = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const initialTime = '2026-12-01T00:00:00Z';
  const recoveredTime = '2026-12-01T00:02:00Z';
  await page.route(url => url.pathname === '/trip-monitoring', async route => {
    calls++;
    if (calls === 2) {
      await pending;
      return route.fulfill({ status: 503, json: { message: 'Tạm thời gián đoạn' } });
    }
    return route.fulfill({ json: { fetchedAt: calls === 1 ? initialTime : recoveredTime, items: [], total: 0, page: 1, pageSize: 20 } });
  });
  await page.goto('/trips');
  const empty = page.getByText('Chưa có chuyến trong phạm vi này');
  await expect(empty).toBeVisible();
  const renderedTime = page.locator('.trip-monitor-list-footer time');
  await expect(renderedTime).toHaveAttribute('datetime', initialTime);
  const search = page.getByPlaceholder('Tìm mã chuyến, biển số, tài xế');
  await search.fill('Đang nhập');
  await page.getByRole('button', { name: 'Bộ lọc' }).click();
  await search.focus();
  await page.clock.fastForward(16000);
  expect(calls).toBe(1);
  await page.clock.fastForward(45000);
  await expect.poll(() => calls).toBe(2);
  try {
    await expect(page.locator('.trip-monitor-actions .ant-btn-loading')).toHaveCount(0, { timeout: 1000 });
    await expect(empty).toBeVisible();
  } finally { release(); }
  await expect(page.getByText(/Tạm thời gián đoạn/)).toBeVisible();
  await expect(empty).toBeVisible();
  await page.clock.fastForward(31000);
  await expect.poll(() => calls).toBe(3);
  await expect(page.getByText(/Tạm thời gián đoạn/)).toHaveCount(0);
  await expect(renderedTime).toHaveAttribute('datetime', initialTime);
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('Đang nhập');
  await expect(page.getByRole('combobox', { name: 'Lọc tài xế' })).toBeVisible();
  await page.getByRole('button', { name: 'Tải lại', exact: true }).click();
  await expect(renderedTime).toHaveAttribute('datetime', recoveredTime);
});

test('monitoring coalesces trip events while a list request is pending and clears revoked data', async ({ page }) => {
  await fixture(page, false);
  await page.addInitScript(id => sessionStorage.setItem('tms_branch:fixture-user', id), branchId);
  let send: ((event: string) => void) | undefined;
  await page.routeWebSocket('wss://hub-api.test/socket.io/**', socket => {
    socket.send('0{"sid":"qa-engine","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}');
    socket.onMessage(raw => {
      if (typeof raw !== 'string') return;
      if (raw.startsWith('40')) socket.send('40{"sid":"qa-monitoring"}');
      const join = /^42(\d+)\["join:branch","([^"\n]+)"\]$/.exec(raw);
      if (join) {
        expect(join[2]).toBe(branchId);
        send = event => socket.send('42' + JSON.stringify([event, { id: 'trip', version: 2 }]));
        socket.send(`43${join[1]}[{"ok":true}]`);
      }
    });
  });
  let calls = 0;
  let release = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route(url => url.pathname === '/trip-monitoring', async route => {
    const call = ++calls;
    if (call === 1) await pending;
    if (call > 2) return route.fulfill({ status: 403, json: { message: 'Đã thu hồi quyền' } });
    return route.fulfill({ json: { fetchedAt: '2026-12-01T00:00:00Z', items: [], total: 0,
      activeReportTotal: call, page: 1, pageSize: 20 } });
  });
  await page.goto('/trips?status=PLANNED');
  await expect(page.getByText('Đã kết nối cập nhật')).toBeVisible();
  await expect.poll(() => calls).toBe(1);
  send?.('trip:updated');
  send?.('trip:updated');
  // Hold the first response beyond the socket debounce interval.
  await page.waitForTimeout(400);
  expect(calls).toBe(1);
  release();
  await expect(page.getByText('2 chưa đóng')).toBeVisible();
  await expect(page).toHaveURL(/status=PLANNED/);
  send?.('scope:revoked');
  await expect(page.getByText('Đã thu hồi quyền')).toBeVisible();
  await expect(page.getByText('2 chưa đóng')).toHaveCount(0);
});

test('monitoring keeps Admin input through session refreshes that leave trip access unchanged', async ({ page }) => {
  await fixture(page, false);
  await page.clock.install();
  let renewals = 0;
  let tripAccess = true;
  let customerAccess = false;
  await page.route('**/auth/refresh', route => {
    const renewal = ++renewals;
    const permissions = !tripAccess ? ['orders.read'] : renewal % 2 === 0 ? ['trips.publish', 'trips.read'] : ['trips.read', 'trips.publish'];
    if (customerAccess) permissions.push('customers.read');
    const user = {
      id: 'fixture-user', username: 'fixture', fullName: 'Tài khoản kiểm thử', role: 'ADMIN', companyScope: true,
      branches: [{ id: branchId, code: 'HCM', name: 'Chi nhánh HCM' }], permissions,
      grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions }],
    };
    return route.fulfill({ json: { user, accessToken: `fixture-token-${renewal}` } });
  });
  await page.route(url => url.pathname === '/trip-monitoring', route => route.fulfill({ json: {
    fetchedAt: '2026-12-01T00:00:00Z', items: [], total: 0, page: 1, pageSize: 20,
  } }));
  await page.goto('/trips');
  await expect(page.getByText('Chưa có chuyến trong phạm vi này')).toBeVisible();
  await page.getByRole('button', { name: 'Bộ lọc' }).click();
  const search = page.getByRole('searchbox', { name: 'Tìm mã chuyến, biển số, tài xế' });
  await search.fill('TRIP-đang nhập');

  for (const trigger of [
    () => page.evaluate(() => window.dispatchEvent(new Event('focus'))),
    () => page.clock.fastForward(61_000),
    () => {
      customerAccess = true;
      return page.evaluate(() => window.dispatchEvent(new Event('focus')));
    },
    () => {
      customerAccess = false;
      return page.evaluate(() => window.dispatchEvent(new Event('focus')));
    },
  ]) {
    const nextRenewal = renewals + 1;
    await trigger();
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('tms_token'))).toBe(`fixture-token-${nextRenewal}`);
    await expect(search).toHaveValue('TRIP-đang nhập');
    await expect(search).toBeFocused();
    await expect(page.getByRole('combobox', { name: 'Lọc tài xế' })).toBeVisible();
  }
  tripAccess = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('Không có quyền truy cập trong phạm vi đang chọn')).toBeVisible();
  await expect(search).toHaveCount(0);
});

test('monitoring distinguishes loading, empty and unavailable trip lists', async ({ page }) => {
  await fixture(page, false);
  let release = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  let unavailable = false;
  await page.route(url => url.pathname === '/trip-monitoring', async route => {
    await pending;
    if (unavailable) return route.fulfill({ status: 503, json: { message: 'Tạm thời gián đoạn' } });
    return route.fulfill({ json: { fetchedAt: '2026-12-01T00:00:00.000Z', items: [], total: 0, page: 1, pageSize: 20 } });
  });
  await page.goto('/trips');
  await expect(page.getByText('Đang tải danh sách chuyến…')).toBeVisible();
  await expect(page.getByText('Chưa có chuyến trong phạm vi này')).toHaveCount(0);
  release();
  await expect(page.getByText('Chưa có chuyến trong phạm vi này')).toBeVisible();
  unavailable = true;
  await page.getByRole('button', { name: 'Tải lại', exact: true }).click();
  await expect(page.getByText('Chưa tải được danh sách chuyến')).toBeVisible();
  await expect(page.getByText('Chưa có chuyến trong phạm vi này')).toHaveCount(0);
});

test('monitoring does not reload the document or fade out when a module preload fails', async ({ page }) => {
  await fixture(page, false);
  let documentRequests = 0;
  page.on('request', request => {
    if (request.resourceType() === 'document' && new URL(request.url()).pathname === '/trips') documentRequests++;
  });
  await page.route(url => url.pathname === '/trip-monitoring', route => route.fulfill({ json: {
    fetchedAt: '2026-12-01T00:00:00Z', items: [], total: 0, page: 1, pageSize: 20,
  } }));
  await page.goto('/trips');
  await expect(page.getByText('Chưa có chuyến trong phạm vi này')).toBeVisible();
  await expect(page.locator('.trip-monitor')).toHaveCSS('animation-name', 'none');
  const input = page.getByRole('searchbox', { name: 'Tìm mã chuyến, biển số, tài xế' });
  await input.fill('TRIP-đang nhập');
  await page.evaluate(() => {
    window.dispatchEvent(Object.assign(new Event('vite:preloadError'), {
      payload: new Error('Failed to fetch dynamically imported module: https://hub-ui.test/assets/TripMonitoringPage.js'),
    }));
  });
  await expect(input).toHaveValue('TRIP-đang nhập');
  await expect(input).toBeFocused();
  expect(documentRequests).toBe(1);
});

test('refreshes a concurrent receipt edit without discarding local input or overwriting untouched fields', async ({ page }) => {
  const state = await fixture(page, true);
  const original: Receipt = { id: 'receipt-test', receiptNumber: 'WRC-TEST', status: 'DRAFT', version: 1,
    receiptType: 'FROM_SHIPPER', notes: 'Ghi chú ban đầu', items: [{ packageId, result: 'PENDING' }] };
  state.setReceipt(original);
  await page.goto('/warehouses');
  await page.getByRole('button', { name: 'Quản lý phiếu kiểm đếm' }).click();
  await page.getByRole('button', { name: 'Sửa kiểm đếm' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sửa phiếu WRC-TEST' });
  const notes = dialog.getByLabel('Ghi chú phiếu');
  const save = dialog.getByRole('button', { name: 'Lưu phiếu kiểm đếm' });
  await notes.fill('Ghi chú đang nhập');
  state.setReceipt({ ...original, version: 2, notes: 'Ghi chú đã lưu', handedOverByName: 'Nhân viên bàn giao' });
  await save.click();
  await expect(save).toBeDisabled();
  await dialog.getByRole('button', { name: 'Tải bản mới' }).click();
  await expect(dialog.getByText('Ghi chú phiếu · Bản đã lưu: Ghi chú đã lưu')).toBeVisible();
  await expect(notes).toHaveValue('Ghi chú đang nhập');
  await expect(dialog.getByLabel('Người bàn giao')).toHaveValue('Nhân viên bàn giao');
  await expect(save).toBeDisabled();
  await dialog.getByRole('button', { name: 'Đã đối chiếu' }).click();
  await save.click();
  await expect(dialog).toBeHidden();
  expect(state.writes.filter(write => write.path.endsWith('/receipts/receipt-test')).map(write => write.body))
    .toMatchObject([{ version: 1 }, { version: 2, notes: 'Ghi chú đang nhập', handedOverByName: 'Nhân viên bàn giao' }]);
  expect(state.getReceipt()).toMatchObject({ version: 3, notes: 'Ghi chú đang nhập', handedOverByName: 'Nhân viên bàn giao' });
});

test.describe('warehouse time with a UTC browser', () => {
  test.use({ timezoneId: 'UTC' });

  test('shows planned arrival, actual arrival and departure in the warehouse timezone', async ({ page }) => {
    const { setVisitProgress } = await fixture(page, true);
    await page.goto('/warehouses');
    await page.getByRole('tab', { name: 'Chuyến tại kho' }).click();
    await page.getByRole('button', { name: 'Điểm dừng chuyến TRIP-GHE-KHO', exact: true }).click();
    const stop = page.getByRole('region', { name: 'Điểm dừng tại kho của TRIP-GHE-KHO', exact: true });
    await expect(stop.getByText('Kế hoạch đến 09:00:00 7/12/2026')).toBeVisible();
    await expect(stop.getByText('Thực đến chưa xác nhận')).toBeVisible();
    setVisitProgress('arrived');
    await page.getByRole('button', { name: 'Tải lại chuyến tại kho' }).click();
    await expect(stop.getByText('Thực đến 09:00:00 7/12/2026')).toBeVisible();
    setVisitProgress('departed');
    await page.getByRole('button', { name: 'Tải lại chuyến tại kho' }).click();
    await expect(stop.getByText('Thực rời 09:15:00 7/12/2026')).toBeVisible();
  });
});

test('automatic dispatch counts drivers at the start time selected on screen', async ({ page }) => {
  await fixture(page, false);
  await page.addInitScript(id => sessionStorage.setItem('tms_branch:fixture-user', id), branchId);
  await page.clock.setFixedTime(new Date('2026-12-13T03:00:00Z'));
  await page.route('https://hub-api.test/branches', route => route.fulfill({ json: [
    { id: branchId, code: 'HCM', name: 'Chi nhánh HCM', timezone: 'Asia/Ho_Chi_Minh', active: true },
  ] }));
  const nextShift = '2026-12-13T23:00:00.000Z';
  const starts: string[] = [];
  await page.route(url => url.pathname === '/drivers/available', route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get('branchId')).toBe(branchId);
    const at = query.get('at');
    if (at) starts.push(at);
    return route.fulfill({ json: at === nextShift ? [{ id: 'next-shift-driver' }] : [] });
  });
  await page.goto('/dispatch-auto');
  const count = page.locator('.ant-card').filter({ hasText: 'Tài xế khả dụng' });
  await expect(count).toContainText(/1\s*tài xế/);
  const start = page.getByLabel('Ngày, giờ khởi hành yêu cầu');
  await expect(start).toHaveValue('14/12/2026 06:00');
  expect(starts).toContain(nextShift);
  await start.click();
  await page.getByText('Bây giờ', { exact: true }).click();
  await expect(count).toContainText(/0\s*tài xế/);
  expect(starts).toContain('2026-12-13T03:00:00.000Z');
});

test('Admin keeps automatic dispatch and cannot open the retired publishing page', async ({ page }) => {
  await fixture(page, false);
  await page.goto('/dispatch-publish?trip=qa-planned-trip');
  await expect(page.getByText('Không có quyền truy cập trong phạm vi đang chọn', { exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Phát hành lại chuyến', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Phát hành lại chuyến', exact: true })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Điều phối tự động', exact: true }).click();
  await expect(page).toHaveURL(/\/dispatch-auto$/);
});

test('Admin cannot open manual planning or fetch its inputs', async ({ page }) => {
  await fixture(page, false);
  let shiftRequests = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/drivers/manual-shift-requests') shiftRequests++;
  });
  await page.goto('/dispatch-manual');
  await expect(page.getByText('Không có quyền truy cập trong phạm vi đang chọn', { exact: true })).toBeVisible();
  await expect(page.getByText('Yêu cầu ca bổ sung đã gửi', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Yêu cầu duyệt ca bổ sung')).toHaveCount(0);
  expect(shiftRequests).toBe(0);
});

test('Admin opens and approves a supplemental shift from fleet management', async ({ page }) => {
  await fixture(page, false);
  await page.addInitScript(id => sessionStorage.setItem('tms_branch_id', id), branchId);
  let decision: { body: unknown; key: string | undefined } | undefined;
  await page.route(url => url.pathname === '/drivers/manual-shift-requests', route => route.fulfill({
    json: decision ? [] : [{ id: 'manual-shift', driver: { fullName: 'Tài xế bổ sung' }, warehouse: { name: 'Kho Sóng Thần' },
      startsAt: '2026-12-15T09:00:00.000Z', endsAt: '2026-12-15T12:00:00.000Z', reason: 'Tăng ca giao hàng' }],
  }));
  await page.route(url => url.pathname === '/drivers/manual-shift-requests/manual-shift/decision', route => {
    decision = { body: route.request().postDataJSON(), key: route.request().headers()['idempotency-key'] };
    return route.fulfill({ status: 201, json: {} });
  });
  await page.goto('/fleet?kind=approvals');
  await expect(page.getByText('Tài xế bổ sung', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Duyệt ca', exact: true }).click();
  await expect(page.getByText('Tài xế có thể nhận việc tại kho đúng giờ?')).toBeVisible();
  await page.getByRole('tooltip').getByRole('button', { name: 'Duyệt ca', exact: true }).click();
  await expect(page.getByText('Đã duyệt ca bổ sung')).toBeVisible();
  expect(decision).toEqual({ body: { branchId, decision: 'APPROVED', readyAtWarehouse: true }, key: expect.any(String) });
});

test('Admin requests a supplemental shift only for eligible drivers and reloads the queue', async ({ page }) => {
  await fixture(page, false);
  await page.addInitScript(id => sessionStorage.setItem('tms_branch_id', id), branchId);
  const requestBody = { branchId, warehouseId: sourceId, driverId: 'driver-needs-shift',
    startsAt: '2027-01-05T01:00:00.000Z', endsAt: '2027-01-05T04:00:00.000Z', reason: 'Bổ sung ca đầu ngày' };
  let submitted = false;
  await page.route(url => url.pathname === '/drivers/manual-planning', route => {
    const query = new URL(route.request().url()).searchParams;
    expect(Object.fromEntries(query)).toEqual({ branchId, warehouseId: sourceId, at: requestBody.startsAt, until: requestBody.endsAt });
    return route.fulfill({ json: [
      { id: 'covered-driver', fullName: 'Tài xế đã có ca', eligibility: 'COVERED' },
      { id: requestBody.driverId, fullName: 'Tài xế cần ca', eligibility: 'NEEDS_SHIFT' },
    ] });
  });
  await page.route(url => url.pathname === '/drivers/manual-shift-requests', route => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual(requestBody);
      expect(route.request().headers()['idempotency-key']).toMatch(/^[a-f0-9-]{36}$/);
      submitted = true;
      return route.fulfill({ json: { id: 'requested-shift' }, status: 201 });
    }
    return route.fulfill({ json: submitted ? [{ ...requestBody, id: 'requested-shift',
      driver: { fullName: 'Tài xế cần ca' }, warehouse: { name: 'Kho HCM' } }] : [] });
  });
  await page.goto('/fleet?kind=approvals');
  await page.getByRole('button', { name: 'Yêu cầu bổ sung ca', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Yêu cầu bổ sung ca tài xế' });
  await expect(form.getByRole('button', { name: 'Tìm tài xế cần bổ sung ca' })).toBeDisabled();
  await form.getByRole('combobox', { name: 'Kho nhận việc' }).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: 'HCM — Kho HCM' }).click();
  const dates = form.locator('.ant-picker-range input');
  await dates.nth(0).fill('05/01/2027 08:00');
  await dates.nth(0).press('Enter');
  await dates.nth(1).fill('05/01/2027 11:00');
  await dates.nth(1).press('Enter');
  await form.getByRole('button', { name: 'Tìm tài xế cần bổ sung ca' }).click();
  await form.getByRole('combobox', { name: 'Tài xế cần bổ sung ca' }).click();
  const options = page.locator('.ant-select-dropdown:visible .ant-select-item-option');
  await expect(options).toHaveCount(1);
  await options.filter({ hasText: 'Tài xế cần ca' }).click();
  await form.getByLabel('Lý do bổ sung ca').fill(requestBody.reason);
  await form.getByRole('button', { name: 'Gửi yêu cầu duyệt ca' }).click();
  await expect(form).toBeHidden();
  await expect(page.getByRole('row').filter({ hasText: requestBody.reason })).toBeVisible();
});

test('Admin approves one vehicle use from the confirmed warehouse', async ({ page }) => {
  const { writes } = await fixture(page, false);
  await page.addInitScript(id => sessionStorage.setItem('tms_branch_id', id), branchId);
  await page.route(url => url.pathname === '/drivers/manual-shift-requests', route => route.fulfill({ json: [] }));
  await page.goto('/fleet?kind=approvals');
  const table = page.getByRole('table').filter({ hasText: '51C-123.45' });
  await expect(table.getByText('Kho Đà Lạt')).toBeVisible();
  await table.getByRole('button', { name: 'Duyệt một chuyến' }).click();
  await page.getByRole('button', { name: 'Duyệt', exact: true }).click();
  await expect(table.getByText('Đã duyệt một chuyến')).toBeVisible();
  expect(writes.filter(call => call.path === `/vehicles/${vehicleId}/hub-use-approval`)).toEqual([{
    path: `/vehicles/${vehicleId}/hub-use-approval`, key: expect.any(String),
    body: { locationId: destId, warehousePresentSince: '2026-12-07T01:15:00.000Z' },
  }]);
  await page.reload();
  await expect(table.getByText('Đã duyệt một chuyến')).toBeVisible();
});

test('order filters send warehouse/status/date criteria and reset paging with mock API', async ({ page }) => {
  await fixture(page, false);
  await page.goto('/hub-orders');
  await expect(page.getByRole('button', { name: 'Tạo yêu cầu liên kho' })).toHaveCount(0);
  await expect(page.getByLabel('Phạm vi yêu cầu')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Lọc kho đích' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Kho: trước|Kho: sau/ })).toHaveCount(0);
  await page.getByPlaceholder('Mã đơn hoặc tên khách').fill('SHOP-SEARCH');
  await page.getByLabel('Tạo từ ngày', { exact: true }).fill('2026-12-01');
  await page.getByLabel('Đến trước ngày', { exact: true }).fill('2026-12-02');
  await page.getByRole('combobox', { name: 'Trạng thái', exact: true }).press('ArrowDown');
  await page.getByRole('combobox', { name: 'Trạng thái', exact: true }).press('Enter');
  await page.getByRole('combobox', { name: 'Lọc kho nguồn', exact: true }).press('ArrowDown');
  await expect(page.getByText(/HCM.*Kho HCM/).last()).toBeVisible();
  await page.getByRole('combobox', { name: 'Lọc kho nguồn', exact: true }).press('Enter');
  const requested = page.waitForRequest(request => new URL(request.url()).pathname === '/hub/orders' && new URL(request.url()).searchParams.get('search') === 'SHOP-SEARCH');
  await page.getByRole('button', { name: 'Lọc đơn', exact: true }).click();
  const query = new URL((await requested).url()).searchParams;
  expect(query.get('page')).toBe('1');
  expect(query.get('status')).toBe('DRAFT'); expect(query.get('sourceLocationId')).toBe(sourceId);
  expect(query.get('createdFrom')).toBe('2026-11-30T17:00:00.000Z'); expect(query.get('createdTo')).toBe('2026-12-01T17:00:00.000Z');
  const reset = page.waitForRequest(request => new URL(request.url()).pathname === '/hub/orders' && !new URL(request.url()).searchParams.has('search'));
  await page.getByRole('button', { name: 'Xóa bộ lọc', exact: true }).click();
  await reset;
  await expect(page.getByPlaceholder('Mã đơn hoặc tên khách')).toHaveValue('');
  await page.setViewportSize({ width: 390, height: 844 });
  const filters = page.getByRole('form', { name: 'Bộ lọc đơn hàng' });
  await expect(filters.getByRole('button', { name: 'Lọc đơn' })).toBeVisible();
  expect(await filters.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(await filters.evaluate(el => el.clientWidth));
});

test('READY from another branch shows only its planning summary and opens it without requesting the original order', async ({ page }) => {
  await fixture(page, false);
  await page.addInitScript(id => sessionStorage.setItem('tms_branch:fixture-user', id), branchId);
  const order: HubReadyOrder = {
    id: orderId, orderNumber: 'HUB-OTHER-BRANCH', branchId: warehouses[1].managingBranchId,
    totalPackages: 1, totalWeightKg: 1, totalVolumeM3: 0.001,
    stops: [warehouses[1], warehouses[0]].map((warehouse, index) => ({
      id: 'ready-stop-' + index, type: index ? 'DELIVERY' : 'PICKUP', sequence: index + 1,
      locationId: warehouse.id, warehouseCode: warehouse.code, warehouseName: warehouse.name,
      address: warehouse.address, latitude: warehouse.latitude, longitude: warehouse.longitude,
      windowStart: null, windowEnd: null, serviceDurationMinutes: 10,
    })),
    packages: [{ id: packageId, packageCode: 'PKG-READY', lengthMm: 100, widthMm: 100, heightMm: 100, weightG: '1000' }],
  };
  await page.route('https://hub-api.test/hub/orders/ready**', route => route.fulfill({
    json: { items: [order], total: 1, page: 1, pageSize: 25 },
  }));
  const originalRequests: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/hub/orders/' + orderId)) originalRequests.push(path);
  });
  await page.goto('/hub-orders');
  const readyToggle = page.getByRole('button', { name: 'Đơn sẵn sàng toàn mạng' });
  await readyToggle.click();
  await expect(readyToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByPlaceholder('Mã đơn', { exact: true })).toBeVisible();
  await expect(page.getByText('HUB-OTHER-BRANCH', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Sửa bản khai|Hủy yêu cầu|Duyệt yêu cầu/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Thông tin ghép chuyến' }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByText('PKG-READY', { exact: true })).toBeVisible();
  await expect(drawer.getByText('100 × 100 × 100', { exact: true })).toBeVisible();
  await expect(drawer.getByText('Chưa có giờ kết thúc', { exact: false })).toHaveCount(2);
  expect(originalRequests).toEqual([]);
});

test('admin configures a route tariff from an approved trip estimate', async ({ page }) => {
  await fixture(page, false, true);
  const updatedAt = '2026-12-15T01:00:00.000Z';
  const routeData = { id: 'route-fixture', sourceLocationId: sourceId, destinationLocationId: destId,
    effectiveFrom: '2026-01-01T00:00:00Z', effectiveTo: null, active: true, updatedAt };
  await page.route('https://hub-api.test/warehouses/service-routes**', route => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON();
      expect(body).toEqual({ referenceTripNumber: 'TRIP-QA', referenceLoadKg: 1000, minimumVnd: 90000,
        volumetricKgPerM3: 250, expectedUpdatedAt: updatedAt });
      expect(route.request().headers()['idempotency-key']).toBeTruthy();
      return route.fulfill({ json: { ...routeData, freightTariff: { ...body, operatingCostVnd: 3000000 } } });
    }
    return route.fulfill({ json: { items: [routeData], total: 1, page: 1, pageSize: 25 } });
  });
  await page.goto('/warehouses');
  await page.getByRole('tab', { name: 'Tuyến phục vụ toàn mạng' }).click();
  await page.getByRole('button', { name: 'Biểu cước', exact: true }).click();
  await page.getByLabel('Mã chuyến tham chiếu').fill('TRIP-QA');
  await page.getByLabel('Khối lượng tính cước tham chiếu (kg)').fill('1000');
  await page.getByLabel('Cước tối thiểu mỗi đơn (VND)').fill('90000');
  await page.getByLabel('Hệ số quy đổi (kg/m³)').fill('250');
  await page.getByRole('button', { name: 'Lưu biểu cước' }).click();
  await expect(page.getByText(/Đơn giá 3\.000 ₫\/kg/)).toBeVisible();
});

test('route effectivity saves with version, preserves retry key after conflict and survives reload with mock API', async ({ page }) => {
  await fixture(page, false, true);
  const routeData = { id: 'route-fixture', sourceLocationId: sourceId, destinationLocationId: destId, effectiveFrom: '2026-01-01T00:00:00Z', effectiveTo: null, active: true, updatedAt: '2026-12-01T00:00:00.000Z' };
  const patches: Array<{ key?: string; body: unknown }> = [];
  await page.route('https://hub-api.test/warehouses/service-routes**', async route => {
    const request = route.request(), query = new URL(request.url()).searchParams;
    if (request.method() === 'PATCH') {
      patches.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      if (patches.length === 1) return route.fulfill({ status: 409, json: { message: 'Tuyến còn chuyến cần xử lý' } });
      routeData.active = false; routeData.updatedAt = '2026-12-01T00:00:01.000Z';
      return route.fulfill({ json: routeData });
    }
    const items = query.get('status') === 'all' || routeData.active ? [routeData] : [];
    return route.fulfill({ json: { items, total: items.length, page: 1, pageSize: 25 } });
  });
  await page.goto('/warehouses');
  await page.getByRole('tab', { name: 'Tuyến phục vụ toàn mạng', exact: true }).click();
  await page.getByRole('button', { name: 'Đổi hiệu lực', exact: true }).click();
  await page.getByRole('switch', { name: 'Cho phép sử dụng', exact: true }).click();
  await page.getByLabel('Lý do thay đổi', { exact: true }).fill('Đóng tuyến thử');
  await page.getByRole('button', { name: 'Lưu hiệu lực tuyến', exact: true }).click();
  await expect(page.getByText('Tuyến còn chuyến cần xử lý', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Lý do thay đổi', { exact: true })).toHaveValue('Đóng tuyến thử');
  await expect(page.getByRole('button', { name: 'Lưu hiệu lực tuyến', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Lưu hiệu lực tuyến', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(patches).toHaveLength(2); expect(patches[0].key).toBe(patches[1].key);
  expect(patches[1].body).toMatchObject({ active: false, reason: 'Đóng tuyến thử', expectedUpdatedAt: '2026-12-01T00:00:00.000Z' });
  await page.reload(); await page.getByRole('tab', { name: 'Tuyến phục vụ toàn mạng', exact: true }).click();
  await page.getByRole('combobox', { name: 'Lọc hiệu lực tuyến', exact: true }).press('ArrowDown');
  await page.getByText('Tất cả tuyến', { exact: true }).last().click();
  await expect(page.getByRole('cell', { name: 'Đã ngừng', exact: true })).toBeVisible();
});

test('warehouse search uses the API, resets pagination and clears the filter', async ({ page }) => {
  await fixture(page, false, true);
  const requests: Array<{ search: string | null; page: string | null }> = [];
  await page.route('https://hub-api.test/warehouses?*', route => {
    const query = new URL(route.request().url()).searchParams;
    const current = query.get('page');
    const search = query.get('search');
    requests.push({ search, page: current });
    const items = search ? warehouses.filter(w => [w.name, w.address].some(s => s.includes(search))) : [warehouses[current === '2' ? 1 : 0]];
    return route.fulfill({ json: { items, total: search ? items.length : 26, page: Number(current), pageSize: 25 } });
  });
  await page.goto('/warehouses');
  await page.getByTitle('2', { exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Kho Đà Lạt', exact: true })).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Tìm theo tên kho hoặc địa chỉ' });
  await search.fill('  nguồn HCM  ');
  await search.press('Enter');
  await expect(page.getByRole('cell', { name: 'Kho HCM', exact: true })).toBeVisible();
  expect(requests.at(-1)).toEqual({ search: 'nguồn HCM', page: '1' });
  await search.fill('Kho không có');
  await page.getByRole('button', { name: 'Tìm kiếm', exact: true }).click();
  await expect(page.getByText('Không tìm thấy kho phù hợp')).toBeVisible();
  await page.getByRole('button', { name: 'close-circle' }).click();
  await expect(page.getByRole('cell', { name: 'Kho HCM', exact: true })).toBeVisible();
  expect(requests.at(-1)).toEqual({ search: null, page: '1' });
});

test('admin opens the selected warehouse configuration over the list and can switch warehouses', async ({ page }) => {
  await fixture(page, false, true);
  await page.route('https://hub-api.test/warehouses?*', route => route.fulfill({ json: {
    items: [{ ...warehouses[0], workStartTime: '07:00', workEndTime: '17:00' }, warehouses[1]], total: 2, page: 1, pageSize: 25,
  } }));
  await page.goto('/warehouses');
  const actions = page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'Kho HCM', exact: true }) })
    .getByRole('button', { name: /^(Xem cấu hình kho|Cập nhật|Ngừng hoạt động)$/ });
  await expect(actions).toHaveCount(3);
  const layout = await actions.evaluateAll(nodes => nodes.map(node => ({
    text: node.textContent?.trim(), top: Math.round(node.getBoundingClientRect().top),
  })));
  expect(layout.map(item => item.text)).toEqual(['', '', '']);
  expect(new Set(layout.map(item => item.top)).size).toBe(1);
  const open = page.getByRole('button', { name: 'Xem cấu hình kho', exact: true });
  await open.first().hover();
  await expect(page.getByRole('tooltip')).toHaveText('Xem cấu hình kho');
  await open.first().click();
  const first = page.getByRole('dialog', { name: 'Cấu hình kho HCM — Kho HCM', exact: true });
  await expect(first).toBeInViewport();
  await expect(first.getByText('Kho nguồn HCM', { exact: true })).toBeVisible();
  await expect(first.getByText('24/24', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(first).toBeHidden();

  await open.nth(1).click();
  const second = page.getByRole('dialog', { name: 'Cấu hình kho DL — Kho Đà Lạt', exact: true });
  await expect(second).toBeInViewport();
  await expect(second.getByText('Kho đích Đà Lạt', { exact: true })).toBeVisible();
  await expect(second.getByText('11.9, 108.4', { exact: true })).toBeVisible();
});

test('Admin opens warehouse lookup above the list with read-only handover tabs', async ({ page }) => {
  await fixture(page, false);
  await page.goto('/warehouses');
  const open = page.getByRole('button', { name: 'Xem cấu hình kho', exact: true });
  await open.click();
  const drawer = page.getByRole('dialog', { name: 'Cấu hình kho HCM — Kho HCM', exact: true });
  await expect(drawer).toBeInViewport();
  await expect(drawer.getByText('Kho nguồn HCM', { exact: true })).toBeVisible();
  await drawer.getByRole('tab', { name: 'Hàng và chuyến tại kho' }).click();
  await drawer.getByRole('tab', { name: 'Chuyến tại kho', exact: true }).click();
  await expect(drawer.getByRole('row').filter({ hasText: 'TRIP-GHE-KHO' })).toBeVisible();
  await expect(drawer.getByRole('button', { name: /Xác nhận xe|Xác nhận xuất kiện|Lập phiếu nhận/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(open).toBeVisible();
});

test('admin can open automatic dispatch with planning permission while standalone schedule demo stays merged', async ({ page }) => {
  await fixture(page, false, true);
  await page.goto('/warehouses');
  await expect(page.getByRole('heading', { name: 'Kho và tuyến phục vụ' })).toBeVisible();
  await expect(page.getByRole('complementary').getByText('Điều phối tự động', { exact: true })).toBeVisible();
  await expect(page.getByRole('complementary').getByText('Demo lịch tài xế', { exact: true })).toHaveCount(0);
  await page.goto('/dispatch-auto');
  await expect(page.getByRole('button', { name: 'Tối ưu theo đợt' })).toBeVisible();
  await page.goto('/demo-lich-tai-xe');
  await expect(page.getByText('Không có quyền truy cập trong phạm vi đang chọn')).toBeVisible();
});

test('admin updates warehouse details and sees a deactivation conflict before retrying', async ({ page }) => {
  await fixture(page, false, true);
  let warehouse = { ...warehouses[0], workStartTime: '07:00', workEndTime: '17:00', updatedAt: '2026-12-01T00:00:00Z' };
  let inUse = true;
  await page.route('https://hub-api.test/warehouses?*', route => route.fulfill({ json: {
    items: [warehouse], total: 1, page: 1, pageSize: 25,
  } }));
  await page.route(`https://hub-api.test/warehouses/${sourceId}**`, route => {
    const body = route.request().postDataJSON();
    if (route.request().url().endsWith('/deactivate')) {
      expect(body).toEqual({ expectedUpdatedAt: inUse ? '2026-12-01T00:00:01Z' : '2026-12-01T00:00:02Z' });
      if (inUse) {
        warehouse = { ...warehouse, updatedAt: '2026-12-01T00:00:02Z' };
        return route.fulfill({ status: 409, json: { message: 'Kho còn đơn, chuyến, kiện hàng hoặc phiếu nháp cần xử lý.' } });
      }
      warehouse = { ...warehouse, active: false };
    } else {
      expect(body).toEqual({ name: 'Kho HCM sau cập nhật', address: warehouse.address,
        latitude: warehouse.latitude, longitude: warehouse.longitude, workStartTime: '00:00', workEndTime: '24:00',
        expectedUpdatedAt: '2026-12-01T00:00:00Z' });
      warehouse = { ...warehouse, name: body.name, updatedAt: '2026-12-01T00:00:01Z' };
    }
    return route.fulfill({ json: warehouse });
  });
  await page.goto('/warehouses');
  await page.getByRole('button', { name: 'Cập nhật', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Cập nhật kho HCM', exact: true });
  await dialog.getByLabel('Tên kho', { exact: true }).fill('Kho HCM sau cập nhật');
  await dialog.getByRole('button', { name: 'Lưu cập nhật', exact: true }).click();
  const row = page.getByRole('row').filter({ hasText: 'Kho HCM sau cập nhật' });
  await expect(row).toBeVisible();
  const disable = async () => {
    await row.getByRole('button', { name: 'Ngừng hoạt động', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: 'Ngừng hoạt động kho HCM?', exact: true });
    await confirmation.getByRole('button', { name: 'Ngừng hoạt động', exact: true }).click();
    await expect(confirmation).toBeHidden();
  };
  await disable();
  await expect(page.getByText('Kho còn đơn, chuyến, kiện hàng hoặc phiếu nháp cần xử lý.', { exact: true })).toBeVisible();
  inUse = false;
  await disable();
  await expect(row.getByText('Ngừng hoạt động', { exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Ngừng hoạt động', exact: true })).toHaveCount(0);
});

test('hub trip monitoring displays warehouse discrepancy and package history instead of legacy mobile evidence', async ({ page }) => {
  await fixture(page, false);
  const tripId = '00000000-0000-4000-8000-000000000099', stamp = '2026-12-01T00:00:00Z';
  const incident = { id: 'incident', kind: 'MISSING', status: 'OPEN', version: 1, dueAt: null, proposalTripVersion: null,
    stop: { address: 'Kho đích' }, assignee: null as { id: string; fullName: string } | null,
    package: { packageCode: 'PKG-HUB', order: { orderNumber: 'HUB-ORDER' }, currentLocation: null,
      currentTrip: { tripNumber: 'HUB-TRIP-TEST' } },
    events: [{ receiptItem: { result: 'MISSING', condition: null as string | null, discrepancyReason: 'Thiếu kiện theo kiểm đếm' } }],
  };
  const incidentWrites: unknown[] = [];
  let rejectRefresh = true;
  await page.route('https://hub-api.test/hub/trips/' + tripId + '/incidents**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/actions')) {
      const body = route.request().postDataJSON();
      incidentWrites.push(body);
      expect(route.request().headers()['idempotency-key']).toMatch(/^[a-f0-9-]{36}$/);
      if (body.version !== incident.version) return route.fulfill({ status: 409, json: { message: 'Sự cố đã thay đổi.' } });
      if (body.action === 'take') {
        expect(body).toEqual({ action: 'take', version: 1, note: 'Đối chiếu phiếu xuất', dueAt: null });
        Object.assign(incident, { status: 'IN_PROGRESS', version: 2, assignee: { id: 'fixture-user', fullName: 'Tài khoản kiểm thử' } });
      } else {
        expect(body).toEqual({ action: 'resolve', version: 3, note: 'Đã đối chiếu kiện được tìm thấy' });
        Object.assign(incident, { status: 'RESOLVED', version: 4 });
      }
      return route.fulfill({ status: 201, json: { id: 'incident', status: incident.status, version: incident.version } });
    }
    if (path.endsWith('/incidents/incident')) {
      if (rejectRefresh) {
        rejectRefresh = false;
        return route.fulfill({ status: 503, json: { message: 'Tạm thời chưa tải được hồ sơ.' } });
      }
      return route.fulfill({ json: incident });
    }
    if (path.endsWith('/events')) return route.fulfill({ json: { total: 1, page: 1, pageSize: 20, items: [{
      id: 'count', action: 'RECEIPT', note: 'Thiếu kiện theo kiểm đếm', evidenceRef: null, occurredAt: stamp, tripVersion: null,
      incidentVersion: 1, actor: { fullName: 'Nhân viên kho' },
      receiptItem: { result: 'MISSING', condition: null, receipt: { id: 'receipt', receiptNumber: 'WRC-HUB-TEST' } },
    }] } });
    return route.fulfill({ json: { total: 1, page: 1, pageSize: 20, items: [incident] } });
  });
  await page.route('https://hub-api.test/trip-monitoring/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/package-events')) return route.fulfill({ json: { total: 1, page: 1, pageSize: 20, version: 2, items: [{ id: 'event', packageId, eventType: 'WAREHOUSE_DISCREPANCY', locationId: destId, warehouseReceiptItemId: 'receipt-line', occurredAt: stamp }] } });
    if (path.endsWith('/events')) return route.fulfill({ json: { total: 0, page: 1, pageSize: 20, version: 2, items: [] } });
    return route.fulfill({ json: { id: tripId, tripNumber: 'HUB-TRIP-TEST', status: 'IN_PROGRESS', version: 2, updatedAt: stamp,
      plannedStartTime: stamp, plannedEndTime: stamp, actualStartTime: stamp, actualEndTime: null, fetchedAt: stamp,
      managingBranch: { id: branchId, name: 'Chi nhánh HCM' }, vehicle: { id: 'vehicle', plateNumber: 'DEMOHUBSGN' }, assignments: [], routeGeometry: null, loadPlan: null, snapshot: null, executionSource: 'HUB_WAREHOUSE',
      warehouseReceipts: [{ id: 'receipt', receiptNumber: 'WRC-HUB-TEST', status: 'CONFIRMED', receivedAt: stamp, tripStopId: 'stop', locationId: destId, items: [{ id: 'receipt-line', packageId, result: 'MISSING', condition: null, discrepancyReason: 'Thiếu kiện theo kiểm đếm' }] }],
      stops: [{ id: 'stop', sequence: 1, stopType: 'DELIVERY', address: 'Kho đích', status: 'ARRIVED', plannedArrivalTime: stamp, plannedDepartureTime: stamp, actualArrivalTime: stamp, actualDepartureTime: null,
        timing: { status: 'LATE', eta: null, basedOnDepartureAt: null },
        tasks: [{ id: 'task', action: 'UNLOAD', plannedQuantity: 1, actualQuantity: 0, package: { id: packageId, packageCode: 'PKG-HUB' }, order: { id: orderId, orderNumber: 'HUB-ORDER' }, orderStop: null, pickupResult: null, deliveryState: null, deliveryResults: [] }] },
        { id: 'next-stop', sequence: 2, stopType: 'DEPOT_END', address: 'Kho kết thúc', status: 'PENDING', plannedArrivalTime: stamp, plannedDepartureTime: null, actualArrivalTime: null, actualDepartureTime: null,
          timing: { status: 'AT_RISK', eta: stamp, basedOnDepartureAt: stamp }, tasks: [] }],
    } });
  });
  await page.goto('/trips?trip=' + tripId);
  await expect(page.getByRole('button', { name: 'Kết thúc chuyến', exact: true })).toBeDisabled();
  await expect(page.getByRole('heading', { name: 'Phiếu nhận tại kho đích', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sự cố cần xử lý', exact: true })).toBeVisible();
  await expect(page.getByText('Đến trễ so với kế hoạch', { exact: true })).toBeVisible();
  await expect(page.getByText('Dự kiến đến trễ', { exact: true })).toBeVisible();
  await expect(page.getByText('Cần xác minh vị trí', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mở hồ sơ', exact: true }).click();
  await page.getByRole('button', { name: 'WRC-HUB-TEST', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Bằng chứng giao nhận liên kho' })
    .getByRole('cell', { name: 'Thiếu kiện theo kiểm đếm', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Chênh lệch giao nhận', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mở hồ sơ', exact: true }).click();
  await page.getByLabel('Thao tác', { exact: true }).press('ArrowDown');
  await page.getByText('Tiếp nhận', { exact: true }).last().click();
  await page.getByLabel('Nội dung / lý do', { exact: true }).fill('Đối chiếu phiếu xuất');
  await page.getByRole('button', { name: 'Lưu xử lý', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Đang xử lý', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(/WRC-HUB-TEST/)).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Đang xử lý', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Mở hồ sơ', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const choose = async (label: string) => {
    await dialog.getByLabel('Thao tác', { exact: true }).press('ArrowDown');
    await page.locator('.ant-select-dropdown:visible').getByText(label, { exact: true }).click();
  };
  await choose('Cập nhật xử lý');
  const note = dialog.getByLabel('Nội dung / lý do', { exact: true });
  await note.fill('Đã đối chiếu kiện được tìm thấy');
  incident.version = 3;
  incident.events[0].receiptItem = { result: 'RECEIVED', condition: 'GOOD', discrepancyReason: '' };
  const save = dialog.getByRole('button', { name: 'Lưu xử lý', exact: true });
  await save.click();
  const refresh = dialog.getByRole('button', { name: 'Tải lại hồ sơ', exact: true });
  await expect(save).toBeDisabled();
  expect(incidentWrites).toHaveLength(2);
  await refresh.click();
  await expect(dialog.getByText('Tạm thời chưa tải được hồ sơ.', { exact: true })).toBeVisible();
  await expect(note).toHaveValue('Đã đối chiếu kiện được tìm thấy');
  await expect(save).toBeDisabled();
  await refresh.click();
  await expect(save).toBeEnabled();
  await expect(note).toHaveValue('Đã đối chiếu kiện được tìm thấy');
  await expect(dialog.locator('.ant-select-selection-item')).toHaveCount(0);
  await choose('Đóng sự cố');
  await expect(dialog.getByLabel('Mã chứng từ đối soát', { exact: true })).toHaveValue('');
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'Đã xử lý', exact: true })).toBeVisible();
  expect(incidentWrites).toHaveLength(3);
});

for (const missing of [false, true]) test(`warehouse edits exceptions and confirms only the current trip visit (${missing ? 'missing' : 'damaged'})`, async ({ page }) => {
  await fixture(page, true);
  const stop = { id: 'delivery-13', stopType: 'DELIVERY', status: 'ARRIVED', sequence: 13, visitId: 'delivery-13', visitSize: 2,
    actualArrivalTime: '2026-12-16T01:00:00Z', actualDepartureTime: null, plannedArrivalTime: '2026-12-16T01:00:00Z',
    trip: { id: 'receiving-trip', tripNumber: 'HUB-RECEIVING', version: 7, status: 'IN_PROGRESS', primaryDriverName: 'Nguyễn Văn Tài' },
    tasks: [packageId, vehicleId].map(id => ({ id: 'unload-' + id, action: 'UNLOAD', actualQuantity: null,
      package: { id, packageCode: 'PKG-' + id, order: { orderNumber: 'HUB-DELIVERY' } } })),
  };
  const next = { ...stop, id: 'delivery-14', sequence: 14 };
  const other = { ...stop, id: 'other-stop', visitId: 'other-stop', visitSize: 1, trip: { ...stop.trip, id: 'other-trip', tripNumber: 'HUB-OTHER' } };
  const receipts = new Map<string, Receipt>();
  const receivedStops = new Set<string>();
  const confirmationKeys: string[] = [];
  await page.route(`https://hub-api.test/warehouses/${sourceId}/stops?*`, route => {
    const items = [stop, next, other].map(point => {
      const draft = receipts.get(point.id);
      const confirmed = receivedStops.has(point.id);
      const hasMissing = confirmed && missing && point.id === stop.id;
      return { ...point, status: confirmed && !hasMissing ? 'COMPLETED' : 'ARRIVED',
        tasks: point.tasks.map((task, index) => ({ ...task, actualQuantity: confirmed ? (hasMissing && index === 0 ? 0 : 1) : null })),
        receiptDraft: draft && !confirmed ? { id: draft.id, version: draft.version, receiptNumber: draft.receiptNumber, hasPendingItems: false } : null };
    });
    return route.fulfill({ json: { items, total: 2, page: 1, pageSize: 25 } });
  });
  await page.route(`https://hub-api.test/warehouses/${sourceId}/receipts`, route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const input = route.request().postDataJSON() as ReceiptInput;
    const id = input.tripStopId!;
    expect(receipts.has(id)).toBe(false);
    expect(input).toMatchObject({ visitDraft: true, handedOverByName: 'Nguyễn Văn Tài' });
    const saved: Receipt = { ...input, id: 'receipt-' + id, receiptNumber: 'WRC-' + id, version: 1, status: 'DRAFT' };
    receipts.set(id, saved);
    return route.fulfill({ status: 201, json: saved });
  });
  await page.route(`https://hub-api.test/warehouses/${sourceId}/receipts/*/confirm`, route => {
    expect(route.request().postDataJSON()).toEqual({ version: 1 });
    const key = route.request().headers()['idempotency-key'];
    expect(key).toBeTruthy();
    confirmationKeys.push(key);
    const draft = [...receipts.values()].find(receipt => route.request().url().endsWith('/' + receipt.id + '/confirm'))!;
    if (confirmationKeys.length === 1) return route.fulfill({ status: 503, json: { message: 'Kiểm thử: hãy thử xác nhận lại' } });
    receivedStops.add(draft.tripStopId!);
    return route.fulfill({ status: 201, json: { ...draft, status: 'CONFIRMED', version: 2 } });
  });
  const openStops = async () => {
    await page.getByRole('tab', { name: 'Chuyến tại kho', exact: true }).click();
    await page.getByRole('button', { name: 'Điểm dừng chuyến HUB-RECEIVING', exact: true }).click();
  };
  await page.goto('/warehouses');
  await openStops();
  const stops = page.getByRole('region', { name: 'Điểm dừng tại kho của HUB-RECEIVING' });
  const first = stops.getByRole('row').filter({ hasText: 'Giao hàng · Điểm 13' });
  const second = stops.getByRole('row').filter({ hasText: 'Giao hàng · Điểm 14' });
  await expect(first.getByText('HUB-DELIVERY')).toHaveCount(0);
  await expect(second.getByRole('button', { name: 'Sửa kiểm đếm' })).toBeEnabled();
  await first.getByRole('button', { name: 'Sửa kiểm đếm' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Người bàn giao', { exact: true })).toHaveValue('Nguyễn Văn Tài');
  await expect(dialog.getByText('Mã đơn hàng', { exact: true })).toBeVisible();
  await expect(dialog.getByText('HUB-DELIVERY', { exact: true })).toHaveCount(1);
  await expect(dialog.getByText('Thực nhận · Nguyên vẹn', { exact: true })).toHaveCount(2);
  await expect(dialog.getByRole('combobox', { name: 'Kết quả kiện 1', exact: true })).toBeHidden();
  await dialog.getByRole('button', { name: 'Chi tiết kiện 1', exact: true }).click();
  const field = page.getByRole('combobox', { name: missing ? 'Kết quả kiện 1' : 'Tình trạng kiện 1', exact: true });
  const label = missing ? 'Thiếu / chưa tìm thấy' : 'Hư hỏng';
  await page.locator('.ant-select').filter({ has: field }).locator('.ant-select-selector').click();
  await page.locator('.ant-select-dropdown:visible').getByText(label, { exact: true }).click();
  await expect(dialog.getByText(missing ? label : 'Thực nhận · Hư hỏng', { exact: true }).first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Thu gọn kiện 1', exact: true }).click();
  await dialog.getByRole('button', { name: 'Lưu kiểm đếm' }).click();
  await expect(dialog.getByText('Cần ghi rõ lý do', { exact: true })).toBeVisible();
  expect(receipts.size).toBe(0);
  const reason = missing ? 'Chưa tìm thấy kiện' : 'Bao bì bị rách';
  await dialog.getByRole('textbox', { name: /Lý do chênh lệch/ }).fill(reason);
  await dialog.getByRole('button', { name: 'Lưu kiểm đếm' }).click();
  await expect(dialog).toHaveCount(0);
  expect(confirmationKeys).toHaveLength(0);
  expect(receipts.get(stop.id)?.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ packageId, result: missing ? 'MISSING' : 'RECEIVED', discrepancyReason: reason }),
    expect.objectContaining({ packageId: vehicleId, condition: 'GOOD' }),
  ]));
  await expect(first.getByText('Đã lập phiếu · Chờ xác nhận')).toBeVisible();
  const confirm = stops.getByRole('button', { name: 'Xác nhận kiểm đếm lượt ghé' });
  await confirm.click();
  await expect(page.getByText('Kiểm thử: hãy thử xác nhận lại')).toBeVisible();
  await confirm.click();
  if (missing) {
    await expect(page.getByText(/Cần xử lý Điểm 13 trước khi tiếp tục/)).toBeVisible();
    await expect(first.getByText('Đã nhận 1/2 kiện')).toBeVisible();
    await confirm.click();
    await expect(page.getByText(/Đã xác nhận 0 phiếu/)).toBeVisible();
    expect(confirmationKeys).toHaveLength(2);
    expect([...receivedStops]).toEqual([stop.id]);
    expect(receipts.has(next.id) || receipts.has(other.id)).toBe(false);
    return;
  }
  await expect(second.getByText('Hoàn tất tại điểm')).toBeVisible();
  expect(confirmationKeys[1]).toBe(confirmationKeys[0]);
  expect([...receivedStops]).toEqual([stop.id, next.id]);
  expect(receipts.has(other.id)).toBe(false);
  await page.reload();
  await openStops();
  await expect(first.getByText('Đã nhận 2/2 kiện')).toBeVisible();
  await expect(first.getByText(/kiện lấy|kiện giao/)).toHaveCount(0);
  await expect(first.getByText('Hoàn tất tại điểm')).toBeVisible();
  await expect(stops.getByRole('button', { name: 'Xác nhận kiểm đếm lượt ghé' })).toHaveCount(0);
});

test('warehouse records an approved recovery and requires the handover name', async ({ page }) => {
  const state = await fixture(page, true);
  const stop = { id: 'recovery-stop', stopType: 'DELIVERY', status: 'ARRIVED', actualArrivalTime: '2026-12-06T08:00:00Z',
    actualDepartureTime: null, plannedArrivalTime: '2026-12-06T08:00:00Z', trip: { id: 'recovery-trip', tripNumber: 'HUB-RETURN', version: 7, status: 'IN_PROGRESS' },
    recoveryPackageIds: [packageId], tasks: [
      { id: 'recovery-task', action: 'UNLOAD', actualQuantity: 0, package: { id: packageId, packageCode: 'PKG-RETURN', order: { orderNumber: 'HUB-RETURN-ORDER' } } },
      { id: 'normal-task', action: 'UNLOAD', actualQuantity: null, package: { id: vehicleId, packageCode: 'PKG-REGULAR', order: { orderNumber: 'HUB-REGULAR-ORDER' } } },
    ],
  };
  await page.route(`https://hub-api.test/warehouses/${sourceId}/stops?*`, route => route.fulfill({ json: { items: [stop], total: 1, page: 1, pageSize: 25 } }));
  await page.route(`https://hub-api.test/warehouses/${sourceId}/receipts/receipt-test/confirm`, route =>
    route.fulfill({ status: 201, json: { ...state.getReceipt(), status: 'CONFIRMED', version: 2 } }));
  await page.goto('/warehouses');
  await page.getByRole('tab', { name: 'Chuyến tại kho', exact: true }).click();
  await page.getByRole('button', { name: 'Điểm dừng chuyến HUB-RETURN', exact: true }).click();
  await page.getByRole('button', { name: 'Sửa kiểm đếm', exact: true }).click();
  for (const number of ['HUB-RETURN-ORDER', 'HUB-REGULAR-ORDER']) {
    await expect(page.getByRole('dialog').getByText(number, { exact: true })).toBeVisible();
    await expect(page.getByRole('dialog').getByText(`Đơn ${number}`, { exact: true })).toBeVisible();
  }
  await expect(page.getByText('Chờ kiểm đếm · Kiện cần nhận giữ', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Chi tiết kiện 1', exact: true }).click();
  for (const [name, option] of [['Kết quả kiện 1', 'Nhận giữ theo phương án đã duyệt'], ['Tình trạng kiện 1', 'Nguyên vẹn']]) {
    const select = page.getByRole('combobox', { name, exact: true });
    await page.locator('.ant-select').filter({ has: select }).locator('.ant-select-selector').click();
    await page.locator('.ant-select-dropdown:visible').getByText(option, { exact: true }).click();
  }
  await page.getByRole('button', { name: 'Lưu kiểm đếm', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(state.writes).toHaveLength(0);
  await page.getByLabel('Người bàn giao', { exact: true }).fill('Tài xế bàn giao');
  await page.getByRole('button', { name: 'Lưu kiểm đếm', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(state.writes.find(write => write.path.endsWith('/receipts'))?.body).toMatchObject({
    tripStopId: stop.id, handedOverByName: 'Tài xế bàn giao', items: expect.arrayContaining([
      expect.objectContaining({ packageId, result: 'RETURNED_TO_WAREHOUSE', condition: 'GOOD' }),
      expect.objectContaining({ packageId: vehicleId, result: 'RECEIVED', condition: 'GOOD' }),
    ]),
  });
  await page.getByRole('tab', { name: 'Người gửi bàn giao' }).click();
  await page.getByRole('button', { name: 'Quản lý phiếu kiểm đếm' }).click();
  await expect(page.getByText('WRC-TEST', { exact: true })).toBeVisible();
});

test('dashboard filters network incidents and opens the selected trip', async ({ page }) => {
  await fixture(page, false);
  const common = { fetchedAt: '2026-12-06T08:00:00Z', openCount: 2, overdueCount: 1, observedStops: 3, lateStops: 1, emptyDistanceKm: null, actualCosts: null };
  const issue = { id: 'incident-1', kind: 'REJECTED', status: 'IN_PROGRESS', dueAt: '2026-12-06T06:00:00Z', assignee: { fullName: 'Điều phối A' },
    package: { packageCode: 'PKG-OVERDUE' }, stop: { address: 'Kho HCM', trip: { id: '00000000-0000-4000-8000-000000000099', tripNumber: 'TRIP-OVERDUE', managingBranch: { name: 'Chi nhánh HCM' } } } };
  await page.route('https://hub-api.test/dashboard/branch-performance?*', route => route.fulfill({ json: {
    branchId: null, fetchedAt: common.fetchedAt, branches: [],
    totals: { orders: { total: 0, byStatus: [] }, finance: { budget: [], expenses: [], receipts: [], variance: [] } },
  } }));
  await page.route('https://hub-api.test/dashboard/operations?*', route => {
    const overdue = new URL(route.request().url()).searchParams.get('incidents') === 'overdue';
    return route.fulfill({ json: { ...common, incidents: overdue ? [issue] : [issue, { ...issue, id: 'incident-2', dueAt: null, package: { packageCode: 'PKG-OPEN' } }] } });
  });
  await page.goto('/');
  await page.getByRole('menuitem', { name: 'Tổng quan công ty' }).click();
  await page.getByRole('button', { name: /Sự cố liên kho$/ }).click();
  await expect(page.getByRole('row', { name: /PKG-OPEN/ })).toBeVisible();
  await expect(page.getByText(/2\/3 có giờ đến thực tế/)).toBeVisible();
  await page.getByRole('button', { name: 'Quá hạn (1)', exact: true }).click();
  await expect(page.getByRole('row', { name: /PKG-OVERDUE/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /PKG-OPEN/ })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('row', { name: /PKG-OVERDUE/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /PKG-OPEN/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'TRIP-OVERDUE', exact: true }).click();
  await expect(page).toHaveURL(/\/trips\?trip=/);
});

test('warehouse displays driver arrival and departure without submitting milestones', async ({ page }) => {
  await fixture(page, true);
  const tripId = 'trip-milestone', stopId = 'start-depot', stamp = '2026-12-05T02:00:00Z';
  let version = 2;
  let departureDriverStatus = 'ASSIGNED';
  const writes: string[] = [];
  const stop = { id: stopId, stopType: 'DEPOT_START', status: 'PENDING', actualArrivalTime: null as string | null,
    actualDepartureTime: null as string | null, plannedArrivalTime: stamp, tasks: [] };
  await page.route(`https://hub-api.test/warehouses/${sourceId}/stops?**`, route => route.fulfill({ json: {
    total: 1, page: 1, pageSize: 25, items: [{ ...stop, trip: { id: tripId, tripNumber: 'HUB-MILESTONE',
      version, status: stop.actualDepartureTime ? 'IN_PROGRESS' : 'DISPATCHED', departureDriverStatus } }],
  } }));
  await page.route(`https://hub-api.test/warehouses/${sourceId}/trips/${tripId}/stops/${stopId}/*`, route => {
    const name = new URL(route.request().url()).pathname.split('/').pop()!;
    writes.push(name);
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto('/warehouses');
  await page.getByRole('tab', { name: 'Chuyến tại kho' }).click();
  await page.getByRole('button', { name: /^Điểm dừng chuyến / }).click();
  await expect(page.getByRole('cell', { name: /^Kho xuất phát/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận xe rời' })).toHaveCount(0);
  await expect(page.getByText('Chờ tài xế xác nhận đến kho trên ứng dụng.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận xe đến' })).toHaveCount(0);
  stop.actualArrivalTime = stamp;
  stop.status = 'COMPLETED';
  version++;
  await page.getByRole('button', { name: 'Tải lại chuyến tại kho' }).click();
  await expect(page.getByText('Chờ tài xế nhận chuyến trên ứng dụng.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận xe rời' })).toHaveCount(0);
  departureDriverStatus = 'REJECTED';
  await page.getByRole('button', { name: 'Tải lại chuyến tại kho' }).click();
  await expect(page.getByText('Tài xế đã từ chối. Chờ Điều phối viên đổi tài xế.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận xe rời' })).toHaveCount(0);
  departureDriverStatus = 'ACCEPTED';
  await page.getByRole('button', { name: 'Tải lại chuyến tại kho' }).click();
  await expect(page.getByText('Đã bàn giao · Chờ tài xế xác nhận rời kho trên ứng dụng.')).toBeVisible();
  stop.actualDepartureTime = stamp;
  version++;
  await page.getByRole('button', { name: 'Tải lại chuyến tại kho' }).click();
  await expect(page.getByText(/Thực rời/)).toBeVisible();
  expect(writes).toEqual([]);
});

test('account table keeps long names legible and lock accessible on narrow screens', async ({ page }) => {
  await fixture(page, false, true);
  const username = 'nvk_kho_phan_phoi_nam_tu_liem_ha_noi';
  const account = { id: 'warehouse-account', username, fullName: 'NVK - Kho Phân phối Nam Từ Liêm - Hà Nội', role: 'STAFF', active: true,
    createdAt: '2026-12-14T08:00:00+07:00', updatedAt: '2026-12-14T08:00:00+07:00', roleScopes: [{ scopeType: 'LOCATION',
      role: { code: 'WAREHOUSE_OPERATOR', name: 'Nhân viên kho' }, branch: { id: branchId, code: 'HAN', name: 'Kho Vận Miền Bắc - Chi nhánh Hà Nội' } }] };
  await page.route('https://hub-api.test/users?**', route => route.fulfill({ json: { items: [account], page: 1, pageSize: 20, total: 1 } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/accounts');
  const row = page.getByRole('row').filter({ hasText: username });
  await expect(row.getByRole('cell', { name: username, exact: true })).toHaveAttribute('title', username);
  const name = row.getByRole('cell', { name: account.fullName, exact: true });
  expect((await name.boundingBox())?.width).toBeGreaterThan(140);
  expect((await row.boundingBox())?.height).toBeLessThan(125);
  await page.setViewportSize({ width: 1024, height: 800 });
  const lock = row.getByRole('button', { name: 'Khóa', exact: true });
  await expect(lock).toBeInViewport({ ratio: 1 });
  await lock.click();
  await expect(page.getByRole('button', { name: 'Xác nhận khóa', exact: true })).toBeVisible();
});

test('Admin searches for an employee and creates a linked warehouse account', async ({ page }) => {
  await fixture(page, false, true);
  const employee = { id: '00000000-0000-4000-8000-000000000024', employeeCode: 'NV-HCM-24', fullName: 'Nguyễn Minh An' };
  const created = { id: 'new-account', username: 'nvk_hcm', fullName: employee.fullName, role: 'STAFF', active: true, roleScopes: [],
    createdAt: '2026-12-14T08:00:00+07:00', updatedAt: '2026-12-14T08:00:00+07:00' };
  let saved = false;
  await page.route('https://hub-api.test/users?**', route => route.fulfill({ json: { items: saved ? [created] : [], page: 1, pageSize: 20, total: saved ? 1 : 0 } }));
  await page.route('https://hub-api.test/users/staff/profiles?**', route => {
    const query = new URL(route.request().url()).searchParams;
    if (!query.has('branchId')) {
      expect(query.get('roleCode')).toBe('WAREHOUSE_OPERATOR');
      return route.fulfill({json:{items:[],more:false}});
    }
    expect(query.get('branchId')).toBe(branchId);
    return route.fulfill({ json: {more:false,items: query.get('search') === employee.employeeCode ? [{...employee,branchId,version:1,driverId:null,hasPhone:false,hasCitizenId:false}] : []} });
  });
  await page.route('https://hub-api.test/users/staff/preview', route => route.fulfill({json:{username:created.username,hasDefault:true}}));
  await page.route('https://hub-api.test/users/staff', route => {
    expect(route.request().postDataJSON()).toMatchObject({ employeeId: employee.id, employeeVersion: 1,
      fullName: employee.fullName, branchId, mode: 'existing', roleCode: 'WAREHOUSE_OPERATOR', locationId: sourceId });
    saved = true;
    return route.fulfill({ status: 201, json: {...created,employeeId:employee.id} });
  });
  await page.route('https://hub-api.test/users/new-account', route => route.fulfill({ json: { ...created, scopeHistory: [], employee } }));
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Tạo tài khoản', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Vai trò', { exact: true }).click();
  await page.getByRole('option', { name: 'Nhân viên kho', exact: true }).click();
  await dialog.getByLabel('Chi nhánh được cấp').click();
  await page.locator('.ant-select-item-option').filter({ hasText: 'Chi nhánh HCM' }).click();
  const picker = dialog.getByRole('combobox', { name: 'Hồ sơ nhân viên', exact: true });
  await picker.fill(employee.employeeCode);
  await page.locator('.ant-select-item-option').filter({ hasText: employee.employeeCode }).click();
  await dialog.getByRole('combobox', { name: 'Kho được cấp' }).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: 'HCM — Kho HCM' }).click();
  await expect(dialog.getByLabel('Họ tên')).toHaveValue(employee.fullName);
  await expect(dialog.getByLabel('Username')).toHaveValue(created.username);
  await dialog.getByRole('switch').click();
  await dialog.getByLabel('Mật khẩu riêng', { exact: true }).fill('Fixture-Password12');
  await dialog.getByLabel('Xác nhận mật khẩu').fill('Fixture-Password12');
  await dialog.getByRole('button', { name: 'Lưu tài khoản' }).click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await page.getByRole('row').filter({ hasText: created.username }).getByRole('button', { name: 'Chi tiết / sửa' }).click();
  await expect(page.getByRole('dialog')).toContainText(`Hồ sơ nhân viên · ${employee.employeeCode} — ${employee.fullName}`);
});

for (const gpsDeparture of [false, true]) test(`warehouse groups a depot and pickup into one set of visit actions (${gpsDeparture ? 'GPS' : 'manual'})`, async ({ page }) => {
  await fixture(page, true);
  const tripId = 'trip-visit', stamp = '2026-12-05T02:00:00Z';
  let action = 0;
  const commands: unknown[] = [];
  const warehousePath = `https://hub-api.test/warehouses/${sourceId}`;
  await page.route(`${warehousePath}/stops?**`, route => {
    const trip = { id: tripId, tripNumber: 'HUB-VISIT', version: action + 1,
      status: action === 3 ? 'IN_PROGRESS' : 'DISPATCHED', departureDriverStatus: 'ACCEPTED' };
    const stop = { trip, visitId: 'depot', gpsDeparture, departureReadyAt: action >= 2 ? stamp : null, actualArrivalTime: action ? stamp : null,
      actualDepartureTime: action === 3 ? stamp : null, plannedArrivalTime: stamp };
    return route.fulfill({ json: { total: 1, page: 1, pageSize: 25, items: [
      { ...stop, id: 'depot', sequence: 0, stopType: 'DEPOT_START', status: action ? 'COMPLETED' : 'PENDING', tasks: [] },
      ...['one', 'two'].map((id, index) => ({
        ...stop, id: index === 0 ? 'pickup' : 'pickup-two', sequence: index + 1, stopType: 'PICKUP',
        status: action >= 2 ? 'COMPLETED' : action ? 'ARRIVED' : 'PENDING',
        tasks: [{ id, action: 'LOAD', actualQuantity: action >= 2 ? 1 : null,
          package: { id: 'pkg-' + id, packageCode: index === 0 ? 'KIEN-01' : 'KIEN-02' } }],
      })),
    ] } });
  });
  const record = async (route: import('@playwright/test').Route) => {
    expect(route.request().headers()['idempotency-key']).toMatch(/^[a-f0-9-]{36}$/);
    commands.push([new URL(route.request().url()).pathname.split('/').at(-1), route.request().postDataJSON()]);
    action++;
    await route.fulfill({ status: 201, json: { id: tripId, version: action + 1 } });
  };
  await page.route(`${warehousePath}/stops/pickup/load`, record);
  await page.goto('/warehouses');
  await page.getByRole('tab', { name: 'Chuyến tại kho', exact: true }).click();
  await page.getByRole('button', { name: 'Điểm dừng chuyến HUB-VISIT' }).click();
  await expect(page.getByRole('button', { name: 'Xác nhận xe đến' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Xác nhận xuất kiện' })).toBeDisabled();
  action = 1;
  await page.getByRole('button', { name: 'Tải lại chuyến tại kho' }).click();
  await expect(page.getByRole('button', { name: 'Xác nhận xe rời' })).toHaveCount(0);
  const firstPickup = page.getByRole('row').filter({ has: page.getByRole('cell', { name: /Lấy hàng · Điểm 1/ }) }).last();
  const secondPickup = page.getByRole('row').filter({ has: page.getByRole('cell', { name: /Lấy hàng · Điểm 2/ }) }).last();
  await firstPickup.getByRole('checkbox', { name: 'Tích kiện KIEN-01', exact: true }).check();
  await expect(firstPickup.getByRole('checkbox')).toHaveCount(1);
  const secondPackage = secondPickup.getByRole('checkbox', { name: 'Tích kiện KIEN-02', exact: true });
  await expect(secondPackage).not.toBeChecked();
  await expect(page.getByText('Đã tích 1/2 kiện')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận xuất kiện' })).toBeDisabled();
  await page.getByRole('checkbox', { name: 'Tích tất cả', exact: true }).check();
  await expect(secondPackage).toBeChecked();
  await page.getByRole('checkbox', { name: 'Tích tất cả', exact: true }).uncheck();
  await expect(page.getByRole('button', { name: 'Xác nhận xuất kiện' })).toBeDisabled();
  await page.getByRole('checkbox', { name: 'Tích tất cả', exact: true }).check();
  await page.getByRole('button', { name: 'Xác nhận xuất kiện' }).click();
  await page.getByRole('button', { name: 'Xác nhận đã xuất' }).click();
  if (gpsDeparture) {
    await expect(page.getByText('Được phép rời kho · Chờ GPS xác nhận xe đã rời', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Xác nhận xe rời' })).toHaveCount(0);
    expect(commands).toEqual([['load', { expectedTripVersion: 2, visit: true, checkedTaskIds: ['one', 'two'] }]]);
    return;
  }
  await expect(page.getByText('Đã bàn giao · Chờ tài xế xác nhận rời kho trên ứng dụng.')).toBeVisible();
  action = 3;
  await page.getByRole('button', { name: 'Tải lại chuyến tại kho' }).click();
  await expect(page.getByText(/^Thực rời/).first()).toBeVisible();
  expect(commands).toEqual([['load', { expectedTripVersion: 2, visit: true, checkedTaskIds: ['one', 'two'] }]]);
});

test('trip detail shows driver contact and keeps actual costs in the separate menu', async ({ page }) => {
  await fixture(page, false);
  const tripId = 'trip-driver-contact', stamp = '2026-12-05T02:00:00Z';
  await page.route(url => url.pathname === `/trip-monitoring/${tripId}/events` ||
    url.pathname === `/trip-monitoring/${tripId}/package-events`, route =>
    route.fulfill({ json: { items: [], total: 0, version: 1, page: 1, pageSize: 20 } }));
  const assignment = { id: 'assignment', status: 'ACCEPTED', role: 'PRIMARY', startTime: stamp,
    endTime: stamp, actualEndTime: stamp, respondedAt: stamp, rejectionReason: null, startStopId: null, endStopId: null };
  await page.route(`**/trip-monitoring/${tripId}`, route => route.fulfill({ json: {
    id: tripId, tripNumber: 'TRIP-FOR-CONTACT', status: 'COMPLETED', version: 1, updatedAt: stamp, fetchedAt: stamp,
    plannedStartTime: stamp, plannedEndTime: stamp, actualStartTime: stamp, actualEndTime: stamp,
    managingBranch: { id: branchId, name: 'Chi nhánh HCM' }, vehicle: { id: vehicleId, plateNumber: 'TEST' },
    assignments: [
      { ...assignment, driver: { id: 'driver', fullName: 'Tài xế đã chạy', phone: '0900000001' } },
      { ...assignment, id: 'previous', role: 'FORMER_PRIMARY', driver: { id: 'other-driver', fullName: 'Tài xế trước đó' } },
    ],
    routeGeometry: null, loadPlan: null, snapshot: null, stops: [],
  } }));
  await page.goto('/trips?trip=' + tripId);
  const panel = page.locator('.trip-panel').filter({ has: page.getByRole('heading', { name: /Tài xế đã chạy/ }) });
  await expect(panel.getByText('0900000001', { exact: true })).toBeVisible();
  await expect(page.getByText('Đối soát chi phí chuyến', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Chi phí', exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Chi phí thực tế' })).toBeVisible();
  await expect(page.locator('.trip-panel').filter({ has: page.getByRole('heading', { name: /Tài xế trước đó/ }) })
    .getByText('Số điện thoại', { exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel.getByText('0900000001', { exact: true })).toBeVisible();
  await expect.poll(() => panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test('Admin closes an eligible trip after reviewing the recorded depot arrival', async ({ page }) => {
  await fixture(page, false);
  const tripId = 'trip-ready-to-close', stamp = '2026-12-05T02:00:00Z';
  let accepted = false, completed = false;
  await page.route('https://hub-api.test/trip-monitoring/**', route => {
    if (new URL(route.request().url()).pathname.endsWith('/events') || new URL(route.request().url()).pathname.endsWith('/package-events')) {
      return route.fulfill({ json: { items: [], total: 0, version: 5, page: 1, pageSize: 20 } });
    }
    return route.fulfill({ json: {
      id: tripId, tripNumber: 'TRIP-0D6A6921-934D-4802-A98C-E6C67661DD31', status: completed ? 'COMPLETED' : 'IN_PROGRESS', version: completed ? 6 : 5,
      updatedAt: stamp, fetchedAt: stamp, plannedStartTime: stamp, plannedEndTime: stamp, actualStartTime: stamp,
      actualEndTime: completed ? stamp : null, managingBranch: { id: branchId, name: 'Chi nhánh HCM' },
      vehicle: { id: 'vehicle', plateNumber: 'TEST' },
      assignments: [{ id: 'assignment', status: accepted ? 'ACCEPTED' : 'ASSIGNED', role: 'PRIMARY', startTime: stamp,
        endTime: stamp, actualEndTime: completed ? stamp : null, respondedAt: accepted ? stamp : null,
        rejectionReason: null, startStopId: null, endStopId: null, driver: { id: 'driver', fullName: 'Tài xế thử' } }],
      routeGeometry: null, loadPlan: null, snapshot: null,
      executionSource: 'HUB_WAREHOUSE', warehouseReceipts: [], stops: [
        { id: 'pickup', sequence: 1, stopType: 'PICKUP', address: 'Kho nguồn', status: 'COMPLETED', plannedArrivalTime: stamp,
          plannedDepartureTime: stamp, actualArrivalTime: stamp, actualDepartureTime: stamp, tasks: [] },
        { id: 'end', sequence: 2, stopType: 'DEPOT_END', address: 'Kho kết thúc', status: accepted ? 'COMPLETED' : 'PENDING', plannedArrivalTime: stamp,
          plannedDepartureTime: null, actualArrivalTime: accepted ? stamp : null, actualDepartureTime: null, tasks: [] },
      ],
    } });
  });
  await page.route(`https://hub-api.test/hub/trips/${tripId}/complete`, route => {
    expect(route.request().postDataJSON()).toEqual({ version: 5 });
    expect(route.request().headers()['idempotency-key']).toMatch(/^[a-f0-9-]{36}$/);
    completed = true;
    return route.fulfill({ status: 201, json: { id: tripId, version: 6, status: 'COMPLETED' } });
  });
  await page.goto('/trips?trip=' + tripId);
  await expect(page.getByText('Chờ tài xế chính nhận chuyến', { exact: true })).toBeVisible();
  const overview = page.locator('.trip-monitor-detail');
  await expect(overview.getByText('Tài xế chính', { exact: true })).toBeVisible();
  await expect(overview.getByRole('table', { name: 'Thời gian chuyến' }).getByRole('row')).toHaveCount(3);
  for (const width of [1440, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => overview.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(overview.getByText('TRIP-0D6A6921-934D-4802-A98C-E6C67661DD31')).toBeVisible();
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  const completion = overview.getByRole('button', { name: 'Kết thúc chuyến', exact: true });
  await expect(completion).toBeDisabled();
  await expect(overview.getByText('Cần hoàn tất bàn giao, xác nhận rời từng điểm và đến điểm kết thúc.')).toBeVisible();
  await expect(overview.getByRole('link', { name: 'Mở bàn điều phối' })).toHaveCount(0);
  const cancel = await overview.getByRole('button', { name: 'Hủy chuyến', exact: true }).boundingBox();
  const finish = await completion.boundingBox();
  expect(cancel?.y).toBe(finish?.y);
  expect(cancel?.height).toBe(finish?.height);
  accepted = true;
  await page.reload();
  await expect(page.getByText('Chờ tài xế chính nhận chuyến', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Kết thúc chuyến', exact: true }).click();
  await page.getByRole('button', { name: 'Xác nhận kết thúc', exact: true }).click();
  await expect.poll(() => completed).toBe(true);
  await expect(page.getByRole('button', { name: 'Kết thúc chuyến', exact: true })).toHaveCount(0);
});

test('warehouse monitors driver milestones from the trip tab', async ({ page }) => {
  const { writes, setVisitProgress } = await fixture(page, true);
  const vehicleRosterRequests: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === `/warehouses/${sourceId}/vehicles` || path.startsWith(`/warehouses/${sourceId}/vehicles/`)) vehicleRosterRequests.push(path);
  });
  await page.goto('/warehouses');
  await expect(page.getByRole('tab', { name: 'Chuyến tại kho', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Đối soát vị trí xe', exact: true })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Xe đang đỗ', exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Chuyến tại kho', exact: true }).click();
  const visiting = page.getByRole('row').filter({ hasText: '43C-111.11' });
  const planned = page.getByRole('row').filter({ hasText: '43C-222.22' });
  await expect(planned.getByText('PLANNED', { exact: true })).toBeVisible();
  await expect(planned).toHaveCount(1);
  const plannedToggle = planned.getByRole('button', { name: 'Điểm dừng chuyến TRIP-DU-KIEN', exact: true });
  await expect(plannedToggle).toHaveAttribute('aria-expanded', 'false');
  await plannedToggle.press('Enter');
  const plannedDetails = page.getByRole('region', { name: 'Điểm dừng tại kho của TRIP-DU-KIEN', exact: true });
  await expect(plannedDetails.getByRole('row').filter({ hasText: /Lấy hàng|Điểm kết thúc/ })).toHaveCount(2);
  await expect(plannedDetails.getByRole('button')).toHaveCount(0);
  await plannedToggle.click();
  await expect(plannedDetails).toBeHidden();
  await expect(visiting.getByText('Đang thực hiện chuyến')).toBeVisible();
  await visiting.getByRole('button', { name: 'Điểm dừng chuyến TRIP-GHE-KHO', exact: true }).click();
  const visitingDetails = page.getByRole('region', { name: 'Điểm dừng tại kho của TRIP-GHE-KHO', exact: true });
  await expect(visitingDetails.getByRole('button', { name: 'Xác nhận xe đến' })).toHaveCount(0);
  setVisitProgress('departed');
  await page.getByRole('button', { name: 'Tải lại chuyến tại kho' }).click();
  await expect(visitingDetails.getByText(/^Thực rời/)).toBeVisible();
  await expect(visitingDetails.getByRole('button', { name: 'Xác nhận xe rời' })).toHaveCount(0);
  expect(vehicleRosterRequests).toEqual([]);
  expect(writes).toEqual([]);
});

test('Admin reconciles vehicle locations by plate from the warehouse drawer', async ({ page }) => {
  const { writes } = await fixture(page, false);
  await page.goto('/warehouses');
  const openWarehouse = async () => {
    await page.getByRole('row').filter({ hasText: warehouses[0].code }).getByRole('button', { name: 'Xem cấu hình kho' }).click();
    await page.getByRole('tab', { name: 'Đối soát vị trí xe', exact: true }).click();
  };
  await openWarehouse();
  const parked = page.getByRole('row').filter({ hasText: '43C-100.01' });
  await expect(parked.getByText('Điểm dừng chuyến', { exact: true })).toBeVisible();
  await expect(parked.getByText(/08:15/)).toBeVisible();
  const newVehicle = page.getByRole('row').filter({ hasText: '51C-200.02' });
  await expect(newVehicle.getByText('Chưa xác minh', { exact: true })).toBeVisible();
  await expect(newVehicle.getByText('Vị trí lưu gần nhất', { exact: true })).toBeVisible();
  await expect(newVehicle.getByRole('button', { name: 'Ghi nhận đã rời kho' })).toHaveCount(0);
  const homeVehicle = page.getByRole('row').filter({ hasText: '51C-300.03' });
  await expect(homeVehicle.getByText('Kho đăng ký', { exact: true })).toBeVisible();
  await expect(homeVehicle.getByText('Chưa có giờ', { exact: true })).toBeVisible();
  const search = async (plate: string) => {
    await page.getByRole('textbox', { name: 'Biển số' }).fill(plate);
    await page.getByRole('button', { name: 'Tra biển số' }).click();
  };
  await search('Other-01');
  await expect(page.getByText(/Xe đang được ghi nhận ở kho khác/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ghi nhận có mặt', exact: true }).filter({ visible: true })).toHaveCount(2);
  await search('On-trip-02');
  await expect(page.getByText(/Xe đã có chuyến phát hành/)).toBeVisible();
  expect(writes).toHaveLength(0);
  await search('51c 20002');
  await page.getByRole('button', { name: 'Ghi nhận có mặt', exact: true }).first().click();
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect(newVehicle.getByText('Đối soát thủ công', { exact: true })).toBeVisible();
  await homeVehicle.getByRole('button', { name: 'Ghi nhận có mặt', exact: true }).click();
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect(homeVehicle.getByText('Đang đỗ', { exact: true })).toBeVisible();
  await parked.getByRole('button', { name: 'Ghi nhận đã rời kho' }).click();
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect(parked).toHaveCount(0);
  await page.reload();
  await openWarehouse();
  await expect(newVehicle).toBeVisible();
  await expect(parked).toHaveCount(0);
  expect(writes.map(({ path, body, key }) => [path.split('/').at(-1), body, !!key])).toEqual([
    ['check-in', { expectedUpdatedAt: '2026-12-07T00:00:00.000Z' }, true],
    ['check-in', { expectedUpdatedAt: '2026-12-07T00:10:00.000Z' }, true],
    ['check-out', { expectedUpdatedAt: '2026-12-07T01:20:00.000Z' }, true],
  ]);
});

test('warehouse web workflow with mock API: measurements, failed confirmation/retry, reload and role boundary', async ({ page }) => {
  const state = await fixture(page, true);
  await page.goto('/warehouses');
  await expect(page.getByRole('button', { name: 'Mở kho', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Chọn kiện lập phiếu nhận' }).click();
  await page.getByRole('dialog').getByRole('row').filter({ hasText: 'PKG-TEST' }).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Lập phiếu kiểm đếm', exact: true }).click();
  const receiptDialog = page.getByRole('dialog', { name: 'Kiểm đếm hàng vào kho nguồn' });
  await expect(receiptDialog.getByText('HUB-TEST', { exact: true })).toBeVisible();
  await expect(receiptDialog.getByText('Shop thử nghiệm', { exact: true })).toBeVisible();
  await expect(receiptDialog.getByText('Kho nhận mẫu', { exact: true })).toBeVisible();
  await expect(receiptDialog.getByText('PKG-OTHER', { exact: true })).toHaveCount(0);
  for (const value of ['300 mm', '200 mm', '100 mm', '1000 g']) {
    await expect(receiptDialog.getByText(`Bản khai: ${value}`, { exact: true })).toBeVisible();
  }
  const sender = receiptDialog.getByRole('textbox', { name: 'Người bàn giao' });
  await expect(sender).toHaveValue('Người gửi theo bản khai');
  await sender.fill('Người giao thực tế');
  await expect(page.getByLabel('Dài thực tế (mm)', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('Dài thực tế (mm)', { exact: true })).toBeDisabled();
  const resultSelect = page.getByRole('combobox', { name: 'Kết quả kiện 1', exact: true });
  await page.locator('.ant-select').filter({ has: resultSelect }).locator('.ant-select-selector').click();
  await page.locator('.ant-select-dropdown:visible').getByText('Thực nhận', { exact: true }).click();
  const conditionSelect = page.getByRole('combobox', { name: 'Tình trạng kiện 1', exact: true });
  await expect(conditionSelect).toBeEnabled();
  await page.locator('.ant-select').filter({ has: conditionSelect }).locator('.ant-select-selector').click();
  await page.locator('.ant-select-dropdown:visible').getByText('Nguyên vẹn', { exact: true }).click();
  for (const label of ['Dài thực tế (mm)', 'Rộng thực tế (mm)', 'Cao thực tế (mm)', 'Khối lượng thực tế (g)']) {
    await expect(page.getByLabel(label, { exact: true })).toHaveValue('');
  }
  await page.getByRole('button', { name: 'Lưu phiếu kiểm đếm', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Quản lý phiếu kiểm đếm' })).toBeVisible();
  await expect(page.getByText('WRC-TEST', { exact: true })).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Chọn kiện lập phiếu nhận' }).click();
  const remainingPackages = page.getByRole('dialog', { name: 'Chọn các kiện đang được bàn giao' });
  await expect(remainingPackages.getByText('PKG-OTHER', { exact: true })).toBeVisible();
  await expect(remainingPackages.getByText('PKG-TEST', { exact: true })).toHaveCount(0);
  await remainingPackages.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Quản lý phiếu kiểm đếm' }).click();
  await expect(page.getByText('WRC-TEST', { exact: true })).toBeVisible();
  const receiptSearch = page.getByRole('searchbox', { name: 'Tìm theo số phiếu' });
  await receiptSearch.fill('  wrc-unknown  ');
  await receiptSearch.press('Enter');
  await expect(page.getByText('Không tìm thấy phiếu khớp số đã nhập', { exact: true })).toBeVisible();
  await receiptSearch.fill('  rc-test  ');
  await page.getByRole('button', { name: 'Tìm kiếm', exact: true }).click();
  await expect(page.getByText('WRC-TEST', { exact: true })).toBeVisible();
  const confirm = async () => { await page.getByRole('button', { name: 'Xác nhận phiếu', exact: true }).click(); await page.getByRole('button', { name: 'Xác nhận thực nhận', exact: true }).click(); };
  await confirm();
  await expect(page.getByText('Kiểm thử: chưa xác nhận, hãy thử lại', { exact: true })).toBeVisible();
  await expect(page.getByText('Phiếu nháp', { exact: true })).toBeVisible();
  await confirm();
  await expect(page.getByText('Đã xác nhận thực nhận', { exact: true })).toBeVisible();
  expect(state.confirmations).toHaveLength(2);
  expect(state.confirmations[0].key).toBe(state.confirmations[1].key);
  expect(state.confirmations[0].key).toMatch(/^[0-9a-f-]{36}$/);
  expect(state.writes.find(w => w.path.endsWith('/receipts'))?.body).toMatchObject({ receiptType: 'FROM_SHIPPER', handedOverByName: 'Người giao thực tế' });
  expect(state.writes.find(w => w.path.endsWith('/receipts'))?.body.items).toEqual([{ packageId, result: 'RECEIVED', condition: 'GOOD' }]);
  await page.reload(); await page.getByRole('button', { name: 'Kiện tại kho', exact: true }).click();
  await expect(page.getByText('PKG-TEST', { exact: true })).toBeVisible(); await expect(page.getByText('READY', { exact: true })).toBeVisible();
  const searchRequest = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname.endsWith('/packages') && url.searchParams.get('packageCode') === 'pkg-test' && url.searchParams.get('page') === '1';
  });
  const packageSearch = page.getByRole('searchbox', { name: 'Tìm mã kiện' });
  await packageSearch.fill('  pkg-test  ');
  await packageSearch.press('Enter');
  await searchRequest;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'Kho & giao nhận kiện' })).toBeVisible();
  await page.goto('/dispatch-auto');
  await expect(page.getByText('Không có quyền truy cập trong phạm vi đang chọn', { exact: true })).toBeVisible();
});

test('dispatcher can cancel a trip before any package is loaded', async ({ page }) => {
  await fixture(page, false);
  const tripId = 'trip-cancel-before-load', stamp = '2026-12-05T02:00:00Z';
  let cancelled = false;
  await page.route('https://hub-api.test/trip-monitoring/**', route => {
    if (/\/events$|\/package-events$/.test(new URL(route.request().url()).pathname)) {
      return route.fulfill({ json: { items: [], total: 0, version: cancelled ? 6 : 5, page: 1, pageSize: 20 } });
    }
    return route.fulfill({ json: {
      id: tripId, tripNumber: 'HUB-CANCEL', status: cancelled ? 'CANCELLED' : 'DISPATCHED', version: cancelled ? 6 : 5,
      updatedAt: stamp, fetchedAt: stamp, plannedStartTime: stamp, plannedEndTime: stamp, actualStartTime: null,
      actualEndTime: null, managingBranch: { id: branchId, name: 'Chi nhánh HCM' },
      vehicle: { id: 'vehicle', plateNumber: 'TEST' }, assignments: [], routeGeometry: null, loadPlan: null, snapshot: null,
      executionSource: 'HUB_WAREHOUSE', warehouseReceipts: [], stops: [],
    } });
  });
  await page.route(`https://hub-api.test/hub/trips/${tripId}/cancel`, route => {
    expect(route.request().postDataJSON()).toEqual({ version: 5, reason: 'Xe hỏng tại kho' });
    expect(route.request().headers()['idempotency-key']).toMatch(/^[a-f0-9-]{36}$/);
    cancelled = true;
    return route.fulfill({ status: 201, json: { id: tripId, version: 6, status: 'CANCELLED' } });
  });
  await page.goto('/trips?trip=' + tripId);
  await page.getByRole('button', { name: 'Hủy chuyến', exact: true }).click();
  await page.getByRole('textbox', { name: 'Lý do hủy chuyến' }).fill('Xe hỏng tại kho');
  await page.getByRole('button', { name: 'Xác nhận hủy chuyến', exact: true }).click();
  await expect.poll(() => cancelled).toBe(true);
  await expect(page.getByRole('button', { name: 'Hủy chuyến', exact: true })).toHaveCount(0);
});

test('editing and reviewing an existing order leaves service confirmation to the customer', async ({ page }) => {
  const state = await fixture(page, false);
  state.setOrder(makeOrder({ customerId, sourceLocationId: sourceId, destinationLocationId: destId,
    sender: { name: 'Bên gửi kiểm thử', phone: '0900000000' }, recipient: { name: 'Bên nhận kiểm thử', phone: '0900000001' },
    pickupServiceDurationMinutes: 10, deliveryServiceDurationMinutes: 10,
    items: [{ description: 'Hàng thử nghiệm', packageType: 'CARTON', packages: [{ lengthMm: 100, widthMm: 100, heightMm: 100, weightG: '1000' }] }],
  }));
  await page.goto('/hub-orders');
  await page.getByRole('button', { name: 'Sửa bản khai', exact: true }).click();
  await page.getByLabel('Mô tả hàng', { exact: true }).fill('Hàng đã chỉnh');
  await page.getByRole('button', { name: 'Lưu bản khai liên kho', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Gửi duyệt yêu cầu', exact: true })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Gửi duyệt yêu cầu', exact: true }).click();
  await page.getByRole('button', { name: 'Duyệt yêu cầu', exact: true }).click();
  await page.getByRole('combobox', { name: /Quyết định/ }).press('ArrowDown'); await page.getByText('Thông tin đầy đủ — duyệt', { exact: true }).last().click();
  await page.getByRole('button', { name: 'Lưu quyết định', exact: true }).click();
  await expect(page.getByText('Chờ khách xác nhận trên app', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Chốt dịch vụ', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Hủy đơn', exact: true })).toBeVisible();
  expect(state.writes.some(w => w.path.endsWith('/confirm-service'))).toBe(false);
  expect(state.getOrder()?.items[0].packages[0].status).toBe('DRAFT');
  const commands = state.writes.filter(w => w.path.startsWith('/hub/orders') && !w.path.endsWith('/warehouse-quote'));
  expect(commands).toHaveLength(3);
  for (const write of commands) expect(write.key).toMatch(/^[0-9a-f-]{36}$/);
  const edited = state.writes.find(w => w.path === '/hub/orders/' + orderId)?.body;
  expect(edited).toMatchObject({ sourceLocationId: sourceId, destinationLocationId: destId, customerId, version: 1,
    items: [expect.objectContaining({ description: 'Hàng đã chỉnh' })] });
  expect(edited).not.toHaveProperty('stops');
  await page.reload();
  await expect(page.getByText('Chờ khách xác nhận trên app', { exact: true })).toBeVisible();
});

test('Admin can request cancellation of a confirmed order and cannot repeat a pending cancellation', async ({ page }) => {
  await fixture(page, false);
  const order = { id: orderId, orderNumber: 'HUB-CANCEL-TEST', status: 'CONFIRMED', version: 4,
    serviceConfirmedAt: '2026-12-17T01:00:00Z',
    transportMode: 'HUB_TO_HUB', reviewStatus: 'APPROVED', hubCancellationPending: false, customer,
    customerId, branchId, totalPackages: 1, totalWeightKg: 1, totalVolumeM3: 0.001, totalWeightG: '1000',
    totalVolumeMm3: '1000000', operationalTimezone: 'Asia/Ho_Chi_Minh', packageDataStatus: 'COMPLETE',
    stops: warehouses.map((warehouse, i) => ({
      id: 'stop-' + i, orderId, type: i ? 'DELIVERY' : 'PICKUP', sequence: i + 1, locationId: warehouse.id,
      address: warehouse.address, latitude: warehouse.latitude, longitude: warehouse.longitude,
      contactName: 'Test', contactPhone: '0000000000', contactEmail: null, windowStart: null, windowEnd: null, serviceDurationMinutes: 10,
    })), items: [] };
  await page.route('https://hub-api.test/hub/orders**', route => {
    expect(route.request().method()).toBe('GET');
    return route.fulfill({ json: { total: 1, page: 1, pageSize: 20, items: [order] } });
  });
  await page.goto('/hub-orders');
  const row = page.getByRole('row').filter({ hasText: 'HUB-CANCEL-TEST' });
  await expect(row).toBeVisible();
  await expect(row.getByRole('button', { name: 'Hủy đơn', exact: true })).toBeVisible();
  order.status = 'ASSIGNED';
  order.hubCancellationPending = true;
  await page.reload();
  await expect(page.getByText('Chờ kho nhận lại kiện', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Chờ kho nhận lại kiện', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Hủy đơn', exact: true })).toHaveCount(0);
});

test('order relay timeline shows warehouse custody and the parcel under reconciliation', async ({ page }) => {
  await fixture(page, false);
  const order = { id: orderId, orderNumber: 'ORDER-RELAY', status: 'IN_TRANSIT', version: 4,
    transportMode: 'HUB_TO_HUB', reviewStatus: 'APPROVED', hubRelayLocationId: destId, customer, customerId, branchId,
    totalPackages: 2, totalWeightKg: 2, totalVolumeM3: 0.002, totalWeightG: '2000', totalVolumeMm3: '2000000',
    operationalTimezone: 'Asia/Ho_Chi_Minh', packageDataStatus: 'COMPLETE', stops: [], items: [] };
  await page.route('https://hub-api.test/hub/orders**', route => {
    if (new URL(route.request().url()).pathname.endsWith('/tracking')) return route.fulfill({ json: {
      itinerary: [{ trip: { id: 'first', tripNumber: 'CHUYEN-1', status: 'IN_PROGRESS', hubRelayLeg: 'INBOUND' } }],
      packages: [{ id: 'good', packageCode: 'PKG-GOOD', status: 'READY', currentLocation: { name: 'Kho trung chuyển thử' }, currentTrip: null },
        { id: 'missing', packageCode: 'PKG-MISSING', status: 'LOADED', currentTrip: { tripNumber: 'CHUYEN-1' }, currentLocation: null,
          events: [{ eventType: 'WAREHOUSE_DISCREPANCY' }] }],
    } });
    return route.fulfill({ json: { total: 1, page: 1, pageSize: 20, items: [order] } });
  });
  await page.goto('/hub-orders');
  await page.getByRole('button', { name: 'Hành trình trung chuyển', exact: true }).click();
  const modal = page.getByRole('dialog');
  await expect(modal.getByText('Chặng đến kho · CHUYEN-1')).toBeVisible();
  await expect(modal.getByRole('row').filter({ hasText: 'PKG-GOOD' })).toContainText('Kho trung chuyển thử');
  await expect(modal.getByRole('row').filter({ hasText: 'PKG-MISSING' })).toContainText('Cần đối soát');
});

test('warehouse confirms the checked unload sequence before departure', async ({ page }) => {
  await fixture(page, true);
  let pending = true;
  const stopId = 'pickup-cancel', stamp = '2026-12-05T02:00:00Z';
  await page.route(`https://hub-api.test/warehouses/${sourceId}/stops?**`, route => route.fulfill({ json: {
    total: 1, page: 1, pageSize: 25, items: [{ id: stopId, stopType: 'PICKUP', status: 'COMPLETED',
      actualArrivalTime: stamp, actualDepartureTime: null, plannedArrivalTime: stamp, tasks: [],
      trip: { id: 'trip-cancel', tripNumber: 'HUB-CANCEL-TEST', status: 'IN_PROGRESS', version: pending ? 7 : 8 },
      cancellations: pending ? [{ orderId, orderNumber: 'DON-HUY', packageCodes: ['PKG-TOP', 'PKG-BOTTOM'] }] : [],
    }],
  } }));
  await page.route(`https://hub-api.test/warehouses/${sourceId}/stops/${stopId}/orders/${orderId}/cancellation-unload`, route => {
    expect(route.request().postDataJSON()).toEqual({ version: 7 });
    expect(route.request().headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    pending = false;
    return route.fulfill({ status: 201, json: { id: orderId, status: 'CANCELLED' } });
  });
  await page.goto('/warehouses');
  await page.getByRole('tab', { name: 'Chuyến tại kho' }).click();
  await page.getByRole('button', { name: /^Điểm dừng chuyến / }).click();
  await expect(page.getByRole('button', { name: 'Xác nhận xe rời' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Nhận lại kiện · DON-HUY' }).click();
  await expect(page.locator('ol li')).toHaveText(['PKG-TOP', 'PKG-BOTTOM']);
  await page.getByRole('button', { name: 'Xác nhận nhận lại', exact: true }).click();
  await expect(page.getByText('Đã bàn giao · Chờ tài xế xác nhận rời kho trên ứng dụng.')).toBeVisible();
});

test('Admin sees new driver reports in the trip incident inbox and can acknowledge them', async ({ page }) => {
  await fixture(page, false);
  await page.clock.install();
  const tripId = '00000000-0000-4000-8000-000000000010';
  const report = { id: 'field-report', tripId, kind: 'VEHICLE_BREAKDOWN', continuation: 'STOP_REQUIRED', note: 'Hỏng xe tại kho',
    locationNote: 'Cổng kho HCM', trip: { tripNumber: 'TRIP-REPORT', managingBranchId: branchId, managingBranch: { name: 'Chi nhánh HCM' } },
    status: 'OPEN', version: 1, observedAt: '2026-12-14T00:00:00Z', receivedAt: '2026-12-14T00:01:00Z',
    acknowledgedAt: null as string | null, resolvedAt: null, latestDriverMessage: null as string | null,
    assignment: { driver: { fullName: 'Tài xế QA' } }, vehicle: { plateNumber: '51C-012.34' } };
  let reported = false;
  await page.route('https://hub-api.test/hub/trip-incidents?*', route => {
    expect(new URL(route.request().url()).searchParams.get('priority')).toBe('ACTIVE');
    return route.fulfill({ json: { items: reported ? [report] : [], total: Number(reported), counts: {
      open: Number(reported && report.status === 'OPEN'), acknowledged: Number(report.status === 'ACKNOWLEDGED'), resolved: 0, urgent: Number(reported),
    } } });
  });
  await page.route(`**/hub/trips/${tripId}/trip-incidents/${report.id}/actions`, route => {
    expect(route.request().headers()['idempotency-key']).toBeTruthy();
    expect(route.request().postDataJSON()).toEqual({ action: 'ACKNOWLEDGE', version: 1, driverMessage: 'Chờ xe thay thế tại kho.' });
    Object.assign(report, { status: 'ACKNOWLEDGED', version: 2, acknowledgedAt: '2026-12-14T00:02:00Z', latestDriverMessage: 'Chờ xe thay thế tại kho.' });
    return route.fulfill({ status: 201, json: { id: report.id, status: report.status, version: report.version } });
  });
  await page.goto('/trips');
  const nav = page.getByRole('menu', { name: 'Danh mục chức năng' });
  await expect(nav.getByRole('menuitem', { name: 'Giám sát chuyến' })).toBeVisible();
  await expect(nav.getByRole('menuitem', { name: 'Sự cố phát sinh' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sự cố trong chuyến' }).click();
  await expect(page).toHaveURL(/view=incidents/);
  await expect(page.getByText('Không có sự cố nào đang chờ xử lý.')).toBeVisible();
  reported = true;
  await page.clock.fastForward(31000);
  await expect(page.getByText(report.note)).toBeVisible();
  await expect(page.getByText('Tài xế QA · 51C-012.34')).toBeVisible();
  await expect(page.getByRole('button', { name: 'TRIP-REPORT' })).toBeVisible();
  await page.getByRole('button', { name: 'Tiếp nhận', exact: true }).click();
  await page.getByRole('textbox', { name: 'Phản hồi cho tài xế' }).fill('Chờ xe thay thế tại kho.');
  await page.getByRole('button', { name: 'Gửi cho tài xế' }).click();
  await expect(page.getByText('Đã tiếp nhận và gửi hướng xử lý cho tài xế.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Sự cố trong chuyến' }).getByText('Chờ xe thay thế tại kho.')).toBeVisible();
});

test('Admin confirms actual costs only for a completed trip', async ({ page }) => {
  await fixture(page, false);
  const token = 'a'.repeat(64);
  let confirmed = false;
  await page.route('https://hub-api.test/trip-costs/actual?*', route => {
    const base = { driverName: 'Tài xế QA', estimateVnd: '120000.0000', actual: [
      { currency: 'VND', reported: '150000.0000', approved: confirmed ? '150000.0000' : null },
    ], differenceVnd: '30000.0000', pendingCount: confirmed ? 0 : 1, confirmationToken: confirmed ? null : token };
    return route.fulfill({ json: { page: 1, pageSize: 25, total: 2, items: [
      { ...base, id: 'done', tripNumber: 'TRIP-DONE', status: 'COMPLETED', actualEndTime: '2026-12-14T03:00:00Z' },
      { ...base, id: 'running', tripNumber: 'TRIP-RUNNING', status: 'IN_PROGRESS', actualEndTime: null, confirmationToken: null },
    ] } });
  });
  await page.route('https://hub-api.test/trip-costs/actual/done/confirm', route => {
    expect(route.request().postDataJSON()).toEqual({ confirmationToken: token });
    confirmed = true;
    return route.fulfill({ json: { confirmed: true }, status: 201 });
  });
  await page.goto('/actual-costs');
  const nav = page.getByRole('menu', { name: 'Danh mục chức năng' });
  for (const name of ['Kho và tuyến phục vụ', 'Duyệt đơn hàng', 'Giám sát chuyến']) {
    await expect(nav.getByRole('menuitem', { name, exact: true })).toBeVisible();
  }
  const completed = page.getByRole('row').filter({ hasText: 'TRIP-DONE' });
  await expect(completed.getByText('30.000 đ', { exact: true })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'TRIP-RUNNING' }).getByRole('button', { name: 'Xác nhận chi phí thực tế' })).toHaveCount(0);
  await completed.getByRole('button', { name: 'Xác nhận chi phí thực tế' }).click();
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect(completed.getByText('Đã xác nhận', { exact: true })).toBeVisible();
});

test('admin network metadata with mock API: stable region id, province update and reload', async ({ page }) => {
  const state = await fixture(page, false, true);
  await page.goto('/warehouses');
  await page.getByRole('tab', { name: 'Miền & mã tỉnh', exact: true }).click();
  await page.getByRole('button', { name: 'Gán miền', exact: true }).click();
  const region = page.getByRole('combobox', { name: 'Miền quản lý của chi nhánh', exact: true });
  await region.press('ArrowDown'); await region.press('Enter');
  await page.getByRole('button', { name: 'Lưu miền chi nhánh', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'Miền Bắc', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sửa mã tỉnh', exact: true }).click();
  await page.getByLabel('Mã tỉnh theo quy ước dữ liệu', { exact: true }).fill(' SG ');
  await page.getByRole('button', { name: 'Lưu mã tỉnh kho', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'SG', exact: true })).toBeVisible();
  const regionWrite = state.writes.find(w => w.path.endsWith('/region'));
  expect(regionWrite?.body).toEqual({ regionId: 'hub-region-north', expectedUpdatedAt: '2026-12-01T00:00:00.000Z' });
  expect(state.writes.find(w => w.path.endsWith('/province'))?.body).toEqual({ provinceCode: 'SG', expectedUpdatedAt: '2026-12-01T00:00:00.000Z' });
  expect(regionWrite?.key).toMatch(/^[0-9a-f-]{36}$/);
  await page.reload();
  await page.getByRole('tab', { name: 'Miền & mã tỉnh', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Miền Bắc', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'SG', exact: true })).toBeVisible();
});

for (const existing of [true,false]) test('driver onboarding '+(existing?'existing':'new'), async ({page})=>{
  await fixture(page,false,true);
  const profile={id:customerId,driverId:vehicleId,employeeCode:'NV-QA',version:1,branchId,fullName:'Võ Anh Tuấn',hasPhone:true,hasCitizenId:true};
  await page.route('**/users?**',route=>route.fulfill({json:{items:[],total:0,page:1,pageSize:20}}));
  await page.route('**/users/staff/profiles?**',route=>route.fulfill({json:{items:[profile],more:false}}));
  const username='driver_voanhtuan_2';
  await page.route('**/users/staff/preview',route=>route.fulfill({json:{username,hasDefault:true}}));
  let saves=0;
  await page.route('**/users/staff',route=>{
    const data=route.request().postDataJSON();
    expect(data).toMatchObject({branchId,roleCode:'DRIVER',fullName:profile.fullName,mode:existing?'existing':'new'});
    expect(data.password).toBeUndefined();
    if(existing) expect(data.driverId).toBe(vehicleId);
    else expect(data.licenseNumber).toBe('QA-TEST');
    saves++;
    return saves===1?route.fulfill({status:409,json:{message:'Trùng hồ sơ',code:'CONFLICT'}}):route.fulfill({status:201,json:{employeeId:profile.id,username}});
  });
  await page.goto('/accounts');
  await page.getByRole('button',{name:'Tạo tài khoản'}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('Vai trò',{exact:true}).click();
  await page.getByRole('option',{name:'Tài xế',exact:true}).click();
  if(existing){
    await dialog.getByRole('combobox',{name:'Hồ sơ nhân viên'}).fill('NV-QA');
    await page.locator('.ant-select-item-option').filter({hasText:'NV-QA'}).click();
    await expect(dialog.getByLabel('Chi nhánh được cấp')).toBeDisabled();
    await expect(dialog.getByLabel('Số giấy phép lái xe')).toHaveCount(0);
  }else{
    await dialog.getByText('Tạo hồ sơ mới').click();
    await dialog.getByLabel('Chi nhánh được cấp').click();
    await page.locator('.ant-select-item-option').filter({hasText:'Chi nhánh HCM'}).click();
    for(const [field,value] of Object.entries({'Họ tên':profile.fullName,'Điện thoại':'0900000000','CCCD':'123456789012','Số giấy phép lái xe':'QA-TEST','Hạng giấy phép':'C','Ngày hết hạn giấy phép':'2099-01-01'})) await dialog.getByLabel(field).fill(value);
  }
  await expect(dialog.getByLabel('Username')).toHaveValue(username);
  await dialog.getByText('Lưu tài khoản').click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog.getByLabel('Họ tên')).toHaveValue(profile.fullName);
  await dialog.getByText('Lưu tài khoản').click();
  await expect(dialog).toHaveCount(0);
  expect(saves).toBe(2);
});

test('staff picker scrolls to the next batch and searches beyond loaded profiles', async ({ page }) => {
  await fixture(page, false, true);
  const profile = (n: number) => ({
    id: 'employee-' + n, fullName: 'Tài xế số ' + n, employeeCode: 'NV-' + n, branchId,
    driverId: 'driver-' + n, version: 1, hasPhone: true, hasCitizenId: true,
  });
  const requests: string[] = [];
  await page.route('**/users?**', route => route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } }));
  await page.route('**/users/staff/profiles?**', route => {
    const params = new URL(route.request().url()).searchParams;
    const search = params.get('search');
    const batch = Number(params.get('page'));
    requests.push((search || 'all') + '/' + batch);
    const items = search === 'NV-103' ? [profile(103)] : batch === 1
      ? Array.from({ length: 25 }, (_, i) => profile(i + 1)) : [profile(26)];
    return route.fulfill({ json: { items, more: !search && batch === 1 } });
  });
  await page.route('**/users/staff/preview', route => route.fulfill({ json: { username: 'driver_qa', hasDefault: true } }));
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Tạo tài khoản' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Vai trò', { exact: true }).click();
  await page.getByRole('option', { name: 'Tài xế', exact: true }).click();
  const picker = dialog.getByRole('combobox', { name: 'Hồ sơ nhân viên' });
  await picker.click();
  const list = page.locator('.ant-select-dropdown:visible .rc-virtual-list-holder').filter({ hasText: 'NV-' });
  await expect(list.getByText(/NV-1 ·/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: /^(Trước|Sau)$/ })).toHaveCount(0);
  await list.hover();
  await page.mouse.wheel(0, 1600);
  await expect.poll(() => requests.includes('all/2')).toBe(true);
  await page.mouse.wheel(0, 400);
  await list.getByText(/NV-26 ·/).click();
  await expect(dialog.getByLabel('Họ tên')).toHaveValue('Tài xế số 26');
  await picker.fill('NV-103');
  await list.getByText(/NV-103 ·/).click();
  await expect(dialog.getByLabel('Họ tên')).toHaveValue('Tài xế số 103');
  expect(requests).toContain('NV-103/1');
  expect(requests.filter(r => r === 'all/2')).toHaveLength(1);
});

test('assigned warehouse scrolls and searches later pages without pager controls', async ({page}) => {
  await fixture(page, false, true);
  const calls: number[] = [];
  await page.route('**/users?**', r => r.fulfill({json:{items:[],total:0,page:1,pageSize:20}}));
  await page.route('**/warehouses/network?**', r => {
    const n = Number(new URL(r.request().url()).searchParams.get('page'));
    calls.push(n);
    const items = Array.from({length:n===3?1:25}, (_,i) => {
      const k = (n-1)*25+i+1;
      return {...warehouses[0],id:'wh-'+k,code:'WH-'+k,name:k===51?'Kho Phú Tài':'Kho số '+k};
    });
    return r.fulfill({json:{items,page:n,pageSize:25,total:51}});
  });
  await page.goto('/accounts');
  await page.getByRole('button',{name:'Tạo tài khoản'}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Vai trò',{exact:true}).click();
  await page.getByRole('option',{name:'Nhân viên kho',exact:true}).click();
  await dialog.getByText('Tạo hồ sơ mới').click();
  const picker = dialog.getByRole('combobox',{name:'Kho được cấp'});
  await picker.click();
  const list = page.locator('.ant-select-dropdown:visible .rc-virtual-list-holder').filter({hasText:'WH-'});
  await expect(list.getByText(/WH-1 —/)).toBeVisible();
  await expect(dialog).not.toContainText(/Kho: trước|Kho: sau|Trang 1/);
  await list.hover();
  await page.mouse.wheel(0,1600);
  await expect.poll(()=>calls).toEqual([1,2]);
  await picker.fill('phu tai');
  await list.getByText('WH-51 — Kho Phú Tài').click();
  await expect(dialog.getByTitle('WH-51 — Kho Phú Tài')).toBeVisible();
  await expect(dialog.getByTitle('HCM · Chi nhánh HCM')).toBeVisible();
  expect(calls).toEqual([1,2,3]);
});
