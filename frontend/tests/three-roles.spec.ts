import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const api = 'http://127.0.0.1:4022';
const roles = [
  { label: 'Quản trị viên', code: 'ADMIN', scope: 'COMPANY', heading: 'Dashboard vận hành vận tải' },
  { label: 'Trưởng chi nhánh', code: 'BRANCH_DISPATCH_LEAD', scope: 'BRANCH', heading: 'Duyệt kế hoạch liên kho' },
  { label: 'Điều phối viên vận tải', code: 'TRANSPORT_DISPATCHER', scope: 'BRANCH', heading: 'Yêu cầu vận chuyển liên kho' },
  { label: 'Nhân viên kho', code: 'WAREHOUSE_OPERATOR', scope: 'LOCATION', heading: 'Kho & giao nhận kiện' },
] as const;

function quickLogin(page: Page, label: string) {
  return page.getByRole('button', { name: `Đăng nhập nhanh ${label}`, exact: true }).click();
}

async function bearer(page: Page) {
  const token = await page.evaluate(() => sessionStorage.getItem('tms_token'));
  expect(token).toBeTruthy();
  return { Authorization: 'Bearer ' + token };
}

async function provideReviewQueue(page: Page) {
  await page.route(api + '/trips?status=PLANNED', async route => {
    const actual = await page.request.get(api + '/trips', { headers: route.request().headers() });
    expect(actual.ok()).toBeTruthy();
    const [trip] = await actual.json();
    expect(trip).toBeTruthy();
    // Keep the real scoped response shape; set states to exercise render-only approval and publish controls.
    await route.fulfill({ json: [
      { ...trip, status: 'PLANNED', approvedPlanVersion: null, tripNumber: 'UI-PLAN-PENDING' },
      { ...trip, id: randomUUID(), status: 'PLANNED', approvedPlanVersion: trip.version, tripNumber: 'UI-PLAN-APPROVED' },
    ] });
  });
}

for (const role of roles) {
  test(`${role.label} opens the correct workspace and retains its scope on reload`, async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: /^Đăng nhập nhanh/ })).toHaveCount(4);
    await quickLogin(page, role.label);
    await expect(page.getByRole('heading', { name: role.heading })).toBeVisible();
    const response = await page.request.get(api + '/auth/profile', { headers: await bearer(page) });
    expect(response.ok()).toBeTruthy();
    const user = await response.json();
    expect(user.grants).toHaveLength(1);
    expect(user.grants[0]).toMatchObject({ role: role.code, scopeType: role.scope });
    if (role.scope === 'COMPANY') {
      expect(user.grants[0].branchId).toBeNull();
      await expect(page.getByRole('menuitem', { name: 'Quản lý tài khoản' })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: 'Nhật ký thao tác' })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: 'Phát hành chuyến' })).toHaveCount(0);
    } else {
      expect(user.branches).toHaveLength(1);
      expect(user.grants[0].branchId).toBe(user.branches[0].id);
      await expect(page.getByRole('menuitem', { name: 'Quản lý tài khoản' })).toHaveCount(0);
      if (role.scope === 'LOCATION') expect(user.warehouseIds).toEqual([user.grants[0].locationId]);
    }
    await page.reload();
    await expect(page.getByRole('heading', { name: role.heading })).toBeVisible();
    if (role.scope !== 'COMPANY') {
      await page.goto('/accounts');
      await expect(page.getByText('Không có quyền truy cập trong phạm vi đang chọn')).toBeVisible();
    }
  });
}

test('fill button enables regular login in the mobile-width form', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Điền tài khoản Nhân viên kho' }).click();
  await expect(page.getByLabel('Tên đăng nhập')).toHaveValue('demo_warehouse');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Kho & giao nhận kiện' })).toBeVisible();
});

test('lead sees only approval work and views branch data without mutation controls', async ({ page }) => {
  await provideReviewQueue(page);
  await page.goto('/');
  await quickLogin(page, 'Trưởng chi nhánh');
  await expect(page.getByText('Kế hoạch chờ duyệt', { exact: true })).toBeVisible();
  await expect(page.getByText('UI-PLAN-PENDING', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('UI-PLAN-APPROVED', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Duyệt kế hoạch', exact: true })).toBeVisible();
  await expect(page.getByText('1. Thiết Lập Chuyến Đi Mới', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Điều phối tự động' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Phát hành chuyến' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Yêu cầu liên kho' }).click();
  await expect(page.getByRole('heading', { name: 'Yêu cầu vận chuyển liên kho' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tạo yêu cầu liên kho' })).toHaveCount(0);
  await expect(page.getByLabel('Phạm vi yêu cầu')).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Cấu hình áp dụng' }).click();
  await expect(page.getByRole('heading', { name: 'Cấu hình áp dụng' })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Bạn đang ở chế độ chỉ xem' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Lưu thay đổi' })).toHaveCount(0);
  await expect(page.getByLabel('Chọn phạm vi cấu hình')).toHaveCount(0);
  await page.goto('/dispatch-publish');
  await expect(page.getByText('Không có quyền truy cập trong phạm vi đang chọn')).toBeVisible();
});

test('dispatcher can create orders, see the READY queue and open a separate publishing desk', async ({ page }) => {
  await provideReviewQueue(page);
  await page.goto('/');
  await quickLogin(page, 'Điều phối viên vận tải');
  await expect(page.getByRole('button', { name: 'Tạo yêu cầu liên kho' })).toBeVisible();
  await page.getByText('Yêu cầu thuộc chi nhánh', { exact: true }).click();
  await page.getByText('READY toàn mạng để ghép chuyến', { exact: true }).last().click();
  await expect(page.getByRole('button', { name: 'Tạo yêu cầu liên kho' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Lập kế hoạch', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Lập kế hoạch liên kho' })).toBeVisible();
  await expect(page.getByText('1. Thiết Lập Chuyến Đi Mới', { exact: true })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Phát hành chuyến' }).click();
  await expect(page.getByRole('heading', { name: 'Phát hành chuyến' })).toBeVisible();
  await expect(page.getByText('Kế hoạch chờ phát hành', { exact: true })).toBeVisible();
  await expect(page.getByText('UI-PLAN-APPROVED', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('UI-PLAN-PENDING', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Phát Hành Chuyến \(Publish\)/i })).toBeEnabled();
  await expect(page.getByText('1. Thiết Lập Chuyến Đi Mới', { exact: true })).toHaveCount(0);
});

test('warehouse operator goes straight to the assigned warehouse and retains mobile navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await quickLogin(page, 'Nhân viên kho');
  await expect(page.getByText(/ROLE-LOCATION-0.*Kho demo TP.HCM/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mở kho', exact: true })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Tuyến phục vụ toàn mạng' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Phiếu kiểm đếm' })).toBeVisible();
  await page.getByRole('button', { name: 'Mở danh mục chức năng' }).click();
  await expect(page.getByRole('menuitem')).toHaveCount(1);
  await page.getByRole('menuitem', { name: 'Kho & giao nhận kiện' }).click();
  await expect(page.getByRole('dialog', { name: 'Danh mục chức năng' })).toBeHidden();
});

test('admin has four assignable roles and an edited account must sign in again', async ({ page }) => {
  await page.goto('/accounts');
  await quickLogin(page, 'Quản trị viên');
  await expect(page.getByRole('heading', { name: 'Quản lý tài khoản' })).toBeVisible();
  await page.getByRole('button', { name: 'Tạo tài khoản', exact: true }).click();
  await page.getByLabel('Vai trò', { exact: true }).click();
  await expect(page.getByRole('option')).toHaveCount(4);
  await expect(page.getByRole('option', {name:'Tài xế',exact:true})).toBeVisible();
  for (const role of roles.slice(1)) await expect(page.getByRole('option', { name: role.label, exact: true })).toBeVisible();

  const headers = await bearer(page);
  const admin = await (await page.request.get(api + '/auth/profile', { headers })).json();
  const branchIds = [admin.branches[0].id];
  const username = 'role_browser_' + randomUUID();
  const password = 'Browser-role-test-only-2026!';
  const create = await page.request.post(api + '/users', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: { username, password, fullName: 'Kiểm thử vai trò', branchIds, roleCode: 'BRANCH_DISPATCH_LEAD' },
  });
  expect(create.status()).toBe(201);
  const account = await create.json();
  const session = await page.request.post(api + '/auth/login', { data: { username, password } });
  expect(session.ok()).toBeTruthy();
  const oldToken = (await session.json()).accessToken;
  const change = await page.request.patch(api + '/users/' + account.id, {
    headers, data: { expectedUpdatedAt: account.updatedAt, fullName: account.fullName, branchIds, roleCode: 'TRANSPORT_DISPATCHER' },
  });
  expect(change.status()).toBe(200);
  expect((await page.request.get(api + '/auth/profile', { headers: { Authorization: 'Bearer ' + oldToken } })).status()).toBe(401);
  const relogin = await page.request.post(api + '/auth/login', { data: { username, password } });
  expect((await relogin.json()).user.grants[0].role).toBe('TRANSPORT_DISPATCHER');
});
