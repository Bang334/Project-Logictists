/// <reference types="vitest/jsdom" />
import React from 'react';
import { App as AntdApp } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import LoginPage from '../pages/LoginPage';

const authMocks = vi.hoisted(() => ({
  login: vi.fn(),
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ login: authMocks.login }),
}));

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
  vi.unstubAllEnvs();
  jsdom.reconfigure({ url: 'http://localhost:3000' });
});

const demoPassword = 'isolated-test-fixture-password';

function configureDemo(api = 'http://127.0.0.1:4022') {
  jsdom.reconfigure({ url: 'http://127.0.0.1:5182' });
  vi.stubEnv('VITE_API_URL', api);
  vi.stubEnv('VITE_TMS_DEMO_PASSWORD', demoPassword);
}

describe('LoginPage', () => {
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

  it('fills form fields when clicking fill button on demo account', async () => {
    configureDemo();
    render(
      <AntdApp>
        <LoginPage />
      </AntdApp>,
    );

    expect(screen.getAllByRole('button', { name: /^Điền tài khoản/ })).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'Điền tài khoản Nhân viên kho' }));

    expect(screen.getByLabelText('Tên đăng nhập')).toHaveValue('demo_warehouse');
    expect(screen.getByLabelText('Mật khẩu')).toHaveValue(demoPassword);
    expect(authMocks.login).not.toHaveBeenCalled();
  }, 10_000);

  it('submits login immediately when clicking quick login button on demo account', async () => {
    configureDemo();
    render(
      <AntdApp>
        <LoginPage />
      </AntdApp>,
    );

    expect(screen.getAllByRole('button', { name: /^Đăng nhập nhanh/ })).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập nhanh Quản trị viên' }));

    await waitFor(() => {
      expect(authMocks.login).toHaveBeenCalledWith('demo_admin', demoPassword);
    });
  }, 10_000);

  it('renders logistics control tower overview and hub badges', () => {
    render(
      <AntdApp>
        <LoginPage />
      </AntdApp>,
    );

    expect(screen.getByLabelText('Giới thiệu hệ thống điều hành vận tải TMS')).toBeInTheDocument();
    expect(screen.getByText('Trục điều vận liên chi nhánh')).toBeInTheDocument();
    expect(screen.getAllByText('HUB-HAN').length).toBeGreaterThan(0);
    expect(screen.getAllByText('HUB-SGN').length).toBeGreaterThan(0);
  });

  it('hides demo credentials when the page is connected to another API', () => {
    configureDemo('http://localhost:4000');
    render(<AntdApp><LoginPage /></AntdApp>);
    expect(screen.queryByRole('button', { name: /^Đăng nhập nhanh/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Mật khẩu')).toHaveValue('');
  });
});
