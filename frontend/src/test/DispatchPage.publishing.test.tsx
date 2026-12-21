import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from 'antd';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import DispatchPage from '../pages/DispatchPage';

const fixture = vi.hoisted(() => ({
  getTrips: vi.fn<() => Promise<{ data: unknown[] }>>(),
  approve: vi.fn(),
  publish: vi.fn(),
  getLoadProfile: vi.fn(),
  getVehicles: vi.fn(),
  getDrivers: vi.fn(),
  getManualDrivers: vi.fn(),
  getOrders: vi.fn(),
  join: vi.fn<(event: string, branch: string, callback: () => void) => void>(),
  listeners: new Map<string, () => void>(),
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({
  branchId: 'branch-hcm',
  can: (permission: string) => ['trips.read', 'trips.plan', 'trips.approve', 'trips.publish'].includes(permission),
}) }));
vi.mock('../api/client', () => ({
  apiErrorMessage: (error: unknown) => error instanceof Error ? error.message : 'Request failed',
  branchesApi: { getById: vi.fn().mockResolvedValue({ data: {
    id: 'branch-hcm', name: 'HCM', longitude: 106.7, latitude: 10.9,
  } }) },
  tripsApi: { getAll: fixture.getTrips, getLoadProfile: fixture.getLoadProfile, approve: fixture.approve, publish: fixture.publish },
  vehiclesApi: { getAvailable: fixture.getVehicles },
  driversApi: { getAvailable: fixture.getDrivers, manualPlanning: fixture.getManualDrivers,
    manualShiftRequests: vi.fn().mockResolvedValue({ data: [] }) },
  ordersApi: { getAvailableForDispatch: fixture.getOrders },
  mapboxApi: { getDrivingRouteThrough: vi.fn().mockResolvedValue({
    coordinates: [[106.7, 10.9], [107.1, 11]], distanceMeters: 72000, durationSeconds: 6000,
  }) },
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
vi.mock('../components/TripCosts', () => ({ default: ({ approve }: { approve?: (revision?: string) => Promise<void> }) =>
  approve ? <button onClick={() => void approve('cost-2')}>Duyệt kế hoạch</button> : null }));

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn().mockImplementation(() => ({
    matches: false, addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })) });
  fixture.listeners.clear();
  fixture.join.mockReset().mockImplementation((_event, _branch, callback) => callback());
  fixture.getTrips.mockReset().mockResolvedValue({ data: [] });
  fixture.getLoadProfile.mockReset().mockResolvedValue({ data: null });
  fixture.approve.mockReset();
  fixture.publish.mockReset();
});
afterEach(cleanup);

it('finds orders beyond 500 and distinguishes a failed queue from an empty one', async () => {
  fixture.getVehicles.mockResolvedValue({ data: [] });
  fixture.getOrders.mockRejectedValueOnce(new Error('Không đọc được hàng đợi'));
  render(<App><DispatchPage /></App>);
  expect(await screen.findByText('Không tải được dữ liệu lập kế hoạch')).toBeVisible();
  expect(screen.queryByText('Chưa có đơn sẵn sàng lập chuyến.')).toBeNull();
  const rows = Array.from({ length: 501 }, (_, id) => ({ id: String(id), orderNumber: 'DEMO-' + id, stops: [] }));
  for (const offset of [0, 250, 500]) fixture.getOrders.mockResolvedValueOnce({
    data: rows.slice(offset, offset + 250), summary: { totalOrders: rows.length },
  });
  fireEvent.click(screen.getAllByText('Thử lại')[0]);
  const input = await screen.findByLabelText('Tìm theo mã đơn');
  expect(fixture.getOrders).toHaveBeenLastCalledWith('branch-hcm', 'HUB_TO_HUB', 'MANUAL', { limit: 250, offset: 500 });
  fireEvent.change(input, { target: { value: 'demo-500' } });
  expect(screen.getByText('DEMO-500')).toBeVisible();
  expect(screen.getByRole('checkbox', { name: 'DEMO-500' })).toBeEnabled();
  expect(screen.queryByText('DEMO-0')).toBeNull();
  fixture.getOrders.mockReset();
  fixture.getVehicles.mockReset();
});

it('keeps load figures compact and shows failed validation as an error', async () => {
  fixture.getTrips.mockResolvedValueOnce({ data: [{
    id: 'load-check', tripNumber: 'TRIP-LONG-EXAMPLE-1234567890', status: 'PLANNED',
    version: 2, approvedPlanVersion: 2, assignments: [], stops: [],
    vehicle: { plateNumber: '51C-012.34', model: 'Xe tải', payloadCapacityKg: 5000, volumeCapacityM3: 27.6 },
    totalDistanceKm: 12, totalDurationMinutes: 40,
  }] });
  fixture.getLoadProfile.mockResolvedValueOnce({ data: {
    isValid: false, maxWeightKg: 257.5, maxVolumeM3: 0.101394, errors: ['Vượt giới hạn tải'],
    loadProfile: [{ stopIndex: 1, stopAddress: 'Kho Sóng Thần', stopType: 'PICKUP', action: 'LOAD',
      currentWeightKg: 257.5, currentVolumeM3: 0.101394,
      weightUtilizationPercent: 5.1499999999999995, volumeUtilizationPercent: 0.3673695652173913 }],
  } });
  render(<App><DispatchPage publishView /></App>);
  expect(await screen.findByText('Kế hoạch chưa đạt kiểm tra tải trọng')).toBeVisible();
  expect(screen.getByText('Vượt giới hạn tải')).toBeVisible();
  expect(screen.getByText('5,15%')).toBeVisible();
  expect(screen.getByText('0,37%')).toBeVisible();
  expect(screen.queryByText(/0\.367369565/)).not.toBeInTheDocument();
});

it('builds a pickup-first draft and loads resources for the suggested warehouse and time window', async () => {
  const pickup = { id: 'pickup', type: 'PICKUP', sequence: 1, locationId: 'source', latitude: 10.9, longitude: 106.7,
    warehouseCode: 'SGN', warehouseName: 'Kho nguồn', address: 'Địa chỉ nguồn' };
  const delivery = { ...pickup, id: 'delivery', type: 'DELIVERY', sequence: 2, locationId: 'destination',
    warehouseCode: 'DAD', warehouseName: 'Kho đích', address: 'Địa chỉ đích', latitude: 11, longitude: 107.1 };
  fixture.getOrders.mockResolvedValueOnce({ data: [{
    id: 'order', orderNumber: 'DEMO-400-065', totalPackages: 2, totalWeightKg: 20, totalVolumeM3: 1,
    stops: [pickup, delivery],
  }] });
  fixture.getVehicles.mockResolvedValue({ data: [] });
  fixture.getManualDrivers.mockResolvedValueOnce({ data: [] });
  render(<App><DispatchPage /></App>);
  const order = await screen.findByRole('checkbox', { name: /DEMO-400-065/ });
  expect(fixture.getManualDrivers).not.toHaveBeenCalled();
  fireEvent.click(order);
  await waitFor(() => expect(fixture.getManualDrivers).toHaveBeenCalledWith(
    'branch-hcm', 'source', expect.any(String), expect.any(String),
  ));
  expect(screen.getByText('1. NHẬN')).toBeVisible();
  expect(screen.getByText('2. GIAO')).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Kho xuất phát' })).toBeEnabled();
  expect(screen.getByRole('combobox', { name: 'Kho kết thúc' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Đưa điểm 1 xuống sau' }));
  expect(screen.getByText('1. NHẬN')).toBeVisible();
  expect(screen.getByRole('button', { name: /Tạo chuyến/ })).toBeDisabled();
  fixture.getVehicles.mockReset();
  fixture.getManualDrivers.mockReset();
});

it('keeps publishing filters and branch map after realtime updates', async () => {
  render(<App><DispatchPage publishView /></App>);
  const empty = 'Chưa có chuyến chờ duyệt hoặc phát hành lại.';
  expect(await screen.findByText(empty)).toBeVisible();
  expect(await screen.findByLabelText('map center')).toHaveTextContent('106.7,10.9');

  const ineligible = [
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
  expect(screen.getByRole('button', { name: 'Phát hành lại chuyến' })).toBeEnabled();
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
  expect(screen.queryByText('Chưa có chuyến chờ duyệt hoặc phát hành lại.')).not.toBeInTheDocument();
});

it('lets Admin approve the new trip version before publishing again', async () => {
  const trip = { id: 'trip-replacement', tripNumber: 'TRIP-REPLACEMENT', status: 'PLANNED', version: 2,
    approvedPlanVersion: 1, assignments: [], stops: [], totalDistanceKm: 12, totalDurationMinutes: 40,
    vehicle: { plateNumber: '51C-012.34', model: 'Xe tải' } };
  fixture.getTrips.mockResolvedValue({ data: [trip] });
  fixture.approve.mockImplementation(async () => { fixture.getTrips.mockResolvedValue({ data: [{ ...trip, approvedPlanVersion: 2 }] }); });
  fixture.publish.mockImplementation(async () => {
    fixture.getTrips.mockResolvedValue({ data: [] });
    return { data: { ...trip, status: 'DISPATCHED' } };
  });
  render(<App><DispatchPage publishView /></App>);
  const publish = await screen.findByRole('button', { name: 'Phát hành lại chuyến' });
  expect(publish).toBeDisabled();
  expect(screen.queryByRole('button', { name: /Tạo chuyến/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Duyệt kế hoạch' }));
  expect(fixture.approve).toHaveBeenCalledWith(trip.id, 2, 'cost-2');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Phát hành lại chuyến' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Phát hành lại chuyến' }));
  await waitFor(() => expect(fixture.publish).toHaveBeenCalledWith(trip.id, 2, expect.any(String)));
  expect(await screen.findByText('Chưa có chuyến chờ duyệt hoặc phát hành lại.')).toBeVisible();
});
