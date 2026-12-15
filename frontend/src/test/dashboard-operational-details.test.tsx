import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { dashboardApi } from '../api/dashboard';
import { monitoringApi } from '../api/monitoring';
import DashboardPage from '../pages/DashboardPage';

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'admin', companyScope: true, grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null }] },
    can: () => true,
    scopeVersion: 0,
  }),
}));

vi.mock('../api/realtime', () => ({ getRealtimeSocket: () => undefined }));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('loads the open operational panel only and cancels its pending request when closed', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn() }));
  const report = vi.spyOn(dashboardApi, 'branchPerformance').mockRejectedValue(new Error('fixture'));
  const operations = vi.spyOn(dashboardApi, 'operations').mockImplementation(() => new Promise(() => {}));
  const summary = vi.spyOn(dashboardApi, 'summary');
  const items = vi.spyOn(dashboardApi, 'items');
  const trips = vi.spyOn(monitoringApi, 'list');

  render(<DashboardPage onNavigate={vi.fn()} />);
  await waitFor(() => expect(report).toHaveBeenCalledTimes(1));
  expect(operations).not.toHaveBeenCalled();
  const incidents = screen.getByText('Sự cố liên kho', { exact: true });
  fireEvent.click(incidents);
  await waitFor(() => expect(operations).toHaveBeenCalledTimes(1));
  const signal = operations.mock.calls[0][1];
  expect(signal?.aborted).toBe(false);
  expect(summary).not.toHaveBeenCalled();
  expect(items).not.toHaveBeenCalled();
  expect(trips).not.toHaveBeenCalled();
  fireEvent.click(incidents);
  expect(signal?.aborted).toBe(true);
});
