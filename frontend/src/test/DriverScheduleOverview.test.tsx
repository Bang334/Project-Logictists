import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DriverScheduleOverview } from '../components/DriverScheduleOverview';
import type { MapMarker } from '../components/MapboxMap';
import type { OptimizedRouteUI } from '../types';

afterEach(cleanup);

vi.mock('../components/MapboxMap', () => ({
  default: ({ markers, routeGeometry }: { markers: MapMarker[]; routeGeometry?: { coordinates: number[][] } }) => (
    <output aria-label="Hình tuyến" data-path={JSON.stringify(routeGeometry?.coordinates)}>
      {markers.map(marker => marker.title).join(' | ')}
    </output>
  ),
}));

function route(id: string, driver: string, plate: string, start: number, end: number): OptimizedRouteUI {
  return {
    route_id: id, driver_id: driver, driver_name: 'Nguyễn An',
    vehicle_id: plate, plate_number: plate, service_day_index: Math.floor(start / 86_400),
    start_time_sec: start, end_time_sec: end, return_travel_time_sec: end - start,
    return_waiting_time_sec: 0, vehicle_length_cm: 400, vehicle_width_cm: 200,
    total_distance_km: 10, total_duration_minutes: (end - start) / 60, stops: [],
    spatial_validation: { is_valid: true, max_area_cm2: 0, max_weight_kg: 0, step_states: [] },
  };
}

it('hiện lịch nhiều chuyến cùng trục qua nửa đêm và phân biệt tài xế trùng tên', () => {
  render(<DriverScheduleOverview
    planLabel="Phương án #2"
    planningEpochIso="2026-12-02T17:00:00Z"
    routes={[
      route('night', 'driver-1', '29A-01', 23 * 3600, 25 * 3600),
      route('morning', 'driver-1', '29A-02', 27 * 3600, 28 * 3600),
      route('parallel', 'driver-2', '29A-03', 24 * 3600, 26 * 3600),
    ]}
  />);

  fireEvent.click(screen.getByText('Tổng quan lịch tài xế'));
  const dialog = within(screen.getByRole('dialog', { name: /Phương án #2/ }));
  expect(dialog.getAllByText('Nguyễn An')).toHaveLength(2);
  expect(dialog.getByText('29A-01 · 29A-02')).toBeInTheDocument();
  expect(dialog.getByText('29A-03')).toBeInTheDocument();
  const night = dialog.getByRole('button', { name: /29A-01/ });
  const parallel = dialog.getByRole('button', { name: /29A-03/ });
  expect(parseFloat(night.style.left)).toBeLessThan(parseFloat(parallel.style.left));
  expect((parseFloat(night.style.left) + parseFloat(night.style.width)) - parseFloat(parallel.style.left)).toBeGreaterThan(0);
  fireEvent.click(night);
  expect(night).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText(/23:00 3\/12\/26.*01:00 4\/12\/26/)).toBeInTheDocument();
});

it('hiện giờ và phần đường đúng theo lần ghé khi rê chuột lên đoạn lái xe', async () => {
  const base = route('repeat', 'driver-1', '29A-01', 8 * 3600, 9 * 3600);
  const depot = { id: 'warehouse', name: 'Kho A', longitude: 105.9, latitude: 21 };
  const place = { longitude: 106.1, latitude: 21.1 };
  const makeStop = (sequence: number, name: string, position: typeof place, arrival: number) => ({
    sequence, location_id: name, location_name: name,
    ...position, stop_type: 'DELIVERY' as const, arrival_time_sec: arrival,
    departure_time_sec: arrival + 60, travel_time_sec: sequence === 1 ? 600 : 540,
    waiting_time_sec: 0, service_time_sec: 60, items_loaded: [], items_unloaded: [], current_weight_kg: 0,
  });
  const back = [[106.1, 21.1], [106, 21.2], [105.9, 21]];
  render(<DriverScheduleOverview planLabel="Qua kho hai lần" planningEpochIso="2026-12-02T17:00:00Z"
    routes={[{ ...base, depot,
      stops: [makeStop(1, 'Khách B', place, 29_400), makeStop(2, 'Kho A', depot, 30_000)],
      route_geometry: { type: 'LineString', coordinates: [[105.9, 21], [106, 21], ...back] as [number, number][],
        waypoint_indices: [0, 2, 4] },
    }]}
  />);
  fireEvent.click(screen.getByText('Tổng quan lịch tài xế'));
  const segment = screen.getByRole('button', { name: /Di chuyển đến Điểm #2/ });
  fireEvent.mouseEnter(segment);
  const map = await screen.findByRole('region', { name: 'Bản đồ chặng đường' });
  expect(within(map).getByLabelText('Hình tuyến')).toHaveTextContent('Đi · Khách B | Đến · Kho A');
  expect(within(map).getByLabelText('Hình tuyến')).toHaveAttribute('data-path', JSON.stringify(back));
  expect(screen.getByText(/08:11 3\/12\/26.*08:20 3\/12\/26/)).toBeInTheDocument();
  fireEvent.click(segment);
  fireEvent.mouseLeave(segment);
  fireEvent.click(screen.getByRole('button', { name: 'Đóng chi tiết' }));
  expect(screen.queryByRole('region', { name: 'Bản đồ chặng đường' })).not.toBeInTheDocument();
});

it('giữ trục nhiều ngày đủ rộng để cuộn ngang và tách mốc giờ khỏi ngày', () => {
  const hour = 3600;
  render(<DriverScheduleOverview
    planLabel="Lịch 5 ngày"
    planningEpochIso="2026-12-03T02:30:00Z"
    routes={[route('multi-day', 'driver-1', '29A-01', 0, 100 * hour)]}
  />);

  fireEvent.click(screen.getByText('Tổng quan lịch tài xế'));
  const timeline = screen.getByRole('region', { name: 'Sơ đồ lịch theo tài xế' });
  const grid = timeline.firstElementChild as HTMLElement;
  expect(grid.style.minWidth).toContain('4080px');
  const dates = within(timeline).getByRole('group', { name: 'Ngày' });
  expect(within(dates).getByText(/^03[/-]12$/)).toBeInTheDocument();
  expect(within(dates).getByText(/^07[/-]12$/)).toBeInTheDocument();
  const hours = within(timeline).getByRole('group', { name: 'Giờ' });
  expect(within(hours).getAllByText('06:00')).toHaveLength(4);
  expect(within(hours).getAllByText('00:00')[0]).toHaveClass('is-midnight');
});
