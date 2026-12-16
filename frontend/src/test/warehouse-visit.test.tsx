import { act, fireEvent, render, screen } from '@testing-library/react';
import { App } from 'antd';
import { afterEach, expect, it, vi } from 'vitest';
import { hubApi } from '../api/hub';
import { WarehouseStops } from '../pages/WarehousesPage';
import type { Warehouse, WarehouseStop } from '../types/hub';

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'warehouse-user' } }) }));
vi.mock('../api/hub', async importOriginal => ({
  ...await importOriginal<typeof import('../api/hub')>(),
  hubApi: { stops: vi.fn(), load: vi.fn() },
}));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('waits for the driver to complete arrival before enabling warehouse handoff', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn() }));
  const style = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => style(element));
  const items: WarehouseStop[] = [1,2,24].map(sequence => ({
    id: 's' + sequence, sequence, visitId: sequence === 24 ? 's24' : 's1',
    visitSize: sequence === 24 ? 1 : 2, blockedByPreviousVisit: sequence === 24,
    stopType: sequence === 1 ? 'DEPOT_START' : sequence === 24 ? 'DEPOT_END' : 'PICKUP',
    status: sequence === 1 ? 'COMPLETED' : 'PENDING', plannedArrivalTime: null,
    actualArrivalTime: sequence === 1 ? '2026-12-13T17:43:46Z' : null, actualDepartureTime: null,
    trip: { id: 't', tripNumber: 'T1', version: 3, status: 'DISPATCHED' },
    tasks: sequence === 2 ? [{ id: 'load', action: 'LOAD', actualQuantity: null, package: { id: 'pkg', packageCode: 'PKG' } }] : [],
  }));
  const stops = vi.mocked(hubApi.stops).mockResolvedValue({ items, total: 1, page: 1, pageSize: 25 });
  const load = vi.mocked(hubApi.load).mockResolvedValue(undefined);
  const warehouse = { id: 'A' } as Warehouse;
  const onReceipt = vi.fn();
  const view = (revision: number) => <App><WarehouseStops warehouse={warehouse} revision={revision} canReceive canRelease canReceiveCancellation onReceipt={onReceipt} /></App>;
  const { rerender } = render(view(0));
  fireEvent.click(await screen.findByLabelText('Điểm dừng chuyến T1'));
  expect(screen.queryByText('Xác nhận xe đến')).toBeNull();
  expect(screen.queryByText('Tiếp tục lượt ghé')).toBeNull();
  expect(screen.getByText('Chờ tài xế xác nhận đến kho trên ứng dụng.')).toBeTruthy();
  expect(screen.getByText(/Chờ hoàn tất và rời lượt/)).toBeTruthy();
  expect(screen.getByText('Xác nhận xuất kiện').closest('button')?.disabled).toBe(true);
  stops.mockResolvedValue({ total: 1, page: 1, pageSize: 25, items: items.map(stop => stop.sequence === 2
    ? { ...stop, status: 'ARRIVED', actualArrivalTime: items[0].actualArrivalTime, trip: { ...stop.trip, version: 4 } } : stop) });
  await act(async () => rerender(view(1)));
  const checkbox = screen.getByLabelText('Tích kiện PKG');
  expect(checkbox).toBeEnabled();
  fireEvent.click(checkbox);
  fireEvent.click(screen.getByText('Xác nhận xuất kiện'));
  await act(async () => { fireEvent.click(screen.getByText('Xác nhận đã xuất')); });
  expect(load).toHaveBeenCalledWith('A', 's2', 4, expect.any(String), true, ['load']);
  expect(screen.queryByText('Xác nhận xe rời')).toBeNull();
});
