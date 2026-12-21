/// <reference types="vitest/jsdom" />
import React from 'react';
import { App as AntdApp } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, beforeAll, describe, expect, it, vi } from 'vitest';
import LoginPage from '../pages/LoginPage';

const authMocks = vi.hoisted(() => ({
  login: vi.fn(),
  loginDemo: vi.fn(),
  demoAccounts: vi.fn(),
}));
vi.mock('../api/client', async importOriginal => ({
  ...await importOriginal<typeof import('../api/client')>(),
  authApi: { demoAccounts: authMocks.demoAccounts },
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ login: authMocks.login, loginDemo: authMocks.loginDemo }),
}));
beforeEach(() => { authMocks.demoAccounts.mockResolvedValue([]); });

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  authMocks.login.mockReset();
  authMocks.loginDemo.mockReset();
  authMocks.demoAccounts.mockReset();
  vi.unstubAllEnvs();
  jsdom.reconfigure({ url: 'http://localhost:3000' });
});

describe('LoginPage', () => {
  it('honors one role click while the demo account lookup is pending', async () => {
    let resolveAccounts: (accounts: { role: 'ADMIN'; username: string }[]) => void = () => {};
    authMocks.demoAccounts.mockImplementationOnce(() => new Promise(resolve => { resolveAccounts = resolve; }));
    render(<AntdApp><LoginPage /></AntdApp>);
    fireEvent.click(screen.getByRole('button', { name: /Đăng nhập nhanh/ }));
    const card = screen.getByRole('button', { name: /Quản trị viên/ });
    fireEvent.click(card);
    expect(card).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(card);

    expect(authMocks.loginDemo).not.toHaveBeenCalled();
    resolveAccounts([{ role: 'ADMIN', username: 'admin' }]);
    await waitFor(() => expect(authMocks.loginDemo).toHaveBeenCalledExactlyOnceWith('ADMIN'));
    expect(authMocks.login).not.toHaveBeenCalled();
  });
  it('fills the selected role when a pending lookup confirms demo login is unavailable', async () => {
    let resolveAccounts: (accounts: []) => void = () => {};
    authMocks.demoAccounts.mockImplementationOnce(() => new Promise(resolve => { resolveAccounts = resolve; }));
    render(<AntdApp><LoginPage /></AntdApp>);
    fireEvent.click(screen.getByRole('button', { name: /Đăng nhập nhanh/ }));
    fireEvent.click(screen.getByRole('button', { name: /Quản trị viên/ }));
    resolveAccounts([]);

    await waitFor(() => expect(screen.getByLabelText('Tên đăng nhập')).toHaveValue('admin'));
    expect(screen.getByLabelText('Mật khẩu')).toHaveFocus();
    expect(authMocks.loginDemo).not.toHaveBeenCalled();
  });
  it('cancels a queued demo login when the user starts entering credentials', async () => {
    let resolveAccounts: (accounts: { role: 'ADMIN'; username: string }[]) => void = () => {};
    authMocks.demoAccounts.mockImplementationOnce(() => new Promise(resolve => { resolveAccounts = resolve; }));
    render(<AntdApp><LoginPage /></AntdApp>);
    fireEvent.click(screen.getByRole('button', { name: /Đăng nhập nhanh/ }));
    fireEvent.click(screen.getByRole('button', { name: /Quản trị viên/ }));
    fireEvent.change(screen.getByLabelText('Tên đăng nhập'), { target: { value: 'my-account' } });
    resolveAccounts([{ role: 'ADMIN', username: 'admin' }]);

    await screen.findByRole('button', { name: 'Tài khoản demo Quản trị viên' });
    expect(screen.getByLabelText('Tên đăng nhập')).toHaveValue('my-account');
    expect(authMocks.loginDemo).not.toHaveBeenCalled();
  });
  it('logs in from the demo account card without collecting a password', async () => {
    authMocks.demoAccounts.mockResolvedValue([{ role: 'WAREHOUSE_OPERATOR', username: 'hcm_warehouse' }]);
    render(<AntdApp><LoginPage /></AntdApp>);
    fireEvent.click(screen.getByRole('button', { name: /Đăng nhập nhanh/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tài khoản demo Nhân viên kho' }));
    await waitFor(() => expect(authMocks.loginDemo).toHaveBeenCalledWith('WAREHOUSE_OPERATOR'));
    expect(authMocks.login).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Mật khẩu')).toHaveValue('');
  });
  it('blocks duplicate demo submissions while pending and permits retry after a failure', async () => {
    authMocks.demoAccounts.mockResolvedValue([{ role: 'ADMIN', username: 'admin' }]);
    let fail: ((error: Error) => void) | undefined;
    authMocks.loginDemo.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    render(<AntdApp><LoginPage /></AntdApp>);
    fireEvent.click(screen.getByRole('button', { name: /Đăng nhập nhanh/ }));
    const card = await screen.findByRole('button', { name: 'Tài khoản demo Quản trị viên' });
    fireEvent.click(card); fireEvent.click(card);
    expect(authMocks.loginDemo).toHaveBeenCalledTimes(1);
    fail?.(new Error('failed'));
    await screen.findByRole('alert');
    fireEvent.click(card);
    await waitFor(() => expect(authMocks.loginDemo).toHaveBeenCalledTimes(2));
  });
  it('requires explicit credentials and submits them', async () => {
    render(
      <AntdApp>
        <LoginPage />
      </AntdApp>,
    );

    expect(screen.getByLabelText('Tên đăng nhập')).toHaveValue('');
    expect(screen.getByLabelText('Mật khẩu')).toHaveValue('');

    fireEvent.change(screen.getByLabelText('Tên đăng nhập'), { target: { value: 'test-user' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'test-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    await waitFor(() => {
      expect(authMocks.login).toHaveBeenCalledWith('test-user', 'test-password');
    });
  }, 10_000);

  it('shows Admin and warehouse login choices and fills the selected account without submitting', async () => {
    jsdom.reconfigure({ url: 'http://localhost:5173' });
    render(
      <AntdApp>
        <LoginPage />
      </AntdApp>,
    );

    const toggle = screen.getByRole('button', { name: /Đăng nhập nhanh/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: /^Chọn vai trò/ })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('button', { name: /^Chọn vai trò/ })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Chọn vai trò Trưởng chi nhánh' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Chọn vai trò Điều phối viên vận tải' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Chọn vai trò Nhân viên kho' }));

    await waitFor(() => expect(screen.getByLabelText('Tên đăng nhập')).toHaveValue('hcm_warehouse'));
    expect(screen.getByLabelText('Mật khẩu')).toHaveValue('');
    expect(screen.queryByRole('link', { name: /Mở trang đăng nhập demo/ })).not.toBeInTheDocument();
    expect(authMocks.login).not.toHaveBeenCalled();
  }, 10_000);

  it('requires a password after selecting a role and submits through normal authentication', async () => {
    render(
      <AntdApp>
        <LoginPage />
      </AntdApp>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Đăng nhập nhanh/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Chọn vai trò Quản trị viên' }));
    await waitFor(() => expect(screen.getByLabelText('Tên đăng nhập')).toHaveValue('admin'));
    const password = screen.getByLabelText('Mật khẩu');
    const form = password.closest('form');
    if (!form) throw new Error('Login form not found');
    fireEvent.submit(form);
    expect(await screen.findByText('Vui lòng nhập mật khẩu')).toBeVisible();
    expect(authMocks.login).not.toHaveBeenCalled();
    fireEvent.change(password, { target: { value: 'test-password' } });
    fireEvent.submit(form);

    await waitFor(() => {
      expect(authMocks.login).toHaveBeenCalledWith('admin', 'test-password');
    });
  }, 10_000);

  it('renders the branded login card around the credential form', () => {
    render(
      <AntdApp>
        <LoginPage />
      </AntdApp>,
    );

    const card = screen.getByRole('region', { name: 'Đăng nhập' });
    expect(card).toHaveClass('login-card-wrap');
    expect(card).toContainElement(screen.getByRole('heading', { name: 'TMS Logistics' }));
    expect(card).toContainElement(screen.getByLabelText('Tên đăng nhập'));
  });

  it('clears the previous password when switching accounts', async () => {
    render(<AntdApp><LoginPage /></AntdApp>);
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'test-password' } });
    fireEvent.click(screen.getByRole('button', { name: /Đăng nhập nhanh/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Chọn vai trò Quản trị viên' }));
    await waitFor(() => {
      expect(screen.getByLabelText('Tên đăng nhập')).toHaveValue('admin');
      expect(screen.getByLabelText('Mật khẩu')).toHaveValue('');
    });
    expect(authMocks.login).not.toHaveBeenCalled();
  });

  it('fills the warehouse account and permits entering another assigned username', async () => {
    render(<AntdApp><LoginPage /></AntdApp>);
    fireEvent.click(screen.getByRole('button', { name: /Đăng nhập nhanh/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Chọn vai trò Nhân viên kho' }));
    await waitFor(() => expect(screen.getByLabelText('Tên đăng nhập')).toHaveValue('hcm_warehouse'));
    expect(screen.getByLabelText('Mật khẩu')).toHaveFocus();
    fireEvent.change(screen.getByLabelText('Tên đăng nhập'), { target: { value: 'assigned-warehouse-user' } });
    expect(screen.getByRole('button', { name: 'Chọn vai trò Nhân viên kho' })).toHaveAttribute('aria-pressed', 'false');
    expect(authMocks.login).not.toHaveBeenCalled();
  });

  it('keeps password login available if demo accounts cannot be loaded', async () => {
    authMocks.demoAccounts.mockRejectedValueOnce(new Error('unavailable'));
    render(<AntdApp><LoginPage /></AntdApp>);
    expect(await screen.findByRole('alert')).toHaveTextContent('Không tải được tài khoản demo');
    fireEvent.click(screen.getByRole('button', { name: /Đăng nhập nhanh/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Chọn vai trò Quản trị viên' }));
    expect(screen.getByLabelText('Tên đăng nhập')).toHaveValue('admin');
    expect(screen.getByLabelText('Mật khẩu')).toHaveFocus();
    expect(authMocks.loginDemo).not.toHaveBeenCalled();
  });

  it('keeps entered values and allows retry after authentication fails', async () => {
    authMocks.login.mockRejectedValueOnce(new Error('failed')).mockResolvedValueOnce(undefined);
    render(<AntdApp><LoginPage /></AntdApp>);
    fireEvent.change(screen.getByLabelText('Tên đăng nhập'), { target: { value: 'test-user' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'test-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    await screen.findByRole('alert');
    expect(screen.getByLabelText('Tên đăng nhập')).toHaveValue('test-user');
    expect(screen.getByLabelText('Mật khẩu')).toHaveValue('test-password');
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    await waitFor(() => expect(authMocks.login).toHaveBeenCalledTimes(2));
  });
});
