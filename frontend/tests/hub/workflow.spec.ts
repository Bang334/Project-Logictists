import { expect, test, type Page } from '@playwright/test';
import type { HubOrder, HubOrderInput, HubReadyOrder, Receipt, ReceiptInput } from '../../src/types/hub';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const branchId = '00000000-0000-4000-8000-000000000001', sourceId = '00000000-0000-4000-8000-000000000002', destId = '00000000-0000-4000-8000-000000000003';
const customerId = '00000000-0000-4000-8000-000000000004', orderId = '00000000-0000-4000-8000-000000000005', packageId = '00000000-0000-4000-8000-000000000006';
const warehouses = [{ id: sourceId, code: 'HCM', name: 'Kho HCM', address: 'Kho nguồn HCM', managingBranchId: branchId, latitude: 10.8, longitude: 106.6, active: true },
  { id: destId, code: 'DL', name: 'Kho Đà Lạt', address: 'Kho đích Đà Lạt', managingBranchId: '00000000-0000-4000-8000-000000000007', latitude: 11.9, longitude: 108.4, active: true }];
const customer = { id: customerId, code: 'SHOP-1', name: 'Shop thử nghiệm', phone: '0000000000', email: null, address: null, contactPerson: null, taxCode: null, version: 1, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', branches: [{ id: branchId, code: 'HCM', name: 'Chi nhánh HCM', active: true }], canEdit: true, canManageScope: false };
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
async function fixture(page: Page, warehouseRole: boolean, admin = false) {
  let receipt: Receipt | undefined, order: HubOrder | undefined, confirmed = false, firstConfirm = true;
  let regionId: string | null = null;
  const warehouseRows = warehouses.map(w => ({ ...w, updatedAt: '2026-12-01T00:00:00.000Z' }));
  const confirmations: Array<{ key: string | undefined; body: unknown }> = [];
  const writes: Array<{ path: string; key: string | undefined; body: unknown }> = [];
  const permissions = warehouseRole ? ['warehouses.read','warehouses.receive','warehouses.release'] : admin ? ['warehouses.read','warehouses.manage','branches.manage'] : ['orders.read','orders.write','customers.read','warehouses.read','trips.read','trips.plan','trips.publish'];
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
    if (path === '/auth/profile') return response({ id: 'fixture-user', username: 'fixture', fullName: 'Tài khoản kiểm thử', role: admin ? 'ADMIN' : warehouseRole ? 'STAFF' : 'DISPATCHER', companyScope: admin,
      locationId: warehouseRole ? sourceId : null, permissions, branches: [{ id: branchId, code: 'HCM', name: 'Chi nhánh HCM' }],
      grants: [{ role: admin ? 'ADMIN' : warehouseRole ? 'WAREHOUSE_OPERATOR' : 'TRANSPORT_DISPATCHER', scopeType: admin ? 'COMPANY' : warehouseRole ? 'LOCATION' : 'BRANCH', branchId: admin ? null : branchId, locationId: warehouseRole ? sourceId : null, permissions }] });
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
    if (path === '/customers/lookup') return response(paged([customer]));
    if (path === `/customers/${customerId}`) return response(customer);
    if (path === '/warehouses' && request.method() === 'GET') return response(paged([warehouseRows[0]]));
    if (path.endsWith('/inbound-orders')) return response(paged(confirmed ? [] : [{ id: orderId, orderNumber: 'HUB-TEST', customer: { name: 'Shop thử nghiệm' }, packages: [{ id: packageId, packageCode: 'PKG-TEST', declaredLengthMm: 100, declaredWidthMm: 100, declaredHeightMm: 100, declaredWeightG: '1000' }] }]));
    if (path.endsWith('/vehicles')) return response(paged([]));
    if (path.endsWith('/packages')) return response(paged(confirmed ? [{ id: packageId, packageCode: 'PKG-TEST', status: 'READY', weightG: '1000', lengthMm: 100, widthMm: 100, heightMm: 100 }] : []));
    if (path.endsWith('/stops')) return response(paged([]));
    if (path === '/warehouses/service-routes') return response(paged([]));
    if (path.endsWith('/receipts') && request.method() === 'GET') return response(paged(receipt ? [receipt] : []));
    if (request.method() === 'POST') writes.push({ path, key: request.headers()['idempotency-key'], body: request.postDataJSON() });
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
    if (path === `/hub/orders/${orderId}` && order) return response(order);
    if (path.startsWith(`/hub/orders/${orderId}/`) && order) {
      const input = request.postDataJSON();
      expect(input.version).toBe(order.version);
      if (path.endsWith('/submit')) order.reviewStatus = 'SUBMITTED';
      else if (path.endsWith('/review')) order.reviewStatus = input.decision;
      else if (path.endsWith('/confirm-service')) { order.status = 'CONFIRMED'; order.serviceConfirmedAt = new Date().toISOString(); }
      order.version++; return response(order);
    }
    return response({ message: `Endpoint fixture chưa khai báo: ${path}` }, 404);
  });
  return { confirmations, writes, getOrder: () => order };
}

test('order filters send warehouse/status/date criteria and reset paging with mock API', async ({ page }) => {
  await fixture(page, false);
  await page.goto('/hub-orders');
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
});

test('READY from another branch shows only its planning summary and opens it without requesting the original order', async ({ page }) => {
  await fixture(page, false);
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
  await page.getByText('Yêu cầu thuộc chi nhánh', { exact: true }).click();
  await page.getByText('READY toàn mạng để ghép chuyến', { exact: true }).last().click();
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

test('hub trip monitoring displays warehouse discrepancy and package history instead of legacy mobile evidence', async ({ page }) => {
  await fixture(page, false);
  const tripId = '00000000-0000-4000-8000-000000000099', stamp = '2026-12-01T00:00:00Z';
  await page.route('https://hub-api.test/trip-monitoring/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/package-events')) return route.fulfill({ json: { total: 1, page: 1, pageSize: 20, version: 2, items: [{ id: 'event', packageId, eventType: 'WAREHOUSE_DISCREPANCY', locationId: destId, warehouseReceiptItemId: 'receipt-line', occurredAt: stamp }] } });
    if (path.endsWith('/events')) return route.fulfill({ json: { total: 0, page: 1, pageSize: 20, version: 2, items: [] } });
    return route.fulfill({ json: { id: tripId, tripNumber: 'HUB-TRIP-TEST', status: 'IN_PROGRESS', version: 2, updatedAt: stamp,
      plannedStartTime: stamp, plannedEndTime: stamp, actualStartTime: stamp, actualEndTime: null, fetchedAt: stamp,
      managingBranch: { id: branchId, name: 'Chi nhánh HCM' }, vehicle: { id: 'vehicle', plateNumber: 'DEMOHUBSGN' }, assignments: [], routeGeometry: null, loadPlan: null, snapshot: null, executionSource: 'HUB_WAREHOUSE',
      warehouseReceipts: [{ id: 'receipt', receiptNumber: 'WRC-HUB-TEST', status: 'CONFIRMED', receivedAt: stamp, tripStopId: 'stop', locationId: destId, items: [{ id: 'receipt-line', packageId, result: 'MISSING', condition: null, discrepancyReason: 'Thiếu kiện theo kiểm đếm' }] }],
      stops: [{ id: 'stop', sequence: 1, stopType: 'DELIVERY', address: 'Kho đích', status: 'ARRIVED', plannedArrivalTime: stamp, plannedDepartureTime: stamp, actualArrivalTime: stamp, actualDepartureTime: null,
        tasks: [{ id: 'task', action: 'UNLOAD', plannedQuantity: 1, actualQuantity: 0, package: { id: packageId, packageCode: 'PKG-HUB' }, order: { id: orderId, orderNumber: 'HUB-ORDER' }, orderStop: null, pickupResult: null, deliveryState: null, deliveryResults: [] }] }],
    } });
  });
  await page.goto('/trips?trip=' + tripId);
  await expect(page.getByRole('heading', { name: 'Phiếu nhận tại kho đích', exact: true })).toBeVisible();
  await page.getByText(/WRC-HUB-TEST/).click();
  await expect(page.getByRole('cell', { name: 'Thiếu kiện theo kiểm đếm', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Chênh lệch giao nhận', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(/WRC-HUB-TEST/)).toBeVisible();
});

test('warehouse web workflow with mock API: measurements, failed confirmation/retry, reload and role boundary', async ({ page }) => {
  const state = await fixture(page, true);
  await page.goto('/warehouses');
  await expect(page.getByRole('button', { name: 'Mở kho', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Chọn kiện lập phiếu nhận' }).click();
  await page.getByRole('dialog').getByRole('checkbox').first().check();
  await page.getByRole('button', { name: 'Lập phiếu kiểm đếm', exact: true }).click();
  await expect(page.getByLabel('Dài thực tế (mm)', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('Dài thực tế (mm)', { exact: true })).toBeDisabled();
  const resultSelect = page.getByRole('combobox', { name: 'Kết quả kiện 1', exact: true });
  await resultSelect.press('ArrowDown');
  await page.getByText('Thực nhận', { exact: true }).last().click();
  const conditionSelect = page.getByRole('combobox', { name: 'Tình trạng kiện 1', exact: true });
  await expect(conditionSelect).toBeEnabled();
  await conditionSelect.press('ArrowDown');
  await page.getByText('Nguyên vẹn', { exact: true }).last().click();
  for (const label of ['Dài thực tế (mm)','Rộng thực tế (mm)','Cao thực tế (mm)']) await page.getByLabel(label, { exact: true }).fill('100');
  await page.getByLabel('Khối lượng thực tế (g)', { exact: true }).fill('1000');
  await page.getByRole('button', { name: 'Lưu phiếu kiểm đếm', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Phiếu kiểm đếm' }).click();
  await expect(page.getByText('WRC-TEST', { exact: true })).toBeVisible();
  const confirm = async () => { await page.getByRole('button', { name: 'Xác nhận phiếu', exact: true }).click(); await page.getByRole('button', { name: 'Xác nhận thực nhận', exact: true }).click(); };
  await confirm();
  await expect(page.getByText('Kiểm thử: chưa xác nhận, hãy thử lại', { exact: true })).toBeVisible();
  await expect(page.getByText('DRAFT', { exact: true })).toBeVisible();
  await confirm();
  await expect(page.getByText('CONFIRMED', { exact: true })).toBeVisible();
  expect(state.confirmations).toHaveLength(2);
  expect(state.confirmations[0].key).toBe(state.confirmations[1].key);
  expect(state.confirmations[0].key).toMatch(/^[0-9a-f-]{36}$/);
  expect(state.writes.find(w => w.path.endsWith('/receipts'))?.body).toMatchObject({ receiptType: 'FROM_SHIPPER', items: [{ packageId, result: 'RECEIVED', condition: 'GOOD', measuredWeightG: '1000' }] });
  await page.reload(); await page.getByRole('tab', { name: 'Kiện tại kho' }).click();
  await expect(page.getByText('PKG-TEST', { exact: true })).toBeVisible(); await expect(page.getByText('READY', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'Kho & giao nhận kiện' })).toBeVisible();
  await page.goto('/dispatch-auto');
  await expect(page.getByText('Không có quyền truy cập trong phạm vi đang chọn', { exact: true })).toBeVisible();
});

test('dispatcher web workflow with mock API: create, submit, review and service confirmation leaves packages DRAFT', async ({ page }) => {
  const state = await fixture(page, false);
  await page.goto('/hub-orders');
  await page.getByRole('button', { name: 'Tạo yêu cầu liên kho', exact: true }).click();
  await page.getByRole('combobox', { name: 'Kho nguồn', exact: true }).press('ArrowDown'); await page.getByText('HCM — Kho HCM', { exact: true }).last().click();
  await page.getByRole('combobox', { name: 'Kho đích', exact: true }).press('ArrowDown'); await page.getByText('DL — Kho Đà Lạt', { exact: true }).last().click();
  await page.getByRole('combobox', { name: 'Khách hàng', exact: true }).press('ArrowDown'); await page.getByText('SHOP-1 — Shop thử nghiệm', { exact: true }).last().click();
  await page.getByLabel('Họ tên', { exact: true }).nth(0).fill('Bên gửi kiểm thử'); await page.getByLabel('Họ tên', { exact: true }).nth(1).fill('Bên nhận kiểm thử');
  for (const phone of await page.getByLabel('Số điện thoại', { exact: true }).all()) await phone.fill('0000000000');
  await page.getByLabel('Thời gian xếp tại kho nguồn (phút)', { exact: true }).fill('10'); await page.getByLabel('Thời gian dỡ tại kho đích (phút)', { exact: true }).fill('10');
  await page.getByLabel('Mô tả hàng', { exact: true }).fill('Hàng thử nghiệm');
  for (const label of ['Dài mỗi kiện (mm)','Rộng mỗi kiện (mm)','Cao mỗi kiện (mm)']) await page.getByLabel(label, { exact: true }).fill('100');
  await page.getByLabel('Khối lượng mỗi kiện (g)', { exact: true }).fill('1000');
  await page.getByRole('button', { name: 'Lưu bản khai liên kho', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Gửi duyệt yêu cầu', exact: true })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Gửi duyệt yêu cầu', exact: true }).click();
  await page.getByRole('button', { name: 'Duyệt yêu cầu', exact: true }).click();
  await page.getByRole('combobox', { name: /Quyết định/ }).press('ArrowDown'); await page.getByText('Thông tin đầy đủ — duyệt', { exact: true }).last().click();
  await page.getByRole('button', { name: 'Lưu quyết định', exact: true }).click();
  await page.getByRole('button', { name: 'Chốt dịch vụ', exact: true }).click(); await page.getByRole('button', { name: 'Khách đã đồng ý', exact: true }).click();
  await expect(page.getByText('CONFIRMED', { exact: true })).toBeVisible();
  expect(state.getOrder()?.items[0].packages[0].status).toBe('DRAFT');
  for (const write of state.writes.filter(w => w.path.startsWith('/hub/orders'))) expect(write.key).toMatch(/^[0-9a-f-]{36}$/);
  const created = state.writes.find(w => w.path === '/hub/orders')?.body;
  expect(created).toMatchObject({ sourceLocationId: sourceId, destinationLocationId: destId, customerId, pickupServiceDurationMinutes: 10, deliveryServiceDurationMinutes: 10 });
  expect(created).not.toHaveProperty('stops');
  await page.reload(); await expect(page.getByText('CONFIRMED', { exact: true })).toBeVisible();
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
