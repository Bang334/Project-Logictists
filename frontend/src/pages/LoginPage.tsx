import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Form, Input } from 'antd';
import {
  ArrowRightOutlined,
  DownOutlined,
  LoadingOutlined,
  LockOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Truck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiErrorMessage, authApi } from '../api/client';
import type { DemoAccount, DemoRole } from '../types/demoAuth';
import { roleLabel } from '../types/accounts';
import './LoginPage.css';

const LOGIN_ROLES = [
  { role: 'ADMIN', username: 'admin', scope: 'Toàn công ty' },
  { role: 'BRANCH_DISPATCH_LEAD', username: 'hcm_lead', scope: 'Chi nhánh HCM' },
  { role: 'TRANSPORT_DISPATCHER', username: 'hcm_transport', scope: 'Chi nhánh HCM' },
  { role: 'WAREHOUSE_OPERATOR', username: 'hcm_warehouse', scope: 'Kho WH-SGN-01 · HCM' },
] as const;

export default function LoginPage() {
  const { login, loginDemo, error: sessionError } = useAuth();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [selectedRole, setSelectedRole] = useState<DemoRole>();
  const [rolesOpen, setRolesOpen] = useState(false);
  const submitting = useRef(false);
  const demoLookup = useRef<Promise<DemoAccount[] | null> | null>(null);
  const pendingClick = useRef<{ role: DemoRole } | undefined>(undefined);
  const [checkingRole, setCheckingRole] = useState<DemoRole>();
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>();
  useEffect(() => {
    const controller = new AbortController();
    demoLookup.current = authApi.demoAccounts(controller.signal).then(accounts => {
      if (controller.signal.aborted) return null;
      setDemoAccounts(accounts);
      return accounts;
    }).catch(() => {
      if (!controller.signal.aborted) {
        setDemoAccounts([]);
        setError('Không tải được tài khoản demo. Bạn vẫn có thể nhập tài khoản và mật khẩu.');
      }
      return null;
    });
    return () => {
      controller.abort();
      pendingClick.current = undefined;
    };
  }, []);

  const quickLogin = async (role: DemoRole) => {
    if (submitting.current) return;
    submitting.current = true;
    setLoading(true);
    setSelectedRole(role);
    setError(undefined);
    try { await loginDemo(role); }
    catch (e) { setError(apiErrorMessage(e)); }
    finally { submitting.current = false; setLoading(false); }
  };

  const cancelPendingClick = () => {
    pendingClick.current = undefined;
    setCheckingRole(undefined);
  };

  const submit = async (values: { username: string; password: string }) => {
    if (submitting.current) return;
    cancelPendingClick();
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
    }
  };

  const selectRole = (account: typeof LOGIN_ROLES[number], clearError = true) => {
    form.setFieldsValue({ username: account.username, password: '' });
    setSelectedRole(account.role);
    if (clearError) setError(undefined);
    form.getFieldInstance('password')?.focus();
  };

  const clickRole = async (account: typeof LOGIN_ROLES[number]) => {
    if (submitting.current || pendingClick.current) return;
    let accounts = demoAccounts;
    if (!accounts) {
      const click = { role: account.role };
      pendingClick.current = click;
      setCheckingRole(click.role);
      const loaded = await demoLookup.current;
      if (pendingClick.current !== click) return;
      cancelPendingClick();
      if (!loaded) {
        selectRole(account, false);
        return;
      }
      accounts = loaded;
    }
    const demo = accounts.find(item => item.role === account.role);
    if (demo) await quickLogin(demo.role);
    else selectRole(account);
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
            className="login-form"
            layout="vertical"
            onFinish={submit}
            disabled={loading}
            onValuesChange={(changed) => {
              if (pendingClick.current) cancelPendingClick();
              if ('username' in changed) setSelectedRole(undefined);
            }}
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
                prefix={<UserOutlined aria-hidden="true" />}
                autoComplete="username"
                maxLength={100}
                placeholder="Nhập mã nhân sự hoặc tên đăng nhập"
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
                prefix={<LockOutlined aria-hidden="true" />}
                autoComplete="current-password"
                maxLength={72}
                placeholder="Nhập mật khẩu ca trực"
              />
            </Form.Item>
            <Button
              type="primary"
              htmlType="submit"
              block
              loading={loading}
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
              aria-expanded={rolesOpen}
              aria-controls="login-role-accounts"
              onClick={() => setRolesOpen(open => !open)}
            >
              <DownOutlined aria-hidden="true" />
              <span>Đăng nhập nhanh</span>
              <span className="login-demo-caption">Theo vai trò</span>
            </button>

            <div id="login-role-accounts" className="login-quick-list" hidden={!rolesOpen}>
              <p className="login-quick-hint" aria-live="polite">
                {demoAccounts === undefined
                  ? 'Đang kiểm tra tài khoản demo. Bạn có thể chọn vai trò ngay.'
                  : demoAccounts.length > 0
                  ? 'Tài khoản demo có thể đăng nhập ngay. Tài khoản khác cần nhập mật khẩu.'
                  : 'Chọn vai trò để điền tài khoản, rồi nhập mật khẩu ở trên.'}
              </p>
              {LOGIN_ROLES.map(account => {
                const demo = demoAccounts?.find(item => item.role === account.role);
                const isSelected = (checkingRole ?? selectedRole) === account.role;
                const label = roleLabel(account.role);
                return (
                  <button
                    key={account.role}
                    type="button"
                    className={`login-quick-btn${isSelected ? ' login-quick-btn--active' : ''}`}
                    aria-label={`${demo ? 'Tài khoản demo' : 'Chọn vai trò'} ${label}`}
                    aria-pressed={demo ? undefined : isSelected}
                    disabled={loading || checkingRole !== undefined}
                    aria-busy={checkingRole === account.role || (loading && isSelected)}
                    onClick={() => void clickRole(account)}
                  >
                    <span className="login-quick-icon" aria-hidden="true">
                      {(checkingRole || loading) && isSelected ? <LoadingOutlined /> : <UserOutlined />}
                    </span>
                    <span className="login-quick-copy">
                      <span className="login-quick-label">{label}</span>
                      <span className="login-quick-scope">{account.scope}</span>
                    </span>
                    <span className="login-quick-username">{demo?.username ?? account.username}</span>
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
