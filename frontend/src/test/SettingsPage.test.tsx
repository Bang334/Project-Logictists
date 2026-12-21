import { App } from 'antd';
import { AxiosHeaders } from 'axios';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { branchesApi, driverPayApi, settingsApi, transportSettingsApi, zonesApi } from '../api/client';
import SettingsPage from '../pages/SettingsPage';
import { canOpenTab } from '../utils/navigationAccess';
import type { ScopedSettingsResponse, SettingAuditLogsResponse } from '../types/settings';
import type { Branch, User } from '../types';

let mockPermissions = new Set<string>(['settings.read', 'settings.manage']);
let mockUser: User = {
  id: 'u-admin',
  username: 'admin',
  fullName: 'Quản trị viên',
  role: 'ADMIN',
  companyScope: true,
  branches: [],
  grants: [],
  permissions: ['settings.read', 'settings.manage'],
};

vi.mock('../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../api/client')>();
  return {
    ...original,
    branchesApi: {
      ...original.branchesApi,
      getAll: vi.fn(),
    },
    settingsApi: {
      ...original.settingsApi,
      getCompany: vi.fn(),
      updateCompany: vi.fn(),
      getBranch: vi.fn(),
      updateBranch: vi.fn(),
      resetBranchOverrides: vi.fn(),
      getAuditLogs: vi.fn(),
    },
    transportSettingsApi: {
      ...original.transportSettingsApi,
      list: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    },
    driverPayApi: { get: vi.fn(), update: vi.fn(), preview: vi.fn() },
    zonesApi: {
      ...original.zonesApi,
      list: vi.fn(),
    },
  };
});

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: mockUser,
    can: (permission: string) => mockPermissions.has(permission),
  }),
}));

const driverPayRates = { version: 1, fixedSalaryMonthly: 10_000_000, tripBasePay: 100_000, perKmPay: 1000,
  lateShiftPayPerHour: 20_000, nightPayPercent: 30, mealAllowance: 40_000 };

beforeEach(() => {
  vi.mocked(driverPayApi.get).mockResolvedValue(driverPayRates);
});

beforeAll(() => {
  const getStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => getStyle(el));
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
});

const axiosMeta = {
  status: 200,
  statusText: 'OK',
  headers: {},
  config: { headers: new AxiosHeaders() },
};

const sampleBranches: Branch[] = [
  {
    id: 'branch-hcm',
    code: 'HCM',
    name: 'Chi nhánh TP.HCM',
    address: 'Quận 1, TP.HCM',
    latitude: 10.77,
    longitude: 106.7,
    phone: '028123456',
    timezone: 'Asia/Ho_Chi_Minh',
    deliveryGraceDays: 2,
    lateDeliveryPenaltyMode: 'NONE',
    lateDeliveryPenaltyValue: '0',
  },
];

function makeCompanyResponse(overrides: Partial<ScopedSettingsResponse['company']> = {}): ScopedSettingsResponse {
  const company = {
    version: 1,
    updatedAt: '2026-11-14T10:00:00.000Z',
    stacking: {
      enabled: false,
      ownerMode: 'SAME_CUSTOMER' as const,
      maxTiers: 2,
      liftClearanceMm: 50,
      maxTopLoadPercent: 30,
    },
    optimization: {
      defaultSearchBudgetSeconds: 10,
      maxTimeSeconds: 120,
      hybridSeedCount: 0,
      dispatchPreparationMinutes: 20,
    },
    costPenalty: {
      fuelPricePerLiter: 23_500,
      monthlyWorkingMinutes: 10_560,
      workStartTime: '08:00',
      workEndTime: '17:00',
      deliveryGraceDays: 2,
      lateDeliveryPenaltyValue: 0,
    },
    ...overrides,
  };
  return {
    company,
    branch: null,
    effective: {
      scopeType: 'COMPANY',
      branchId: null,
      branchCode: null,
      branchName: null,
      companyVersion: company.version,
      branchVersion: 0,
      policyVersion: `company:v${company.version}`,
      updatedAt: company.updatedAt ?? '2026-11-14T10:00:00.000Z',
      overrides: { stacking: false, optimization: false, costPenalty: false },
      sources: { stacking: 'COMPANY', optimization: 'COMPANY', costPenalty: 'COMPANY' },
      stacking: company.stacking,
      optimization: company.optimization,
      costPenalty: company.costPenalty,
    },
  };
}

const sampleAuditLogs: SettingAuditLogsResponse = {
  items: [
    {
      id: 'audit-1',
      entityId: 'COMPANY',
      action: 'UPDATE_COMPANY_SETTINGS',
      performedBy: 'admin',
      actorFullName: 'Quản trị viên',
      timestamp: '2026-11-14T10:05:00.000Z',
      details: { scopeType: 'COMPANY', branchId: null },
      changeSummary: {
        versionFrom: 1,
        versionTo: 2,
        changes: {
          'stacking.enabled': { from: false, to: true },
          'stacking.ownerMode': { from: 'SAME_CUSTOMER', to: 'ANY_CUSTOMER' },
        },
      },
    },
  ],
  total: 1,
  page: 1,
  pageSize: 10,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockPermissions = new Set(['settings.read', 'settings.manage']);
  mockUser = {
    id: 'u-admin',
    username: 'admin',
    fullName: 'Quản trị viên',
    role: 'ADMIN',
    companyScope: true,
    branches: [],
    grants: [],
    permissions: ['settings.read', 'settings.manage'],
  };
  vi.mocked(branchesApi.getAll).mockResolvedValue({ ...axiosMeta, data: sampleBranches });
  vi.mocked(settingsApi.getCompany).mockResolvedValue({
    ...axiosMeta,
    data: makeCompanyResponse(),
  });
  vi.mocked(settingsApi.getAuditLogs).mockResolvedValue({
    ...axiosMeta,
    data: sampleAuditLogs,
  });
  vi.mocked(transportSettingsApi.list).mockResolvedValue({ ...axiosMeta, data: [] });
  vi.mocked(zonesApi.list).mockResolvedValue({ ...axiosMeta, data: [] });
});

it('cho phép Admin lưu cấu hình xếp chồng và số seed toàn công ty', async () => {
  const saved = makeCompanyResponse({
    version: 2,
    stacking: {
      enabled: true,
      ownerMode: 'ANY_CUSTOMER',
      maxTiers: 2,
      liftClearanceMm: 50,
      maxTopLoadPercent: 45,
    },
    optimization: {
      ...makeCompanyResponse().company.optimization,
      hybridSeedCount: 3,
      maxTimeSeconds: 3600,
      dispatchPreparationMinutes: 30,
    },
  });
  vi.mocked(settingsApi.updateCompany).mockResolvedValue({ ...axiosMeta, data: saved });

  render(<App><SettingsPage /></App>);

  await waitFor(() => expect(screen.getByLabelText('Bật xếp chồng hàng hóa')).toBeInTheDocument());
  expect(screen.getByText('Quyền chỉnh sửa (Admin)')).toBeInTheDocument();
  expect(screen.getByText('Lưu thay đổi').closest('button')).toBeDisabled();

  const stackSwitch = screen.getByLabelText('Bật xếp chồng hàng hóa');
  fireEvent.click(stackSwitch);
  fireEvent.change(screen.getByLabelText('Tỷ lệ tải đè tối đa lên kiện dưới'), {
    target: { value: '45' },
  });
  expect(screen.queryByLabelText('Ngưỡng dừng sớm')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Phạt đơn không thể xếp chuyến')).not.toBeInTheDocument();
  expect(screen.queryByText('Giới hạn số chuyến tối đa / ngày')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Phạt lệch tải')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Cho phép ghi đè trong màn hình Demo')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Phí lưu hàng trên xe')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Hình thức phạt giao trễ')).not.toBeInTheDocument();
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Số seed Hybrid ALNS' }));
  fireEvent.click(await screen.findByText('3 seed', { exact: true }));
  expect(screen.queryByLabelText('Giới hạn an toàn tối đa')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Thời gian chuẩn bị trước khi xuất phát'), {
    target: { value: '30' },
  });

  await waitFor(() => expect(screen.getByText('Lưu thay đổi').closest('button')).not.toBeDisabled());
  fireEvent.click(screen.getByText('Lưu thay đổi'));

  await waitFor(() =>
    expect(settingsApi.updateCompany).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedVersion: 1,
        stacking: expect.objectContaining({ enabled: true, maxTopLoadPercent: 45 }),
        optimization: expect.objectContaining({
          stopMode: 'CONVERGENCE',
          earlyStopPatience: 3,
          defaultSearchBudgetSeconds: 0,
          hybridSeedCount: 3,
          maxTimeSeconds: 3600,
          dispatchPreparationMinutes: 30,
        }),
      }),
    ),
  );
  await waitFor(() => expect(screen.getByText('company:v2')).toBeInTheDocument());
}, 15_000);

it('lưu số ngày ân hạn và mức phạt cố định bằng đồng mỗi ngày trễ', async () => {
  const costPenalty = {
    ...makeCompanyResponse().company.costPenalty,
    deliveryGraceDays: 14,
    lateDeliveryPenaltyValue: 50_000,
  };
  vi.mocked(settingsApi.updateCompany).mockResolvedValue({
    ...axiosMeta,
    data: makeCompanyResponse({ version: 2, costPenalty }),
  });

  render(<App><SettingsPage /></App>);
  const deadline = await screen.findByLabelText('Số ngày ân hạn giao hàng');
  fireEvent.change(deadline, { target: { value: '14' } });
  fireEvent.change(screen.getByLabelText('Mức phạt mỗi ngày trễ'), {
    target: { value: '50,000' },
  });
  fireEvent.click(screen.getByText('Lưu thay đổi'));

  await waitFor(() => expect(settingsApi.updateCompany).toHaveBeenCalledWith(
    expect.objectContaining({ expectedVersion: 1, costPenalty }),
  ));
  expect(await screen.findByText('company:v2')).toBeInTheDocument();
}, 15_000);

it('hiển thị cảnh báo xung đột phiên bản 409 Conflict khi có người cập nhật trước', async () => {
  vi.mocked(settingsApi.updateCompany).mockRejectedValue({ response: { status: 409 } });

  render(<App><SettingsPage /></App>);
  await waitFor(() => expect(screen.getByLabelText('Bật xếp chồng hàng hóa')).toBeInTheDocument());

  fireEvent.click(screen.getByLabelText('Bật xếp chồng hàng hóa'));
  fireEvent.click(screen.getByText('Lưu thay đổi'));

  await waitFor(() =>
    expect(screen.getByText(/Xung đột phiên bản cập nhật \(409 Conflict\)/)).toBeInTheDocument(),
  );
  expect(screen.getByText('Tải lại bản mới')).toBeInTheDocument();
}, 15_000);

it('chặn lưu khi giờ bắt đầu ca >= giờ kết thúc ca', async () => {
  render(<App><SettingsPage /></App>);
  await waitFor(() => expect(screen.getByLabelText('Giờ bắt đầu ca')).toBeInTheDocument());

  const startInput = screen.getByLabelText('Giờ bắt đầu ca');
  fireEvent.change(startInput, { target: { value: '18:00' } });
  fireEvent.click(screen.getByText('Lưu thay đổi'));

  await waitFor(() => expect(screen.getByText('Dữ liệu chưa hợp lệ')).toBeInTheDocument());
  expect(settingsApi.updateCompany).not.toHaveBeenCalled();
}, 15_000);

it('hiển thị chế độ chỉ xem cho Điều phối viên và không hiện nút Lưu', async () => {
  mockPermissions = new Set(['settings.read']);
  mockUser = {
    id: 'u-disp',
    username: 'disp1',
    fullName: 'Điều phối viên 1',
    role: 'DISPATCHER',
    companyScope: false,
    branches: [{ id: 'branch-hcm', code: 'HCM', name: 'Chi nhánh TP.HCM' }],
    grants: [{ role: 'TRANSPORT_DISPATCHER', scopeType: 'BRANCH', branchId: 'branch-hcm', permissions: ['settings.read'] }],
    permissions: ['settings.read'],
  };
  const response = makeCompanyResponse();
  vi.mocked(settingsApi.getBranch).mockResolvedValue({
    ...axiosMeta,
    data: {
      ...response,
      branch: {
        branchId: 'branch-hcm', branchCode: 'HCM', branchName: 'Chi nhánh TP.HCM',
        version: 0, updatedAt: null, overrides: response.effective.overrides,
        stacking: {}, optimization: {}, costPenalty: {},
      },
      effective: { ...response.effective, scopeType: 'BRANCH', branchId: 'branch-hcm', branchCode: 'HCM', branchName: 'Chi nhánh TP.HCM' },
    },
  });

  render(<App><SettingsPage /></App>);
  await waitFor(() => expect(screen.getByText('Bạn đang ở chế độ chỉ xem')).toBeInTheDocument());

  expect(settingsApi.getCompany).not.toHaveBeenCalled();
  expect(settingsApi.getBranch).toHaveBeenCalledWith('branch-hcm');
  expect(screen.queryByLabelText('Chọn phạm vi cấu hình')).not.toBeInTheDocument();
  expect(screen.queryByText('Lưu thay đổi')).not.toBeInTheDocument();
  expect(await screen.findByLabelText('Bật xếp chồng hàng hóa')).toBeDisabled();
  expect(screen.getByText('Cập nhật mặc định công ty')).toBeInTheDocument();
  expect(screen.getByText(/Cho phép kiện khác khách hàng/)).toBeInTheDocument();
}, 15_000);

it('chỉ mở trang cấu hình cho Admin có quyền settings.read', () => {
  const canRead = (permission: string) => permission === 'settings.read';
  const admin: User = { ...mockUser, grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['settings.read'] }] };
  expect(canOpenTab(admin, 'settings', canRead)).toBe(true);
  expect(canOpenTab(admin, 'settings', () => false)).toBe(false);
  expect(canOpenTab(mockUser, 'settings', canRead)).toBe(false);
});

it('ẩn ô ngân sách khởi đầu thủ công và tự suy diễn ~63% theo trần thời gian tối đa khi chọn Giới hạn trần cố định', async () => {
  const saved = makeCompanyResponse({
    version: 2,
    optimization: {
      ...makeCompanyResponse().company.optimization,
      stopMode: 'FIXED_CEILING',
      earlyStopPatience: 0,
      defaultSearchBudgetSeconds: 113,
      maxTimeSeconds: 180,
    },
  });
  vi.mocked(settingsApi.updateCompany).mockResolvedValue({ ...axiosMeta, data: saved });

  render(<App><SettingsPage /></App>);
  fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Cơ chế dừng tối ưu' }));
  fireEvent.click(await screen.findByText('Giới hạn trần cố định (Legacy)', { exact: true }));

  await waitFor(() => expect(screen.getByLabelText('Trần thời gian tối ưu tối đa')).toBeInTheDocument());
  expect(screen.queryByLabelText('Ngân sách tìm kiếm mặc định')).not.toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Trần thời gian tối ưu tối đa'), {
    target: { value: '180' },
  });
  expect(screen.getByText(/Tự động phân bổ tối đa 113 giây \(~63%\)/)).toBeInTheDocument();

  await waitFor(() => expect(screen.getByText('Lưu thay đổi').closest('button')).not.toBeDisabled());
  fireEvent.click(screen.getByText('Lưu thay đổi'));

  await waitFor(() =>
    expect(settingsApi.updateCompany).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedVersion: 1,
        optimization: expect.objectContaining({
          stopMode: 'FIXED_CEILING',
          earlyStopPatience: 0,
          defaultSearchBudgetSeconds: 113,
          maxTimeSeconds: 180,
        }),
      }),
    ),
  );
}, 15_000);

it('cho phép Admin lưu trần thời gian tối đa lên tới 3600 giây ở chế độ Giới hạn trần cố định với ngân sách suy diễn 2268 giây', async () => {
  const saved = makeCompanyResponse({
    version: 2,
    optimization: {
      ...makeCompanyResponse().company.optimization,
      stopMode: 'FIXED_CEILING',
      earlyStopPatience: 0,
      defaultSearchBudgetSeconds: 2268,
      maxTimeSeconds: 3600,
    },
  });
  vi.mocked(settingsApi.updateCompany).mockResolvedValue({ ...axiosMeta, data: saved });

  render(<App><SettingsPage /></App>);
  fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Cơ chế dừng tối ưu' }));
  fireEvent.click(await screen.findByText('Giới hạn trần cố định (Legacy)', { exact: true }));
  await waitFor(() => expect(screen.getByLabelText('Trần thời gian tối ưu tối đa')).toBeInTheDocument());

  fireEvent.change(screen.getByLabelText('Trần thời gian tối ưu tối đa'), {
    target: { value: '3600' },
  });
  await waitFor(() => expect(screen.getByText('Lưu thay đổi').closest('button')).not.toBeDisabled());
  fireEvent.click(screen.getByText('Lưu thay đổi'));

  await waitFor(() =>
    expect(settingsApi.updateCompany).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedVersion: 1,
        optimization: expect.objectContaining({
          stopMode: 'FIXED_CEILING',
          earlyStopPatience: 0,
          defaultSearchBudgetSeconds: 2268,
          maxTimeSeconds: 3600,
        }),
      }),
    ),
  );
}, 15_000);

it('hiển thị dừng sớm ở pha ALNS và ẩn trần cố định trong chế độ hội tụ', async () => {
  render(<App><SettingsPage /></App>);
  expect(await screen.findByText(/Savings dựng phương án ban đầu/)).toHaveTextContent(
    'ALNS dừng sau 80 giây không cải thiện.',
  );
  expect(screen.getByText(/tối đa 30 đơn và 151 kiện/)).toHaveTextContent(
    '40 giây khi ghép được 3 cặp xe–tài xế hoặc 20 giây khi ghép được 4 cặp',
  );
  expect(screen.getByLabelText('Trần dừng sớm ở pha ALNS (giây)')).toBeInTheDocument();
  expect(screen.queryByLabelText('Ngưỡng kiên nhẫn hội tụ')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Giới hạn an toàn tối đa')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Trần thời gian tối ưu tối đa')).not.toBeInTheDocument();
}, 15_000);

it('cho phép Admin chỉnh và xóa trần dừng sớm ALNS trong chế độ hội tụ', async () => {
  const saved40 = makeCompanyResponse({
    version: 2,
    optimization: {
      ...makeCompanyResponse().company.optimization,
      stopMode: 'CONVERGENCE',
      convergencePatienceSeconds: 40,
    },
  });
  vi.mocked(settingsApi.updateCompany).mockResolvedValue({ ...axiosMeta, data: saved40 });

  render(<App><SettingsPage /></App>);
  const alnsInput = await screen.findByLabelText('Trần dừng sớm ở pha ALNS (giây)');
  fireEvent.change(alnsInput, { target: { value: '40' } });

  expect(await screen.findByText(/Savings dựng phương án ban đầu/)).toHaveTextContent(
    'ALNS dừng sau 40 giây không cải thiện.',
  );

  await waitFor(() => expect(screen.getByText('Lưu thay đổi').closest('button')).not.toBeDisabled());
  fireEvent.click(screen.getByText('Lưu thay đổi'));

  await waitFor(() =>
    expect(settingsApi.updateCompany).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedVersion: 1,
        optimization: expect.objectContaining({
          stopMode: 'CONVERGENCE',
          convergencePatienceSeconds: 40,
        }),
      }),
    ),
  );
}, 15_000);
