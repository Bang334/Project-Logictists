import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TripDriverReplacement from '../components/TripDriverReplacement';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../api/client', () => ({ apiClient: api, apiErrorMessage: (error: Error) => error.message }));

const props = { tripId: 'trip-one', version: 4, rejectedDriverId: 'driver-a' };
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
  fireEvent.click(screen.getByRole('button', { name: 'Lưu và chờ duyệt' }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith('/trips/trip-one/driver-replacement',
    { expectedVersion: 4, driverId: 'driver-b' }, { timeout: 30000 }));
  expect(onChange).toHaveBeenCalledTimes(1);
});
