import { useRef, useState } from 'react';
import { Alert, Button, Form, Input } from 'antd';
import {
  ArrowRightOutlined,
  DownOutlined,
  EnvironmentOutlined,
  LoadingOutlined,
  LockOutlined,
  SafetyCertificateOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Route, Truck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiErrorMessage } from '../api/client';
import './LoginPage.css';

interface QuickAccount {
  id: string;
  label: string;
  hubCode: string;
  username: string;
  password: string;
  kind: 'admin' | 'hub';
}

const QUICK_ACCOUNTS: QuickAccount[] = [
  {
    id: 'admin',
    label: 'Quản trị',
    hubCode: 'HQ-ALL',
    username: 'admin',
    password: 'admin123',
    kind: 'admin',
  },
  {
    id: 'dispatcher_hn',
    label: 'Điều phối HN',
    hubCode: 'HUB-HAN',
    username: 'dispatcher_hn',
    password: 'dispatcher123',
    kind: 'hub',
  },
  {
    id: 'dispatcher_sgn',
    label: 'Điều phối HCM',
    hubCode: 'HUB-SGN',
    username: 'dispatcher_sgn',
    password: 'dispatcher123',
    kind: 'hub',
  },
];

export default function LoginPage() {
  const { login, error: sessionError } = useAuth();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [activeQuickId, setActiveQuickId] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const submitting = useRef(false);

  const submit = async (values: { username: string; password: string }) => {
    if (submitting.current) return;
    submitting.current = true;
    setLoading(true);
    setError(undefined);
    try {
      await login(values.username.trim(), values.password);
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      submitting.current = false;
      setLoading(false);
      setActiveQuickId(null);
    }
  };

  const handleQuickLogin = async (acc: QuickAccount) => {
    if (submitting.current) return;
    setActiveQuickId(acc.id);
    form.setFieldsValue({ username: acc.username, password: acc.password });
    await submit({ username: acc.username, password: acc.password });
  };

  return (
    <main className="login-scene">
      <section className="login-card-wrap" aria-labelledby="login-title">
        <header className="login-cover">
          <svg className="login-cover-route" viewBox="0 0 480 154" preserveAspectRatio="xMaxYMid slice" aria-hidden="true" focusable="false">
            <defs>
              <path id="login-itinerary" d="M184 169 241 122q5-4 12-4h22q7 0 12-5l48-48q5-5 12-5h40q7 0 12-6l49-53 32-19" />
            </defs>
            <use href="#login-itinerary" className="login-route-base" />
            <use href="#login-itinerary" className="login-route-trace" />
            <circle cx="254" cy="118" r="4" />
            <circle cx="371" cy="60" r="15" className="login-route-halo" />
            <circle cx="371" cy="60" r="6" />
          </svg>
          <div className="login-cover-brand">
            <span className="login-mark" aria-hidden="true"><Truck size={25} strokeWidth={2} /></span>
            <h1>TMS <span>Logistics</span></h1>
          </div>
          <p>Hệ thống điều phối vận tải</p>
        </header>
        <div className="login-card-body">
          <h2 id="login-title">Đăng nhập</h2>
          <p className="login-subheading">Sử dụng tài khoản được cấp để truy cập hệ thống.</p>

          {(error || sessionError) && (
            <Alert
              role="alert"
              type="error"
              showIcon
              message={error || sessionError}
              className="login-alert"
            />
          )}

          <Form
            form={form}
            layout="vertical"
            onFinish={submit}
            disabled={loading}
            className="login-form"
          >
            <Form.Item
              name="username"
              label="Tên đăng nhập"
              rules={[
                { required: true, whitespace: true, message: 'Vui lòng nhập tên đăng nhập' },
                { max: 100 },
              ]}
            >
              <Input
                prefix={<UserOutlined />}
                autoComplete="username"
                maxLength={100}
                placeholder="Nhập tên đăng nhập"
              />
            </Form.Item>

            <Form.Item
              name="password"
              label="Mật khẩu"
              rules={[
                { required: true, message: 'Vui lòng nhập mật khẩu' },
                { max: 72 },
              ]}
            >
              <Input.Password
                prefix={<LockOutlined />}
                autoComplete="current-password"
                maxLength={72}
                placeholder="Nhập mật khẩu"
              />
            </Form.Item>

            <Button
              type="primary"
              htmlType="submit"
              block
              loading={loading && activeQuickId === null}
              icon={<ArrowRightOutlined aria-hidden="true" />}
              iconPosition="end"
              className="login-submit-btn"
            >
              Đăng nhập
            </Button>
          </Form>

          <div className="login-quick-section">
            <button
              type="button"
              className="login-quick-toggle"
              aria-expanded={quickOpen}
              aria-controls="login-demo-accounts"
              onClick={() => setQuickOpen(open => !open)}
            >
              <Route aria-hidden="true" size={17} />
              Đăng nhập nhanh
              <span className="login-demo-caption">Tài khoản demo</span>
              <DownOutlined aria-hidden="true" />
            </button>
            <div id="login-demo-accounts" className="login-quick-list" hidden={!quickOpen}>
              {QUICK_ACCOUNTS.map((acc) => {
                const isBusy = loading && activeQuickId === acc.id;
                return (
                  <button
                    key={acc.id}
                    type="button"
                    disabled={loading}
                    onClick={() => handleQuickLogin(acc)}
                    className={`login-quick-btn${isBusy ? ' login-quick-btn--active' : ''}`}
                    title={`Đăng nhập ngay: ${acc.username}`}
                  >
                    <span className="login-quick-icon" aria-hidden="true">
                      {isBusy ? (
                        <LoadingOutlined />
                      ) : acc.kind === 'admin' ? (
                        <SafetyCertificateOutlined />
                      ) : (
                        <EnvironmentOutlined />
                      )}
                    </span>
                    <span className="login-quick-label">{acc.label}</span>
                    <span className="login-quick-hub">{acc.hubCode}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
