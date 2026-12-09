import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TripCosts from '../components/TripCosts';

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), patch: vi.fn() }));
vi.mock('../api/client', () => ({
  apiClient: api,
  apiErrorMessage: (error: Error) => error.message,
}));

const estimate = {
  planVersion: 2, revision: 'estimate-revision', amountVnd: '125000.5', source: 'MANUAL',
  sourceReference: 'Biểu phí tuyến test', approvedAt: null, breakdown: null,
};
const ledger = {
  planVersion: 2, estimate, selectionReason: null, count: 0, page: 1, entries: [],
  approved: [], differenceVnd: null,
};

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({
    matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
  }) });
  vi.resetAllMocks();
  api.get.mockResolvedValue({ data: ledger });
});
afterEach(cleanup);

it('passes the displayed estimate revision when a branch lead approves the plan', async () => {
  const approve = vi.fn().mockResolvedValue(undefined);
  render(<TripCosts tripId="test-trip" version={2} mode="plan" canEstimate={false} approve={approve} />);
  expect(await screen.findByText('Biểu phí tuyến test')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Cập nhật dự toán' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Duyệt kế hoạch' }));
  await waitFor(() => expect(approve).toHaveBeenCalledWith(estimate.revision));
});

it('displays missing cost as unknown and offers retry after a failed load', async () => {
  api.get.mockRejectedValueOnce(new Error('Mất kết nối'));
  api.get.mockResolvedValueOnce({ data: { ...ledger, estimate: null } });
  render(<TripCosts tripId="test-trip" version={2} mode="plan" canEstimate />);
  expect(await screen.findByText('Mất kết nối')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByText('Chưa đủ dữ liệu tính')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Nhập dự toán' })).toBeEnabled();
});

it('shows the saved route components and separates model figures from the operating total', async () => {
  api.get.mockResolvedValueOnce({ data: { ...ledger, estimate: {
    ...estimate, source: 'OPTIMIZER', sourceReference: 'optimization-id #2', amountVnd: '390000',
    breakdown: { FUEL: 100000, VEHICLE: 50000, DRIVER: 200000, TOLL: 40000, OVERNIGHT: 0 },
    costDetails: {
      components: { FUEL_BASE: 80000, FUEL_LOAD_SURCHARGE: 20000, DRIVER_FIXED_SALARY: 125000, DRIVER_TRIP_PAY: 75000 },
      modelAdjustments: { CARGO_HOLDING: 5000, LATE_DELIVERY: 15000, WEIGHT_BALANCE: null },
    },
  } } });
  render(<TripCosts tripId="test-trip" version={2} mode="plan" canEstimate={false} />);
  expect(await screen.findByText('Kết quả tối ưu · #2')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Chi tiết chi phí tối ưu/ }));
  expect(await screen.findByText('Nhiên liệu nền · 80.000 đ')).toBeVisible();
  expect(screen.getByText('Phụ trội theo tải · 20.000 đ')).toBeVisible();
  expect(screen.getByText('Lương cố định phân bổ · 125.000 đ')).toBeVisible();
  expect(screen.getByText('Thù lao chạy chuyến · 75.000 đ')).toBeVisible();
  expect(within(screen.getByRole('row', { name: /Phụ cấp qua đêm/ })).getByText('0 đ')).toBeVisible();
  expect(within(screen.getByRole('row', { name: /Phí trung chuyển/ })).getByText('Chưa có số liệu')).toBeVisible();
  const total = screen.getByRole('group', { name: 'Tổng dự toán vận hành' });
  expect(within(total).getByText('390.000 đ')).toBeVisible();
  expect(screen.getByText('15.000 đ')).toBeVisible();
  expect(within(total).queryByText('15.000 đ')).toBeNull();
});

it('shows legacy approved estimates using the recorded category totals', async () => {
  api.get.mockResolvedValueOnce({ data: { ...ledger, estimate: {
    ...estimate, source: 'OPTIMIZER', approvedAt: '2026-12-07T02:00:00Z',
    amountVnd: '125000', breakdown: { FUEL: 125000 },
  } } });
  render(<TripCosts tripId="test-trip" version={2} mode="plan" canEstimate={false} />);
  fireEvent.click(await screen.findByRole('button', { name: /Chi tiết chi phí tối ưu/ }));
  expect(await screen.findByRole('row', { name: /Nhiên liệu.*125\.000 đ/ })).toBeVisible();
  expect(screen.queryByText('Nhiên liệu nền')).toBeNull();
  expect(screen.getByText('Bản dự toán này lưu số tiền theo nhóm chi phí.')).toBeVisible();
});

it('updates a pending actual item for the reviewer and reloads the approved totals', async () => {
  const actual = {
    id: 'actual-id', category: 'TOLL', amount: '150000', currency: 'VND',
    occurredAt: '2026-12-07T02:00:00Z', sourceReference: 'TOLL-123', reviewReason: null,
    approvalStatus: 'PENDING',
  };
  api.get.mockResolvedValueOnce({ data: { ...ledger, count: 1, entries: [actual] } });
  api.get.mockResolvedValueOnce({ data: {
    ...ledger, count: 1, entries: [{ ...actual, approvalStatus: 'APPROVED' }],
    approved: [{ currency: 'VND', amount: '150000.0000', count: 1 }],
  } });
  api.patch.mockResolvedValueOnce({});
  render(<TripCosts tripId="test-trip" version={2} mode="monitor" canRecord={false} canReview />);
  expect(await screen.findByText('Chờ xác nhận')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Ghi nhận khoản chi' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
  expect(await screen.findByText('Đã xác nhận')).toBeVisible();
  expect(api.patch).toHaveBeenCalledWith('/trips/test-trip/costs/actual/actual-id', { decision: 'APPROVED', reason: undefined });
  expect(screen.getByText('150.000 đ (1 khoản)')).toBeVisible();
});
