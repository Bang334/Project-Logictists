import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { monitoringApi } from '../api/monitoring';
import { TripPosition, TripWarnings } from '../pages/TripMonitoringPage';

const listeners = vi.hoisted(() => new Map<string, (data?: unknown) => void>());
vi.mock('../api/realtime', () => ({ getRealtimeSocket: () => ({
  on: (key: string, fn: (data?: unknown) => void) => listeners.set(key, fn),
  off: (key: string) => listeners.delete(key),
}) }));
vi.mock('../components/MapboxMap', () => ({
  default: ({ markers }: { markers: { latitude: number }[] }) => <span>{markers[0]?.latitude}</span>,
}));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

it('shows unresolved reports and missing fixes, clearing the dot when recovered', () => {
  const row = { gpsStatus: 'MISSING' as const, activeReportCount: 1, pendingDriverIncidentCount: 2, urgentReportCount: 0 };
  const { container, rerender } = render(<TripWarnings row={row}/>);
  expect(screen.getByText(/Chưa nhận GPS.*1 sự cố chuyến.*2 sự cố kiện/)).toBeTruthy();
  expect(container.querySelector('.ant-badge-status-error')).toBeTruthy();
  rerender(<TripWarnings row={{...row, gpsStatus: 'STALE', activeReportCount: 0, pendingDriverIncidentCount: 0}}/>);
  expect(screen.getByText('Mất tín hiệu GPS')).toBeTruthy();
  for (const gpsStatus of ['WAITING', 'FRESH', null] as const) {
    rerender(<TripWarnings row={{ ...row, gpsStatus, activeReportCount: 0, pendingDriverIncidentCount: 0 }}/>);
    expect(container.textContent).toBe('');
  }
});

it('reloads only the selected trip on a GPS event, polls and stops after unmount', async () => {
  vi.useFakeTimers();
  const trip = {id:'A', status:'IN_PROGRESS', vehicle:{id:'v', plateNumber:'Test'}, stops:[], routeGeometry:null};
  const stamp = new Date().toISOString();
  const gps = vi.spyOn(monitoringApi, 'gps').mockResolvedValueOnce({trail:undefined,gpsHealth:undefined,position:null,gpsStatus:'MISSING'})
    .mockResolvedValue({trail:undefined,gpsHealth:undefined,gpsStatus:'FRESH',position:{accuracyM:null,latitude:10.25,longitude:106,measuredAt:stamp,receivedAt:stamp,freshness:'FRESH'}});
  const view = render(<TripPosition trip={trip}/>);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getByText('Chưa nhận GPS')).toBeTruthy();
  listeners.get('trip:gps')?.({id:'B'});
  expect(gps).toHaveBeenCalledTimes(1);
  await act(async () => { listeners.get('trip:gps')?.({id:'A'}); });
  expect(screen.getByText('10.25')).toBeTruthy();
  expect(screen.queryByText('Chưa nhận GPS')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(gps).toHaveBeenCalledTimes(3);
  view.unmount();
  expect(listeners.size).toBe(0);
  await vi.advanceTimersByTimeAsync(6000);
  expect(gps).toHaveBeenCalledTimes(3);
});

it('prioritizes leg health over legacy stale GPS without hiding incidents', () => {
  const row = { gpsStatus:'STALE' as const, activeReportCount:0, pendingDriverIncidentCount:0, urgentReportCount:0 };
  const asOf = new Date().toISOString();
  const reading = {alertId:null,version:null,driverSeenAt:null,dispatcherAckAt:null,lastReminderAt:null,asOf,legStartedAt:asOf,sessionState:'ACTIVE',lastMeasuredAt:null,lastReceivedAt:null,reason:'NO_SAMPLE'};
  const view = render(<TripWarnings row={{...row,gpsHealth:{...reading,level:'WARNING',ageSec:300}}}/>);
  expect(view.container.querySelector('.ant-badge-status-warning')).toBeTruthy();
  expect(screen.getByText(/5 phút chưa cập nhật/)).toBeTruthy();
  view.rerender(<TripWarnings row={{...row,gpsHealth:{...reading,level:'HIGH',ageSec:600}}}/>);
  expect(view.container.querySelector('.ant-badge-status-error')).toBeTruthy();
  expect(screen.getByText('Ưu tiên liên hệ tài xế')).toBeTruthy();
  view.rerender(<TripWarnings row={{...row,gpsHealth:{level:'INACTIVE',asOf}}}/>);
  expect(view.container.textContent).toBe('');
  view.rerender(<TripWarnings row={{...row,activeReportCount:1,gpsHealth:{level:'INACTIVE',asOf}}}/>);
  expect(screen.getByText(/1 sự cố chuyến/)).toBeTruthy();
});
