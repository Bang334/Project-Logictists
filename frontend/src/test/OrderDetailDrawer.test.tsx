import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OrderDetailDrawer } from '../components/OrderDetailDrawer';
import type { MapMarker } from '../components/MapboxMap';
import type { Order } from '../types';
import { formatCurrency } from '../utils/format';

const { getDrivingRouteThrough } = vi.hoisted(() => ({ getDrivingRouteThrough: vi.fn() }));
vi.mock('../api/client', () => ({ mapboxApi: { getDrivingRouteThrough } }));
vi.mock('../components/MapboxMap', () => ({ default: ({ markers, routeGeometry }: {
  markers: MapMarker[]; routeGeometry?: { coordinates: [number, number][] };
}) => <div aria-label="Bản đồ đơn hàng">{markers.map(marker => marker.type).join(' / ')}
  {routeGeometry && <span>{JSON.stringify(routeGeometry.coordinates)}</span>}</div> }));

const savedAt = '2026-12-08T01:00:00.000Z';
const coordinates: [number, number][] = [[106.7, 10.8], [106.8, 10.9]];
const order: Order = {
  id: 'order-1', orderNumber: 'QA-ORDER', customerId: 'customer-1', branchId: 'branch-1',
  customer: { id: 'customer-1', name: 'Khách thử', code: 'QA-CUSTOMER' }, status: 'CONFIRMED',
  totalWeightKg: 0, totalVolumeM3: 0, totalPackages: 0, version: 1, packageDataStatus: 'COMPLETE',
  totalWeightG: null, totalVolumeMm3: null, operationalTimezone: 'Asia/Ho_Chi_Minh',
  orderedAt: savedAt, totalAmount: '0', createdAt: savedAt, items: [],
  stops: coordinates.map(([longitude, latitude], index) => ({
    id: `stop-${index}`, orderId: 'order-1', type: index === 0 ? 'PICKUP' : 'DELIVERY', sequence: index + 1,
    address: 'Địa chỉ QA', longitude, latitude, contactName: 'Liên hệ QA', contactPhone: '', serviceDurationMinutes: 0,
  })),
};

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('renders the saved stops and the road geometry returned by the configured provider', async () => {
  const route = [coordinates[0], [106.72, 10.86], coordinates[1]];
  getDrivingRouteThrough.mockResolvedValueOnce({ coordinates: route, distanceMeters: 3200, durationSeconds: 420 });
  render(<OrderDetailDrawer order={order} open onClose={() => undefined} />);
  await waitFor(() => expect(screen.getByText('Khoảng cách đường bộ 3.2 km, dự kiến 7 phút')).toBeVisible(), { timeout: 4000 });
  expect(screen.getByLabelText('Bản đồ đơn hàng')).toHaveTextContent('PICKUP / DELIVERY');
  expect(screen.getByText(JSON.stringify(route))).toBeVisible();
  expect(getDrivingRouteThrough).toHaveBeenCalledWith(coordinates, expect.any(AbortSignal));
});

it('keeps the saved stops visible without inventing a road when the provider fails', async () => {
  getDrivingRouteThrough.mockResolvedValueOnce(null);
  render(<OrderDetailDrawer order={order} open onClose={() => undefined} />);
  await waitFor(() => expect(screen.getByText('Chưa tải được tuyến đường bộ. Bản đồ hiển thị các điểm đã lưu.')).toBeVisible(), { timeout: 4000 });
  expect(screen.getByLabelText('Bản đồ đơn hàng')).toHaveTextContent('PICKUP / DELIVERY');
  expect(screen.queryByText(/Khoảng cách đường bộ/)).not.toBeInTheDocument();
});

it('shows missing Hub freight separately from a quoted zero and a measured amount', async () => {
  getDrivingRouteThrough.mockResolvedValueOnce(null);
  const close = () => undefined;
  const { rerender } = render(<OrderDetailDrawer order={order} freight={{ hubEstimatedAmountVnd: null, hubFinalAmountVnd: null }} open onClose={close} />);
  const estimate = await screen.findByText('Cước dự kiến:', { exact: false }, { timeout: 4_000 });
  const measured = screen.getByText('Cước chính thức:', { exact: false });
  expect(estimate).toHaveTextContent('Chưa báo cước');
  expect(measured).toHaveTextContent('Chờ kho cập nhật');

  rerender(<OrderDetailDrawer order={order} freight={{ hubEstimatedAmountVnd: 0, hubFinalAmountVnd: 125_000 }} open onClose={close} />);
  expect(estimate).toHaveTextContent(formatCurrency(0).replace(/\s/g, ' '));
  expect(measured).toHaveTextContent(formatCurrency(125_000).replace(/\s/g, ' '));
});
