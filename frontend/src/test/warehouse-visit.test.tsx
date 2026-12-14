import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from 'antd';
import { afterEach, expect, it, vi } from 'vitest';
import { hubApi } from '../api/hub';
import { WarehouseStops } from '../pages/WarehousesPage';
import type { Warehouse, WarehouseStop } from '../types/hub';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('continues the first visit once, with its anchor, and locks the return', async () => {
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
    tasks: sequence === 2 ? [{id: 'load', action: 'LOAD', actualQuantity: null, package: null}] : [],
  }));
  vi.spyOn(hubApi, 'stops').mockResolvedValue({items, total: 1, page: 1, pageSize: 25});
  const send = vi.spyOn(hubApi, 'milestone').mockResolvedValue(undefined);
  render(<App><WarehouseStops warehouse={{id:'A'} as Warehouse} revision={0} canReceive canRelease canConfirmMilestones onReceipt={vi.fn()} /></App>);
  fireEvent.click(await screen.findByLabelText('Điểm dừng chuyến T1'));
  expect(screen.queryByText('Xác nhận xe đến')).toBeNull();
  expect(screen.getByText(/Chờ hoàn tất và rời lượt/)).toBeTruthy();
  expect(screen.getByText('Xác nhận xuất kiện').closest('button')?.disabled).toBe(true);
  fireEvent.click(screen.getByText('Tiếp tục lượt ghé'));
  fireEvent.click(await screen.findByText('Xác nhận'));
  await waitFor(() => expect(send).toHaveBeenCalledWith('A','t','s1','arrive',3,expect.any(String),true));
  expect(send).toHaveBeenCalledTimes(1);
}, 15000);
