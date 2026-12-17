import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { monitoringApi } from '../api/monitoring';
import TripDriverIncidents from '../components/TripDriverIncidents';

vi.mock('../api/monitoring', () => ({
  monitoringApi: { incidents: vi.fn(), changeIncident: vi.fn() },
}));

beforeEach(() => {
  const getStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => getStyle(element));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn() }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('acknowledges the driver report on the existing incident and reloads the confirmed status', async () => {
  const incident = {
    id: 'incident', kind: 'DAMAGED', status: 'OPEN', version: 3, dueAt: null,
    proposalTripVersion: null, returnRequested: undefined, returnApprovedPlanVersion: undefined,
    stop: { address: 'Kho A' }, assignee: null,
    package: { packageCode: 'P1', currentLocation: null, currentTrip: null, order: { orderNumber: 'O1' } },
    events: [{ driverProof:null, note: 'Kiện bị móp', occurredAt: '2026-12-14T01:00:00.000Z', receiptItem: null }],
  };
  vi.mocked(monitoringApi.incidents)
    .mockResolvedValueOnce({ items: [incident], page: 1, pageSize: 20, total: 1 })
    .mockResolvedValueOnce({ items: [{ ...incident, status: 'IN_PROGRESS', version: 4 }], page: 1, pageSize: 20, total: 1 });
  vi.mocked(monitoringApi.changeIncident).mockResolvedValue(undefined);
  const onConfirmed = vi.fn();
  render(<TripDriverIncidents tripId="trip" tripNumber="T1" close={vi.fn()} onConfirmed={onConfirmed} />);

  expect(await screen.findByText('Kiện bị móp', { exact: false })).toBeTruthy();
  expect(screen.getByText('Không đính kèm ảnh')).toBeTruthy();
  expect(monitoringApi.incidents).toHaveBeenCalledWith('trip', 1, undefined, 'DRIVER');
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
  expect(await screen.findByText('Đã tiếp nhận')).toBeTruthy();
  expect(monitoringApi.changeIncident).toHaveBeenCalledWith('trip', 'incident',
    expect.objectContaining({ action: 'take', version: 3 }), expect.any(String));
  expect(onConfirmed).toHaveBeenCalledTimes(1);
});
