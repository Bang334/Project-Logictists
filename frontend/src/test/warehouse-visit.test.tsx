import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App } from 'antd';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hubApi } from '../api/hub';
import { WarehouseDestinationLookup, WarehouseStops } from '../pages/WarehousesPage';
import { parseWarehouseDestinationOrder } from '../types/hub';
import type { Warehouse, WarehouseStop } from '../types/hub';

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'warehouse-user' } }) }));
vi.mock('../api/hub', async importOriginal => ({
  ...await importOriginal<typeof import('../api/hub')>(),
  hubApi: { stops: vi.fn(), load: vi.fn(), destinationOrders: vi.fn(), destinationOrder: vi.fn(), confirmDestinationCollection: vi.fn() },
}));

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn() }));
  const style = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => style(element));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([undefined, 'temporary'] as const)('lists warehouse orders in view %s and expands their packages', async view => {
  const number = 'HUB-DESTINATION-TEST';
  const list = vi.mocked(hubApi.destinationOrders).mockResolvedValue({ page: 1, pageSize: 25, total: 1,
    items: [{ orderNumber: number, expectedCount: 2, custodyCount: 1, collection: undefined }] });
  const detail = vi.mocked(hubApi.destinationOrder).mockClear().mockResolvedValue(parseWarehouseDestinationOrder({
    role: view ? 'TEMPORARY' : 'DESTINATION', state: 'INCOMPLETE', orderNumber: number, expectedCount: 2, receivedCount: 1, custodyCount: 1,
    packages: [
      { packageCode: 'PKG-HERE', result: 'RECEIVED', atWarehouse: true, damaged: false, pendingReceipt: false, receiptNumber: 'R-1' },
      { packageCode: 'PKG-MISSING', result: 'MISSING', atWarehouse: false, damaged: false, pendingReceipt: false, receiptNumber: 'R-1' },
    ],
  }));
  const onFindTrip = vi.fn();
  render(<App><WarehouseDestinationLookup warehouse={{ id: 'A' } as Warehouse} revision={0} view={view} onFindTrip={onFindTrip} /></App>);
  const expand = await screen.findByRole('button', { name: `Kiện của đơn ${number}` });
  expect(detail).not.toHaveBeenCalled();
  fireEvent.click(expand);
  expect((await screen.findByText('PKG-HERE')).closest('tr')).toHaveClass('destination-package-present');
  expect(screen.getByText('PKG-MISSING').closest('tr')).toHaveClass('destination-package-absent');
  expect(list).toHaveBeenLastCalledWith('A', 1, undefined, view);
  expect(detail).toHaveBeenCalledWith('A', number, view);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Tìm chuyến' }));
  expect(onFindTrip).toHaveBeenCalledWith('PKG-MISSING');
  fireEvent.click(expand);
  expect(screen.queryByText('PKG-HERE')).not.toBeInTheDocument();
}, 45000);

it('confirms collection only for the eligible destination order and reloads the list', async () => {
  const waiting = { orderNumber: 'HUB-WAITING', expectedCount: 2, custodyCount: 1, collection: undefined };
  const eligible = { orderNumber: 'HUB-COLLECTION', expectedCount: 2, custodyCount: 2, collection: { orderId: 'order', version: 4 } };
  vi.mocked(hubApi.destinationOrders)
    .mockResolvedValueOnce({ page: 1, pageSize: 25, total: 2, items: [waiting, eligible] })
    .mockResolvedValue({ page: 1, pageSize: 25, total: 1, items: [waiting] });
  const onCollected = vi.fn();
  vi.mocked(hubApi.confirmDestinationCollection).mockResolvedValue({} as Awaited<ReturnType<typeof hubApi.confirmDestinationCollection>>);
  render(<App><WarehouseDestinationLookup warehouse={{ id: 'A' } as Warehouse} revision={0} onFindTrip={vi.fn()} onCollected={onCollected} /></App>);
  fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận khách đã lấy hàng' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Xác nhận$/ }));
  expect(await screen.findByText('Đã xác nhận khách lấy hàng')).toBeInTheDocument();
  expect(screen.queryByText('HUB-COLLECTION')).not.toBeInTheDocument();
  expect(screen.getByText('HUB-WAITING')).toBeInTheDocument();
  expect(hubApi.confirmDestinationCollection).toHaveBeenCalledWith('A', 'order', 4, expect.any(String));
  expect(onCollected).toHaveBeenCalledOnce();
}, 45000);

it('uses the prefilled package code and sends a cleared search to the warehouse API', async () => {
  const read = vi.mocked(hubApi.stops).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 });
  render(<App><WarehouseStops warehouse={{ id: 'A' } as Warehouse} revision={0} initialPackageCode="PKG-123"
    canReceive={false} canRelease={false} canReceiveCancellation={false} onReceipt={vi.fn()} /></App>);
  expect(await screen.findByText('Đơn hàng chưa được lập chuyến giao kiện này về kho')).toBeInTheDocument();
  expect(read).toHaveBeenCalledWith('A', 1, 'PKG-123');
  const search = screen.getByRole('searchbox', { name: 'Tìm chuyến theo mã kiện' });
  expect(search).toHaveValue('PKG-123');
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tìm chuyến' }));
  expect(await screen.findByText('Chưa có chuyến tại kho')).toBeInTheDocument();
  expect(read).toHaveBeenLastCalledWith('A', 1, undefined);
  expect(screen.queryByRole('searchbox', { name: 'Tìm chuyến theo mã kiện' })).not.toBeInTheDocument();
});

it('keeps an unplanned package search settled until explicitly retried', async () => {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const read = vi.mocked(hubApi.stops).mockClear().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 });
  const warehouse = { id: 'A' } as Warehouse;
  const renderView = (revision: number) => <App><WarehouseStops warehouse={warehouse} revision={revision} initialPackageCode="PKG-123"
    canReceive={false} canRelease={false} canReceiveCancellation={false} onReceipt={vi.fn()} /></App>;
  const { rerender } = render(renderView(0));
  await act(async () => {});
  const unplannedMessage = 'Đơn hàng chưa được lập chuyến giao kiện này về kho';
  expect(screen.getByText(unplannedMessage)).toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => { rerender(renderView(1)); });
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.getByText(unplannedMessage)).toBeInTheDocument();
  read.mockRejectedValueOnce(new Error('Lỗi truy vấn'));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Tải lại chuyến tại kho' })); });
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(unplannedMessage)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Thử lại' })).toBeInTheDocument();
});

it('waits for the driver to complete arrival before enabling warehouse handoff', async () => {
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
  expect(screen.getByText('Lấy hàng · Điểm 2').closest('tr')).toHaveClass('warehouse-stop-awaiting-arrival');
  expect(screen.getByText(/Chờ hoàn tất và rời lượt/)).toBeTruthy();
  expect(screen.getByText('Xác nhận xuất kiện').closest('button')?.disabled).toBe(true);
  stops.mockResolvedValue({ total: 1, page: 1, pageSize: 25, items: items.map(stop => stop.sequence === 2
    ? { ...stop, status: 'ARRIVED', actualArrivalTime: items[0].actualArrivalTime, trip: { ...stop.trip, version: 4 } } : stop) });
  await act(async () => rerender(view(1)));
  expect(screen.getByText('Lấy hàng · Điểm 2').closest('tr')).not.toHaveClass('warehouse-stop-awaiting-arrival');
  const checkbox = screen.getByLabelText('Tích kiện PKG');
  expect(checkbox).toBeEnabled();
  fireEvent.click(checkbox);
  fireEvent.click(screen.getByText('Xác nhận xuất kiện'));
  await act(async () => { fireEvent.click(screen.getByText('Xác nhận đã xuất')); });
  expect(load).toHaveBeenCalledWith('A', 's2', 4, expect.any(String), true, ['load']);
  expect(screen.queryByText('Xác nhận xe rời')).toBeNull();
  stops.mockResolvedValue({ total: 1, page: 1, pageSize: 25, items: items.map(stop => stop.visitId === 's1'
    ? { ...stop, status: 'COMPLETED', actualArrivalTime: items[0].actualArrivalTime,
      earliestDepartureAt: '2099-12-01T09:00:00Z',
      tasks: stop.tasks.map(task => ({ ...task, actualQuantity: 1 })),
      trip: { ...stop.trip, version: 5, departureDriverStatus: 'ACCEPTED' } } : stop) });
  await act(async () => rerender(view(2)));
  expect(screen.getAllByText(/Đã bàn giao · Chờ tài xế xác nhận rời kho/).length).toBeGreaterThan(0);
});
