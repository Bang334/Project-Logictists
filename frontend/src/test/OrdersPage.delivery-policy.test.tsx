import { App as AntdApp, ConfigProvider } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import OrdersPage from '../pages/OrdersPage';

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ can: () => true, branchId: 'branch-1' }) }));
vi.mock('../api/client', () => ({
  branchesApi: { getAll: async () => ({ data: [{ id: 'branch-1', name: 'Chi nhánh thử' }] }) },
  customersApi: { lookup: async () => ({ items: [], total: 0, page: 1, pageSize: 25 }) },
  ordersApi: { list: async () => ({ items: [], total: 0 }) },
  apiErrorMessage: () => 'Lỗi thử',
}));
vi.mock('../components/MapLocationPickerModal', () => ({ MapLocationPickerModal: () => null }));
vi.mock('../components/OrderDetailDrawer', () => ({ OrderDetailDrawer: () => null }));

beforeAll(() => {
  const getStyle = window.getComputedStyle.bind(window);
  Object.defineProperty(window, 'getComputedStyle', { configurable: true, value: (element: Element) => getStyle(element) });
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({
    matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
  }) });
});
afterEach(cleanup);

async function openOrderDraft() {
  render(<ConfigProvider theme={{ token: { motion: false } }}><AntdApp><OrdersPage /></AntdApp></ConfigProvider>);
  const createDraft = (await screen.findByText('Tạo đơn nháp')).closest('button');
  if (!createDraft) throw new Error('Thiếu nút tạo đơn nháp');
  expect(createDraft).toHaveAccessibleName('Tạo đơn nháp');
  fireEvent.click(createDraft);
  const modal = await screen.findByRole('dialog', { name: 'Tạo đơn nháp' });
  await waitFor(() => expect(modal).toBeVisible());
  return within(modal);
}

it('form đơn không yêu cầu hạn giao và vẫn có thời lượng lấy/giao', async () => {
  const dialog = await openOrderDraft();
  expect(dialog.getByText(/Không cần chọn hạn giao/)).toBeVisible();
  expect(dialog.queryByLabelText(/hạn giao|khung giờ giao|khung giờ lấy/i)).not.toBeInTheDocument();
  const serviceDurations = dialog.getAllByLabelText('Thời gian phục vụ (phút)', { selector: 'input' });
  expect(serviceDurations).toHaveLength(2);
  for (const duration of serviceDurations) expect(duration).toBeEnabled();
  const saveDraft = dialog.getByText('Lưu nháp').closest('button');
  expect(saveDraft).toHaveAccessibleName('Lưu nháp');
  expect(saveDraft).toBeEnabled();
  const cargoKind = dialog.getByLabelText('Loại hàng');
  expect(dialog.getByLabelText('Được đặt ở tầng trên')).toBeChecked();
  expect(dialog.getByLabelText('Khách yêu cầu không đặt hàng lên trên')).not.toBeChecked();
  fireEvent.mouseDown(cargoKind);
  fireEvent.click(await screen.findByText('Dễ vỡ'));
  expect(dialog.queryByText('Được đặt ở tầng trên')).not.toBeInTheDocument();
  fireEvent.mouseDown(cargoKind);
  fireEvent.click(await screen.findByText('Thông thường'));
  expect(dialog.getByLabelText('Được đặt ở tầng trên')).toBeInTheDocument();
}, 30000);

it('hiển thị checkbox khóa xoay 90° trên sàn cho mọi loại hàng và cho phép bật/tắt', async () => {
  const dialog = await openOrderDraft();

  const lockCheckbox = dialog.getByLabelText('Khóa xoay 90° trên sàn (chỉ đặt đúng chiều dài × rộng)');
  expect(lockCheckbox).not.toBeChecked();
  fireEvent.click(lockCheckbox);
  expect(lockCheckbox).toBeChecked();

  fireEvent.mouseDown(dialog.getByLabelText('Loại hàng'));
  fireEvent.click(await screen.findByText('Dễ vỡ'));
  expect(lockCheckbox).toBeChecked();
  fireEvent.click(lockCheckbox);
  expect(lockCheckbox).not.toBeChecked();
}, 30000);
