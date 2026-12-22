import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TripDriverReplacement from '../components/TripDriverReplacement';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../api/client', () => ({ apiClient: api, apiErrorMessage: (error: Error) => error.message }));

const props = { tripId: 'trip-one', version: 4, currentDriverId: 'driver-a' };
const response = { version: 4, rejectedDriverId: 'driver-a' };
const getComputedStyle = window.getComputedStyle.bind(window);

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => getComputedStyle(element));
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({
    matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
  }) });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('opens the correct rejected offer from the list and waits for manual selection', async () => {
  api.get.mockResolvedValue({ data: { ...response, candidates: [{
    id: 'driver-b', fullName: 'Tài xế B', licenseClass: 'C', travelSeconds: 90,
  }] } });
  render(<TripDriverReplacement {...props} onChange={vi.fn()} onViewTrip={vi.fn()}
    context={{tripNumber:'TRIP-1',driverName:'An',reason:'Quá 30 phút'}}/>);
  expect(api.get).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Thay tài xế' }));
  const placeholder = await screen.findByText('Chọn tài xế thay thế');
  await waitFor(() => expect(placeholder).toBeVisible(), {timeout: 3000});
  fireEvent.mouseDown(screen.getByRole('combobox', {name:'Tài xế thay thế'}));
  const option = await screen.findByText('Tài xế B · Hạng C · 2 phút đến kho');
  await waitFor(() => expect(option).toBeVisible(), {timeout: 3000});
  expect(screen.getByText(/Quá 30 phút/)).toBeInTheDocument();
  expect(screen.getByRole('button', {name:'Lưu và chờ duyệt'})).toBeDisabled();
  expect(api.post).not.toHaveBeenCalled();
});

it('links expired schedules to review without requesting candidates or cancelling', () => {
  const view = vi.fn();
  render(<TripDriverReplacement {...props} pastStart onChange={vi.fn()} onViewTrip={view}/>);
  expect(screen.getByText('Đã quá giờ khởi hành')).toBeVisible();
  fireEvent.click(screen.getByRole('button', {name:'Xem cách xử lý'}));
  expect(view).toHaveBeenCalledTimes(1);
  expect(api.get).not.toHaveBeenCalled();
  expect(api.post).not.toHaveBeenCalled();
});

it('shows cancellation only as an action for the dispatcher when there is no eligible driver', async () => {
  api.get.mockResolvedValue({ data: { ...response, candidates: [] } });
  const onCancelTrip = vi.fn();
  render(<TripDriverReplacement {...props} onChange={vi.fn()} onCancelTrip={onCancelTrip} />);
  fireEvent.click(screen.getByRole('button', { name: 'Tìm tài xế thay thế' }));
  const warning = await screen.findByText('Chưa có tài xế phù hợp với lịch chuyến');
  await waitFor(() => expect(warning).toBeVisible());
  expect(screen.getByRole('button', { name: 'Lưu và chờ duyệt' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Mở thao tác hủy chuyến' }));
  expect(onCancelTrip).toHaveBeenCalledTimes(1);
  expect(api.post).not.toHaveBeenCalled();
});

it('saves the selected driver with the displayed version and reloads the trip', async () => {
  api.get.mockResolvedValue({ data: { ...response, candidates: [{
    id: 'driver-b', fullName: 'Tài xế B', licenseClass: 'C', travelSeconds: 360,
  }] } });
  api.post.mockResolvedValue({});
  const onChange = vi.fn();
  render(<TripDriverReplacement {...props} onChange={onChange} onCancelTrip={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Tìm tài xế thay thế' }));
  const select = await screen.findByRole('combobox', { name: 'Tài xế thay thế' });
  fireEvent.mouseDown(select);
  fireEvent.click(await screen.findByText('Tài xế B · Hạng C · 6 phút đến kho'));
  expect(screen.getByRole('button', { name: 'Lưu và chờ duyệt' })).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox', { name: 'Lý do đổi tài xế' }), { target: { value: '  Tài xế báo bận  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu và chờ duyệt' }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith('/trips/trip-one/driver-replacement',
    { expectedVersion: 4, driverId: 'driver-b', reason: 'Tài xế báo bận' }, { timeout: 30000 }));
  expect(onChange).toHaveBeenCalledTimes(1);
});
