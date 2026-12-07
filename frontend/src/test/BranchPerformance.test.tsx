import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import BranchPerformance from '../components/BranchPerformance';
import type { BranchPerformance as PerformanceReport } from '../api/dashboard';

afterEach(cleanup);

const report: PerformanceReport = {
  branchId: null,
  fetchedAt: '2026-12-07T01:00:00Z',
  branches: [],
  totals: {
    orders: { total: 4, byStatus: [{ status: 'COMPLETED', count: 1 }, { status: 'IN_TRANSIT', count: 3 }] },
    finance: {
      budget: [{ currency: 'VND', amount: '1200.0000', records: 1 }],
      expenses: [],
      receipts: [{ currency: 'USD', amount: '20.5000', records: 1 }],
      variance: [],
    },
  },
};

it('shows order shares and compares only amounts in the selected currency', () => {
  render(<BranchPerformance report={report} />);
  const status = within(screen.getByRole('figure', { name: 'Đơn theo trạng thái' }));
  expect(status.getByText(/75%/)).toBeVisible();
  expect(status.getByText(/25%/)).toBeVisible();
  const finance = within(screen.getByRole('figure', { name: 'Dự toán và thu chi' }));
  expect(finance.getByRole('combobox', { name: 'Loại tiền biểu đồ' })).toBeInTheDocument();
  expect(finance.getByText('VND', { exact: true })).toBeVisible();
  expect(finance.getByText('1.200 đ')).toBeVisible();
  expect(finance.queryByText('20,5 USD')).toBeNull();
  expect(finance.getAllByText('Chưa có dữ liệu')).toHaveLength(3);
});

it('shows an honest empty state and keeps branch drilldown available', () => {
  const totals = { orders: { total: 0, byStatus: [] }, finance: { budget: [], expenses: [], receipts: [], variance: [] } };
  const onOpenBranch = vi.fn();
  render(<BranchPerformance report={{
    ...report, totals, branches: [{ id: 'hcm', code: 'HCM', name: 'Chi nhánh HCM', ...totals }],
  }} onOpenBranch={onOpenBranch} />);
  expect(screen.getByText('Chưa có đơn vận tải trong kỳ này.')).toBeVisible();
  expect(screen.getByText('Chưa có dự toán hoặc khoản thu chi phù hợp trong kỳ.')).toBeVisible();
  expect(screen.queryByRole('combobox', { name: 'Loại tiền biểu đồ' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Xem chi tiết Chi nhánh HCM' }));
  expect(onOpenBranch).toHaveBeenCalledWith('hcm');
});
