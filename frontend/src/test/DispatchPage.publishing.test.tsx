import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { App } from 'antd';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import DispatchPage from '../pages/DispatchPage';

const fixture = vi.hoisted(() => ({
  getTrips: vi.fn<() => Promise<{ data: unknown[] }>>(),
  getLoadProfile: vi.fn(),
  getVehicles: vi.fn(),
  getDrivers: vi.fn(),
  getOrders: vi.fn(),
  join: vi.fn<(event: string, branch: string, callback: () => void) => void>(),
  listeners: new Map<string, () => void>(),
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({
  branchId: 'branch-hcm',
  can: (permission: string) => ['trips.read', 'trips.plan', 'trips.publish'].includes(permission),
}) }));
vi.mock('../api/client', () => ({
  apiErrorMessage: (error: unknown) => error instanceof Error ? error.message : 'Request failed',
  branchesApi: { getById: vi.fn().mockResolvedValue({ data: {
    id: 'branch-hcm', name: 'HCM', longitude: 106.7, latitude: 10.9,
  } }) },
  tripsApi: { getAll: fixture.getTrips, getLoadProfile: fixture.getLoadProfile },
  vehiclesApi: { getAvailable: fixture.getVehicles },
  driversApi: { getAvailable: fixture.getDrivers },
  ordersApi: { getAvailableForDispatch: fixture.getOrders },
}));
vi.mock('../api/realtime', () => ({ getRealtimeSocket: () => ({
  on: (event: string, listener: () => void) => fixture.listeners.set(event, listener),
  off: (event: string) => fixture.listeners.delete(event),
  timeout: () => ({ emit: fixture.join }),
}) }));
vi.mock('../components/MapboxMap', () => ({ default: ({ emptyCenter }: { emptyCenter?: number[] }) =>
  <div aria-label="map center">{emptyCenter?.join(',')}</div> }));
vi.mock('../components/FloorPackingVisualizer', () => ({ default: () => null }));
vi.mock('../components/MapLocationPickerModal', () => ({ MapLocationPickerModal: () => null }));
vi.mock('../components/TripCosts', () => ({ default: () => null }));

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn().mockImplementation(() => ({
    matches: false, addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })) });
  fixture.listeners.clear();
  fixture.join.mockReset().mockImplementation((_event, _branch, callback) => callback());
  fixture.getTrips.mockReset().mockResolvedValue({ data: [] });
  fixture.getLoadProfile.mockReset().mockResolvedValue({ data: null });
});
afterEach(cleanup);

it('keeps publishing filters and branch map after realtime updates', async () => {
  render(<App><DispatchPage publishView /></App>);
  const empty = 'Chưa có kế hoạch đã duyệt chờ phát hành.';
  expect(await screen.findByText(empty)).toBeVisible();
  expect(await screen.findByLabelText('map center')).toHaveTextContent('106.7,10.9');

  const ineligible = [
    { id: 'pending', status: 'PLANNED', version: 2, approvedPlanVersion: null },
    { id: 'old-approval', status: 'PLANNED', version: 2, approvedPlanVersion: 1 },
    { id: 'published', status: 'DISPATCHED', version: 1, approvedPlanVersion: 1 },
  ];
  fixture.getTrips.mockResolvedValue({ data: ineligible });
  await act(async () => { fixture.listeners.get('trip:updated')?.(); });
  expect(fixture.getTrips.mock.calls).toEqual([['PLANNED'], ['PLANNED']]);
  expect(screen.getByText(empty)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Tải lại' })).toBeEnabled();
  expect(fixture.getLoadProfile).not.toHaveBeenCalled();
  expect(screen.getByLabelText('map center')).toHaveTextContent('106.7,10.9');

  fixture.getTrips.mockResolvedValue({ data: [...ineligible, {
    id: 'approved', tripNumber: 'CHUYEN-DUOC-DUYET', status: 'PLANNED', version: 2, approvedPlanVersion: 2,
    vehicle: { plateNumber: '51C-012.34', model: 'Xe tải' }, assignments: [], stops: [],
    totalDistanceKm: 12, totalDurationMinutes: 40,
  }] });
  await act(async () => { fixture.listeners.get('connect')?.(); });
  expect(fixture.join).toHaveBeenCalledExactlyOnceWith('join:branch', 'branch-hcm', expect.any(Function));
  expect(fixture.getTrips).toHaveBeenNthCalledWith(3, 'PLANNED');
  expect(fixture.getLoadProfile).toHaveBeenCalledExactlyOnceWith('approved');
  expect(screen.getByRole('button', { name: /Phát Hành Chuyến \(Publish\)/ })).toBeEnabled();
  expect(screen.queryByText(empty)).not.toBeInTheDocument();
  expect(fixture.getVehicles).not.toHaveBeenCalled();
  expect(fixture.getDrivers).not.toHaveBeenCalled();
  expect(fixture.getOrders).not.toHaveBeenCalled();
});

it('does not replace a newer failure with an older empty response', async () => {
  let resolveOlder: (value: { data: unknown[] }) => void = () => { throw new Error('Request not started'); };
  fixture.getTrips.mockImplementationOnce(() => new Promise(resolve => { resolveOlder = resolve; }));
  fixture.getTrips.mockRejectedValueOnce(new Error('Newer request failed'));
  render(<App><DispatchPage publishView /></App>);
  await waitFor(() => expect(fixture.getTrips).toHaveBeenCalledTimes(1));
  await act(async () => { fixture.listeners.get('connect')?.(); });
  await screen.findByText('Không tải được danh sách chuyến');
  await act(async () => { resolveOlder({ data: [] }); });
  expect(screen.getByText('Không tải được danh sách chuyến')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Thử lại' })).toBeEnabled();
  expect(screen.queryByText('Chưa có kế hoạch đã duyệt chờ phát hành.')).not.toBeInTheDocument();
});
