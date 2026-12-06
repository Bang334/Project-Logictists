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
    if (path === '/auth/profile' || path === '/auth/refresh') {
      const profile = { id: 'fixture-user', username: 'fixture', fullName: 'Tài khoản kiểm thử', role: admin ? 'ADMIN' : warehouseRole ? 'STAFF' : 'DISPATCHER', companyScope: admin,
      locationId: warehouseRole ? sourceId : null, permissions, branches: [{ id: branchId, code: 'HCM', name: 'Chi nhánh HCM' }],
      grants: [{ role: admin ? 'ADMIN' : warehouseRole ? 'WAREHOUSE_OPERATOR' : 'TRANSPORT_DISPATCHER', scopeType: admin ? 'COMPANY' : warehouseRole ? 'LOCATION' : 'BRANCH', branchId: admin ? null : branchId, locationId: warehouseRole ? sourceId : null, permissions }] };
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
  const incident = { id: 'incident', kind: 'MISSING', status: 'OPEN', version: 1, dueAt: null, proposalTripVersion: null,
    stop: { address: 'Kho đích' }, assignee: null as { id: string; fullName: string } | null,
    package: { packageCode: 'PKG-HUB', order: { orderNumber: 'HUB-ORDER' }, currentLocation: null,
      currentTrip: { tripNumber: 'HUB-TRIP-TEST' } },
    events: [{ receiptItem: { result: 'MISSING', condition: null, discrepancyReason: 'Thiếu kiện theo kiểm đếm' } }],
  };
  await page.route('https://hub-api.test/hub/trips/' + tripId + '/incidents**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/actions')) {
      expect(route.request().postDataJSON()).toEqual({ action: 'take', version: 1, note: 'Đối chiếu phiếu xuất', dueAt: null });
      expect(route.request().headers()['idempotency-key']).toMatch(/^[a-f0-9-]{36}$/);
      Object.assign(incident, { status: 'IN_PROGRESS', version: 2, assignee: { id: 'fixture-user', fullName: 'Tài khoản kiểm thử' } });
      return route.fulfill({ status: 201, json: { id: 'incident', status: incident.status, version: incident.version } });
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
});

test('warehouse records an approved recovery and requires the handover name', async ({ page }) => {
  const state = await fixture(page, true);
  const stop = { id: 'recovery-stop', stopType: 'DELIVERY', status: 'ARRIVED', actualArrivalTime: '2026-12-06T08:00:00Z',
    actualDepartureTime: null, plannedArrivalTime: '2026-12-06T08:00:00Z', trip: { id: 'recovery-trip', tripNumber: 'HUB-RETURN', version: 7, status: 'IN_PROGRESS' },
    recoveryPackageIds: [packageId], tasks: [{ id: 'recovery-task', action: 'UNLOAD', actualQuantity: 0, package: { id: packageId, packageCode: 'PKG-RETURN' } }],
  };
  await page.route(`https://hub-api.test/warehouses/${sourceId}/stops?*`, route => route.fulfill({ json: { items: [stop], total: 1, page: 1, pageSize: 25 } }));
  await page.goto('/warehouses');
  await page.getByRole('tab', { name: 'Chuyến tại kho', exact: true }).click();
  await page.getByRole('button', { name: 'Lập phiếu nhận từ chuyến', exact: true }).click();
  for (const [name, option] of [['Kết quả kiện 1', 'Nhận giữ theo phương án đã duyệt'], ['Tình trạng kiện 1', 'Nguyên vẹn']]) {
    const select = page.getByRole('combobox', { name, exact: true });
    await page.locator('.ant-select').filter({ has: select }).locator('.ant-select-selector').click();
    await page.locator('.ant-select-dropdown:visible').getByText(option, { exact: true }).click();
  }
  await page.getByRole('button', { name: 'Lưu phiếu kiểm đếm', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(state.writes).toHaveLength(0);
  await page.getByLabel('Người bàn giao', { exact: true }).fill('Tài xế bàn giao');
  await page.getByRole('button', { name: 'Lưu phiếu kiểm đếm', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(state.writes.find(write => write.path.endsWith('/receipts'))?.body).toMatchObject({
    tripStopId: stop.id, handedOverByName: 'Tài xế bàn giao', items: [{ packageId, result: 'RETURNED_TO_WAREHOUSE', condition: 'GOOD' }],
  });
  await page.getByRole('tab', { name: 'Phiếu kiểm đếm', exact: true }).click();
  await expect(page.getByText('WRC-TEST', { exact: true })).toBeVisible();
});

test('dashboard filters network incidents and opens the selected trip', async ({ page }) => {
  await fixture(page, false);
  const common = { fetchedAt: '2026-12-06T08:00:00Z', openCount: 2, overdueCount: 1, observedStops: 3, lateStops: 1, emptyDistanceKm: null, actualCosts: null };
  const issue = { id: 'incident-1', kind: 'REJECTED', status: 'IN_PROGRESS', dueAt: '2026-12-06T06:00:00Z', assignee: { fullName: 'Điều phối A' },
    package: { packageCode: 'PKG-OVERDUE' }, stop: { address: 'Kho HCM', trip: { id: '00000000-0000-4000-8000-000000000099', tripNumber: 'TRIP-OVERDUE', managingBranch: { name: 'Chi nhánh HCM' } } } };
  await page.route('https://hub-api.test/dashboard/operations?*', route => {
    const overdue = new URL(route.request().url()).searchParams.get('incidents') === 'overdue';
    return route.fulfill({ json: { ...common, incidents: overdue ? [issue] : [issue, { ...issue, id: 'incident-2', dueAt: null, package: { packageCode: 'PKG-OPEN' } }] } });
  });
  await page.goto('/');
  await page.getByRole('menuitem', { name: 'Tổng quan vận hành' }).click();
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

test('warehouse confirms arrival and departure at a depot with the displayed version', async ({ page }) => {
  await fixture(page, true);
  const tripId = 'trip-milestone', stopId = 'start-depot', stamp = '2026-12-05T02:00:00Z';
  let version = 2;
  const writes: string[] = [];
  const stop = { id: stopId, stopType: 'DEPOT_START', status: 'PENDING', actualArrivalTime: null as string | null,
    actualDepartureTime: null as string | null, plannedArrivalTime: stamp, tasks: [] };
  await page.route(`https://hub-api.test/warehouses/${sourceId}/stops?**`, route => route.fulfill({ json: {
    total: 1, page: 1, pageSize: 25, items: [{ ...stop, trip: { id: tripId, tripNumber: 'HUB-MILESTONE',
      version, status: stop.actualDepartureTime ? 'IN_PROGRESS' : 'DISPATCHED' } }],
  } }));
  await page.route(`https://hub-api.test/warehouses/${sourceId}/trips/${tripId}/stops/${stopId}/*`, route => {
    const name = new URL(route.request().url()).pathname.split('/').pop()!;
    expect(route.request().postDataJSON()).toEqual({ version });
    expect(route.request().headers()['idempotency-key']).toMatch(/^[a-f0-9-]{36}$/);
    writes.push(name);
    if (name === 'arrive') { stop.actualArrivalTime = stamp; stop.status = 'COMPLETED'; }
    else stop.actualDepartureTime = stamp;
    version++;
    return route.fulfill({ status: 201, json: { id: tripId, version } });
  });
  await page.goto('/warehouses');
  await page.getByRole('tab', { name: 'Chuyến tại kho' }).click();
  await expect(page.getByRole('cell', { name: /^Kho xuất phát/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận xe rời' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Xác nhận xe đến' }).click();
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await page.getByRole('button', { name: 'Xác nhận xe rời' }).click();
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect(page.getByText(/Thực rời/)).toBeVisible();
  expect(writes).toEqual(['arrive', 'depart']);
});

test('dispatcher closes an eligible trip after reviewing the recorded depot arrival', async ({ page }) => {
  await fixture(page, false);
  const tripId = 'trip-ready-to-close', stamp = '2026-12-05T02:00:00Z';
  let completed = false;
  await page.route('https://hub-api.test/trip-monitoring/**', route => {
    if (new URL(route.request().url()).pathname.endsWith('/events') || new URL(route.request().url()).pathname.endsWith('/package-events')) {
      return route.fulfill({ json: { items: [], total: 0, version: 5, page: 1, pageSize: 20 } });
    }
    return route.fulfill({ json: {
      id: tripId, tripNumber: 'HUB-COMPLETE', status: completed ? 'COMPLETED' : 'IN_PROGRESS', version: completed ? 6 : 5,
      updatedAt: stamp, fetchedAt: stamp, plannedStartTime: stamp, plannedEndTime: stamp, actualStartTime: stamp,
      actualEndTime: completed ? stamp : null, managingBranch: { id: branchId, name: 'Chi nhánh HCM' },
      vehicle: { id: 'vehicle', plateNumber: 'TEST' }, assignments: [], routeGeometry: null, loadPlan: null, snapshot: null,
      executionSource: 'HUB_WAREHOUSE', warehouseReceipts: [], stops: [
        { id: 'pickup', sequence: 1, stopType: 'PICKUP', address: 'Kho nguồn', status: 'COMPLETED', plannedArrivalTime: stamp,
          plannedDepartureTime: stamp, actualArrivalTime: stamp, actualDepartureTime: stamp, tasks: [] },
        { id: 'end', sequence: 2, stopType: 'DEPOT_END', address: 'Kho kết thúc', status: 'COMPLETED', plannedArrivalTime: stamp,
          plannedDepartureTime: null, actualArrivalTime: stamp, actualDepartureTime: null, tasks: [] },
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
  await page.getByRole('button', { name: 'Kết thúc chuyến', exact: true }).click();
  await page.getByRole('button', { name: 'Xác nhận kết thúc', exact: true }).click();
  await expect.poll(() => completed).toBe(true);
  await expect(page.getByRole('button', { name: 'Kết thúc chuyến', exact: true })).toHaveCount(0);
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
  await page.locator('.ant-select').filter({ has: resultSelect }).locator('.ant-select-selector').click();
  await page.locator('.ant-select-dropdown:visible').getByText('Thực nhận', { exact: true }).click();
  const conditionSelect = page.getByRole('combobox', { name: 'Tình trạng kiện 1', exact: true });
  await expect(conditionSelect).toBeEnabled();
  await page.locator('.ant-select').filter({ has: conditionSelect }).locator('.ant-select-selector').click();
  await page.locator('.ant-select-dropdown:visible').getByText('Nguyên vẹn', { exact: true }).click();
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

test('loaded order cancellation waits for the warehouse to receive the packages', async ({ page }) => {
  await fixture(page, false);
  const order = { id: orderId, orderNumber: 'HUB-CANCEL-TEST', status: 'ASSIGNED', version: 4,
    transportMode: 'HUB_TO_HUB', reviewStatus: 'APPROVED', hubCancellationPending: false, customer,
    customerId, branchId, totalPackages: 1, totalWeightKg: 1, totalVolumeM3: 0.001, totalWeightG: '1000',
    totalVolumeMm3: '1000000', operationalTimezone: 'Asia/Ho_Chi_Minh', packageDataStatus: 'COMPLETE',
    stops: warehouses.map((warehouse, i) => ({
      id: 'stop-' + i, orderId, type: i ? 'DELIVERY' : 'PICKUP', sequence: i + 1, locationId: warehouse.id,
      address: warehouse.address, latitude: warehouse.latitude, longitude: warehouse.longitude,
      contactName: 'Test', contactPhone: '0000000000', contactEmail: null, windowStart: null, windowEnd: null, serviceDurationMinutes: 10,
    })), items: [] };
  await page.route('https://hub-api.test/hub/orders**', route => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ version: 4, reason: 'Khách đề nghị hủy' });
      expect(route.request().headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
      order.hubCancellationPending = true;
      return route.fulfill({ status: 201, json: order });
    }
    return route.fulfill({ json: { total: 1, page: 1, pageSize: 20, items: [order] } });
  });
  await page.goto('/hub-orders');
  await page.getByRole('button', { name: 'Hủy đơn', exact: true }).click();
  await page.getByLabel('Lý do hủy', { exact: true }).fill('Khách đề nghị hủy');
  await page.getByRole('button', { name: 'Gửi yêu cầu hủy', exact: true }).click();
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
  await expect(page.getByRole('button', { name: 'Xác nhận xe rời' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Nhận lại kiện · DON-HUY' }).click();
  await expect(page.locator('ol li')).toHaveText(['PKG-TOP', 'PKG-BOTTOM']);
  await page.getByRole('button', { name: 'Xác nhận nhận lại', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Xác nhận xe rời' })).toBeVisible();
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
