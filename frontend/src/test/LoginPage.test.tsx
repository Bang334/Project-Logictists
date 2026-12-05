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
});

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

  it('logs in immediately when clicking each of the 3 quick login buttons', async () => {
    const cases = [
      { buttonName: /Quản trị/i, user: 'admin', pass: 'admin123' },
      { buttonName: /Điều phối HN/i, user: 'dispatcher_hn', pass: 'dispatcher123' },
      { buttonName: /Điều phối HCM/i, user: 'dispatcher_sgn', pass: 'dispatcher123' },
    ];

    for (const c of cases) {
      cleanup();
      authMocks.login.mockReset();
      render(
        <AntdApp>
          <LoginPage />
        </AntdApp>,
      );

      fireEvent.click(screen.getByRole('button', { name: /Đăng nhập nhanh/ }));
      fireEvent.click(screen.getByRole('button', { name: c.buttonName }));

      await waitFor(() => {
        expect(authMocks.login).toHaveBeenCalledWith(c.user, c.pass);
      });
    }
  }, 15_000);

  it('keeps branch accounts inside the collapsed quick-login list', () => {
    render(
      <AntdApp>
        <LoginPage />
      </AntdApp>,
    );

    expect(screen.getByRole('heading', { name: 'TMS Logistics' })).toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: /Đăng nhập nhanh/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: /Điều phối HN/ })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    for (const code of ['HQ-ALL', 'HUB-HAN', 'HUB-SGN']) {
      expect(screen.getByText(code)).toBeVisible();
    }

    fireEvent.click(toggle);
    expect(screen.getByText('HUB-SGN')).not.toBeVisible();
    expect(authMocks.login).not.toHaveBeenCalled();
  });
});
