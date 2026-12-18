import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProofButton, StopPhotos } from '../components/TripFieldReports';
import { monitoringApi } from '../api/monitoring';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('loads evidence by stop, enlarges it without another request and releases it on close', async () => {
  const revoke = vi.fn();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:proof';
    static revokeObjectURL = revoke;
  });
  const photos = vi.spyOn(monitoringApi, 'photos').mockResolvedValueOnce({total:1,items:[{
    id:'proof', stopId:'s2', sequence:2, packageCode:'PKG-22', capturedAt:'2026-12-17T15:58:26Z',
    uploadedAt:null, driverName:'An', action:'LOAD', purpose:'HANDOVER', isCurrent:true, incidentEvents:[],
  }]}).mockResolvedValue({total:0,items:[]});
  const read = vi.spyOn(monitoringApi,'photoContent').mockResolvedValue(new Blob(['image'],{type:'image/jpeg'}));
  const view = render(<StopPhotos tripId="trip" stopId="s2" sequence={2} revision={0}/>);
  const img = await screen.findByAltText('Điểm 2 · Nhận hàng · PKG-22');
  expect(photos).toHaveBeenCalledWith('trip',expect.objectContaining({stopId:'s2',page:1}));
  fireEvent.click(img);
  await waitFor(()=>expect(screen.getByRole('dialog')).toBeVisible());
  expect(screen.getByRole('dialog').querySelector('img')).toHaveAttribute('src','blob:proof');
  expect(read).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(revoke).toHaveBeenCalledWith('blob:proof');
  render(<StopPhotos tripId="trip" stopId="s4" sequence={4} revision={0}/>);
  expect(await screen.findByText('Chưa có ảnh tại điểm này.')).toBeVisible();
  fireEvent.click(screen.getByText('Xem cả ảnh đã thay thế'));
  await waitFor(()=>expect(photos).toHaveBeenLastCalledWith('trip',expect.objectContaining({stopId:'s4',view:'HISTORY'})));
  expect(read).toHaveBeenCalledTimes(1);
});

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
