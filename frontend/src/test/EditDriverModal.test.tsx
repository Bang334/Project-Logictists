import { App, ConfigProvider } from 'antd';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EditDriverModal } from '../components/EditDriverModal';
import { driversApi } from '../api/client';
import type { Driver } from '../types';

vi.mock('../api/client', () => ({
  driversApi: { update: vi.fn() },
  locationsApi: { getAll: vi.fn().mockResolvedValue({ data: [] }) },
}));
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: vi.fn().mockImplementation(query => ({ matches: false, media: query, onchange: null, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() })) });
  const getStyle = window.getComputedStyle.bind(window);
  // jsdom lacks styles for the scrollbar pseudo-elements measured by the dialog.
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => getStyle(element));
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  vi.mocked(driversApi.update).mockReset();
});
afterAll(() => vi.restoreAllMocks());

const driver: Driver = { id: 'driver', updatedAt: '2026-10-17T00:00:00.000Z', fullName: 'Test Driver', phone: '100', citizenId: 'test-id', licenseNumber: 'test-license', licenseClass: 'C', licenseExpiry: '2035-01-01', homeBranchId: 'branch', status: 'AVAILABLE', fixedSalaryMonthly: '0', tripBasePay: '0', perKmPay: '0' };

async function openProfile(onCancel: () => void, onSuccess: () => void) {
  render(<ConfigProvider theme={{ token: { motion: false } }}><App>
    <EditDriverModal open driver={driver} branches={[]} onCancel={onCancel} onSuccess={onSuccess} />
  </App></ConfigProvider>);
  const modal = await screen.findByRole('dialog', { name: /Chỉnh Sửa Hồ Sơ/ });
  await waitFor(() => expect(modal).toBeVisible());
  return within(modal);
}

async function clickSaveProfile(dialog: ReturnType<typeof within>) {
  const button = dialog.getByRole('button', { name: 'Lưu Hồ Sơ' });
  expect(button).toBeVisible();
  expect(button).toBeEnabled();
  await act(async () => { fireEvent.click(button); });
}

describe('EditDriverModal regression', () => {
  it('preserves zero compensation and submits the version read with the profile', async () => {
    vi.mocked(driversApi.update).mockResolvedValue({ data: driver } as Awaited<ReturnType<typeof driversApi.update>>);
    const onCancel = vi.fn(), onSuccess = vi.fn();
    const dialog = await openProfile(onCancel, onSuccess);
    expect(dialog.getByLabelText('Lương Cứng Cơ Bản')).toHaveValue('0');
    await clickSaveProfile(dialog);
    await waitFor(() => expect(driversApi.update).toHaveBeenCalledWith('driver', expect.objectContaining({ expectedUpdatedAt: driver.updatedAt, fixedSalaryMonthly: 0, tripBasePay: 0, perKmPay: 0 })));
    expect(onSuccess).toHaveBeenCalledOnce(); expect(onCancel).toHaveBeenCalledOnce();
  });

  it('keeps input and the modal open after a version conflict', async () => {
    vi.mocked(driversApi.update).mockRejectedValue({ response: { status: 409, data: { message: 'Hồ sơ đã thay đổi' } } });
    const onCancel = vi.fn(), onSuccess = vi.fn();
    const dialog = await openProfile(onCancel, onSuccess);
    fireEvent.change(dialog.getByLabelText('Họ và Tên Tài Xế'), { target: { value: 'Unsaved name' } });
    await clickSaveProfile(dialog);
    expect(await screen.findByText('Hồ sơ đã thay đổi')).toBeVisible();
    expect(screen.getByRole('dialog', { name: /Chỉnh Sửa Hồ Sơ/ })).toBeVisible();
    expect(dialog.getByLabelText('Họ và Tên Tài Xế')).toHaveValue('Unsaved name');
    expect(onCancel).not.toHaveBeenCalled(); expect(onSuccess).not.toHaveBeenCalled();
  });
});
