import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProofButton } from '../components/TripFieldReports';
import { monitoringApi } from '../api/monitoring';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it.each([
  [403, /không có quyền xem ảnh/],
  [404, /Không tìm thấy ảnh/],
  [503, /chưa đọc được tệp ảnh/],
] as const)('explains photo HTTP %i and retries with the same proof', async (status, message) => {
  const read = vi.spyOn(monitoringApi, 'photoContent')
    .mockRejectedValueOnce({ isAxiosError: true, response: { status } })
    .mockRejectedValueOnce(new Error('offline'));
  render(<ProofButton tripId="trip" proof={{ id: 'proof', capturedAt: '2026-12-17T15:58:26Z' }} />);
  fireEvent.click(screen.getByText('Xem ảnh'));
  await waitFor(() => expect(screen.getByText(message)).toBeVisible());
  fireEvent.click(screen.getByText('Thử lại'));
  expect(await screen.findByText(/Không tải được ảnh/)).toBeVisible();
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenLastCalledWith('trip', 'proof', expect.any(AbortSignal));
});
