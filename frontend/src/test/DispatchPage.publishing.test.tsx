import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { App } from 'antd';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import DispatchPage from '../pages/DispatchPage';

const fixture = vi.hoisted(() => ({
  getTrips: vi.fn<() => Promise<{ data: unknown[] }>>(),
  getLoadProfile: vi.fn(),
  listeners: new Map<string, () => void>(),
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({
  branchId: 'branch-hcm',
  can: (permission: string) => ['trips.read', 'trips.publish'].includes(permission),
}) }));
vi.mock('../api/client', () => ({
  apiErrorMessage: (error: unknown) => error instanceof Error ? error.message : 'Request failed',
  branchesApi: { getById: vi.fn().mockResolvedValue({ data: {
    id: 'branch-hcm', name: 'HCM', longitude: 106.7, latitude: 10.9,
  } }) },
  tripsApi: { getAll: fixture.getTrips, getLoadProfile: fixture.getLoadProfile },
  vehiclesApi: {}, driversApi: {}, ordersApi: {},
}));
vi.mock('../api/realtime', () => ({ getRealtimeSocket: () => ({
  on: (event: string, listener: () => void) => fixture.listeners.set(event, listener),
  off: (event: string) => fixture.listeners.delete(event),
}) }));
vi.mock('../components/MapboxMap', () => ({ default: ({ emptyCenter }: { emptyCenter?: number[] }) =>
  <div aria-label="map center">{emptyCenter?.join(',')}</div> }));
vi.mock('../components/FloorPackingVisualizer', () => ({ default: () => null }));
vi.mock('../components/MapLocationPickerModal', () => ({ MapLocationPickerModal: () => null }));

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn().mockImplementation(() => ({
    matches: false, addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })) });
  fixture.listeners.clear();
  fixture.getTrips.mockReset().mockResolvedValue({ data: [] });
  fixture.getLoadProfile.mockReset();
});
afterEach(cleanup);

it('keeps publishing filters and branch map after realtime updates', async () => {
  render(<App><DispatchPage /></App>);
  await screen.findByRole('button', { name: 'Tải lại danh sách' });
  expect(screen.getByLabelText('map center')).toHaveTextContent('106.7,10.9');
  fixture.getTrips.mockResolvedValue({ data: [
    { id: 'pending', status: 'PLANNED', version: 2, approvedPlanVersion: null },
    { id: 'old-approval', status: 'PLANNED', version: 2, approvedPlanVersion: 1 },
    { id: 'published', status: 'DISPATCHED', version: 1, approvedPlanVersion: 1 },
  ] });
  await act(async () => { fixture.listeners.get('trip:updated')?.(); });
  await waitFor(() => expect(fixture.getTrips).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole('button', { name: 'Tải lại danh sách' })).toBeVisible();
  expect(fixture.getLoadProfile).not.toHaveBeenCalled();
  expect(screen.queryByText('1. Thiết Lập Chuyến Đi Mới')).not.toBeInTheDocument();
  expect(screen.getByLabelText('map center')).toHaveTextContent('106.7,10.9');
});

it('does not replace a newer failure with an older empty response', async () => {
  let resolveOlder: (value: { data: unknown[] }) => void = () => { throw new Error('Request not started'); };
  fixture.getTrips.mockImplementationOnce(() => new Promise(resolve => { resolveOlder = resolve; }));
  fixture.getTrips.mockRejectedValueOnce(new Error('Newer request failed'));
  render(<App><DispatchPage /></App>);
  await waitFor(() => expect(fixture.getTrips).toHaveBeenCalledTimes(1));
  await act(async () => { fixture.listeners.get('connect')?.(); });
  await screen.findByText('Không tải được danh sách chuyến');
  await act(async () => { resolveOlder({ data: [] }); });
  expect(screen.getByText('Không tải được danh sách chuyến')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Tải lại danh sách' })).not.toBeInTheDocument();
});
