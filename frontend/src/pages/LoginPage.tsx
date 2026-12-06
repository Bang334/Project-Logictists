import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Form, Input, Space, Tag, Typography } from 'antd';
import {
  CarOutlined,
  CheckCircleFilled,
  CompassOutlined,
  DeploymentUnitOutlined,
  EnvironmentOutlined,
  LockOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useAuth } from '../context/AuthContext';
import { apiErrorMessage, authApi } from '../api/client';
import type { DemoAccount, DemoRole } from '../types/demoAuth';
import { roleLabel } from '../types/accounts';

const LOGIN_ROLES = [
  { role: 'ADMIN', username: 'admin', scope: 'Toàn công ty', color: 'blue' },
  { role: 'BRANCH_DISPATCH_LEAD', username: 'hcm_lead', scope: 'Chi nhánh HCM', color: 'purple' },
  { role: 'TRANSPORT_DISPATCHER', username: 'hcm_transport', scope: 'Chi nhánh HCM', color: 'cyan' },
  { role: 'WAREHOUSE_OPERATOR', username: 'hcm_warehouse', scope: 'Kho WH-SGN-01 · HCM', color: 'green' },
] as const;

const FEATURE_HIGHLIGHTS = [
  {
    icon: <CompassOutlined />,
    title: 'Định tuyến Động OR-Tools',
    subtitle: 'Tối ưu lộ trình đa điểm, khung giờ nhận – giao & ca lái',
  },
  {
    icon: <DeploymentUnitOutlined />,
    title: 'Xếp dỡ 3D & Tải trọng',
    subtitle: 'Kiểm soát kích thước kiện, thứ tự LIFO & tải từng chặng',
  },
  {
    icon: <EnvironmentOutlined />,
    title: 'Giám sát Hành trình Live',
    subtitle: 'Bản đồ Mapbox thời gian thực, cảnh báo ETA & chứng từ POD',
  },
];

export default function LoginPage() {
  const { login, loginDemo, error: sessionError } = useAuth();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [selectedRole, setSelectedRole] = useState<string>();
  const submitting = useRef(false);
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    authApi.demoAccounts(controller.signal).then(accounts => {
      if (!controller.signal.aborted) setDemoAccounts(accounts);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Không tải được tài khoản demo. Bạn vẫn có thể nhập tài khoản và mật khẩu.');
    });
    return () => controller.abort();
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
    }
  };

  const selectRole = (account: typeof LOGIN_ROLES[number]) => {
    form.setFieldsValue({ username: account.username, password: '' });
    setSelectedRole(account.role);
    setError(undefined);
    form.getFieldInstance(account.username ? 'password' : 'username')?.focus();
  };

  return (
    <main className="login-shell">
      <section className="login-intro" aria-label="Giới thiệu hệ thống điều hành vận tải TMS">
        <div className="login-brand-bar">
          <div className="login-brand">
            <span className="login-brand-mark" aria-hidden="true">
              <CarOutlined />
            </span>
            <span className="login-brand-text">
              <strong>TMS LOGISTICS</strong>
              <small>Fleet &amp; Cargo Control Tower</small>
            </span>
          </div>
          <span className="login-live-pill">
            <span className="login-live-dot" aria-hidden="true" />
            Mạng lưới Bắc – Nam trực tuyến
          </span>
        </div>

        <div className="login-intro-content">
          <span className="login-eyebrow">
            <CompassOutlined /> HỆ THỐNG QUẢN LÝ &amp; ĐIỀU PHỐI VẬN TẢI
          </span>
          <Typography.Title level={1} className="login-intro-title">
            Điều phối đội xe, tối ưu xếp dỡ &amp; giám sát lộ trình thời gian thực
          </Typography.Title>
          <Typography.Text className="login-intro-desc">
            Nền tảng điều hành hợp nhất cho trung tâm khai thác vận tải: kết nối phân bổ đơn hàng,
            kiểm tra hình học thùng xe 3D không chồng kiện và theo dõi tiến độ giao nhận xuyên suốt.
          </Typography.Text>

          <div className="login-route-card" aria-label="Trục vận hành liên vùng">
            <div className="login-route-header">
              <span className="login-route-title">
                <CarOutlined /> Trục điều vận liên chi nhánh
              </span>
              <div className="login-route-badges">
                <span className="login-route-badge">OR-Tools + Hybrid ALNS</span>
                <span className="login-route-badge">3D LIFO Packing</span>
                <span className="login-route-badge login-route-badge--accent">Mapbox GPS</span>
              </div>
            </div>

            <div className="login-route-corridor">
              <div className="login-hub-node">
                <span className="login-hub-code">HUB-HAN</span>
                <span className="login-hub-name">Hà Nội</span>
                <span className="login-hub-meta">Khai thác Miền Bắc</span>
              </div>

              <div className="login-route-leg" aria-hidden="true">
                <span className="login-route-leg-label">Luồng tuyến trục</span>
                <span className="login-route-line" />
              </div>

              <div className="login-hub-node login-hub-node--mid">
                <span className="login-hub-code">CONTROL</span>
                <span className="login-hub-name">Điều phối &amp; Xếp tải</span>
                <span className="login-hub-meta">Kiểm soát tải từng chặng</span>
              </div>

              <div className="login-route-leg" aria-hidden="true">
                <span className="login-route-leg-label">Theo dõi ETA</span>
                <span className="login-route-line" />
              </div>

              <div className="login-hub-node login-hub-node--end">
                <span className="login-hub-code">HUB-SGN</span>
                <span className="login-hub-name">TP. Hồ Chí Minh</span>
                <span className="login-hub-meta">Khai thác Miền Nam</span>
              </div>
            </div>
          </div>

          <div className="login-feature-list">
            {FEATURE_HIGHLIGHTS.map((item) => (
              <div key={item.title} className="login-feature-card">
                <span className="login-feature-icon" aria-hidden="true">
                  {item.icon}
                </span>
                <span className="login-feature-copy">
                  <strong>{item.title}</strong>
                  <small>{item.subtitle}</small>
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="login-system-status">
          <span className="login-system-status-left">
            <CheckCircleFilled /> Cổng điều hành sẵn sàng tiếp nhận ca trực
          </span>
          <span className="login-system-status-right">
            Phân quyền theo Chi nhánh &amp; Vai trò (RBAC)
          </span>
        </div>
      </section>

      <section className="login-form-panel" aria-labelledby="login-title">
        <Card className="login-card">
          <div className="login-mobile-brand">
            <span className="login-mobile-mark" aria-hidden="true">
              <CarOutlined />
            </span>
            <div className="login-mobile-brand-copy">
              <strong>TMS LOGISTICS</strong>
              <small>Hệ thống Điều phối &amp; Quản lý Vận tải</small>
            </div>
          </div>

          <div className="login-card-heading">
            <div className="login-card-top-row">
              <span className="login-eyebrow">CỔNG ĐIỀU VẬN • DISPATCH PORTAL</span>
              <span className="login-security-badge">
                <SafetyCertificateOutlined /> Bảo mật phiên
              </span>
            </div>
            <Typography.Title id="login-title" level={3} className="login-card-title">
              Đăng nhập TMS
            </Typography.Title>
            <Typography.Paragraph className="login-card-subtitle">
              Sử dụng tài khoản được quản trị viên cấp để vào ca điều phối.
            </Typography.Paragraph>
          </div>

          {(error || sessionError) && (
            <Alert
              role="alert"
              type="error"
              showIcon
              message={error || sessionError}
              className="login-error-alert"
            />
          )}

          <Form form={form} layout="vertical" onFinish={submit} disabled={loading}
            onValuesChange={(changed) => {
              if ('username' in changed) setSelectedRole(undefined);
            }}>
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
                prefix={<LockOutlined />}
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
              className="login-submit"
            >
              Đăng nhập
            </Button>
          </Form>

          <div className="login-demo-section">
            <div className="login-demo-header">
              <Typography.Text strong className="login-demo-title">
                <ThunderboltOutlined className="login-demo-title-icon" />
                Đăng nhập theo vai trò
              </Typography.Text>
            </div>
            <Typography.Paragraph type="secondary">
              {demoAccounts.length > 0
                ? 'Chế độ demo: nhấn vào tài khoản để đăng nhập ngay, không cần nhập mật khẩu.'
                : 'Chọn vai trò để điền tài khoản, rồi nhập mật khẩu ở trên.'}
            </Typography.Paragraph>

            <div className="login-demo-list">
              {LOGIN_ROLES.map((acc) => {
                const isSelected = selectedRole === acc.role;
                const demo = demoAccounts.find(account => account.role === acc.role);
                const username = demo?.username || acc.username;
                return (
                  <div
                    key={acc.role}
                    className={`login-demo-item${isSelected ? ' login-demo-item--active' : ''}`}
                    role={demo ? 'button' : undefined}
                    tabIndex={demo && !loading ? 0 : undefined}
                    aria-label={demo ? `Tài khoản demo ${roleLabel(acc.role)}` : undefined}
                    aria-disabled={demo ? loading : undefined}
                    onClick={() => { if (demo && !loading) void quickLogin(demo.role); }}
                    onKeyDown={event => {
                      if (event.target === event.currentTarget && demo && !loading && ['Enter', ' '].includes(event.key)) {
                        event.preventDefault(); void quickLogin(demo.role);
                      }
                    }}
                  >
                    <div className="login-demo-info">
                      <div className="login-demo-role-row">
                        <Tag color={acc.color} className="login-demo-role-tag">
                          {roleLabel(acc.role)}
                        </Tag>
                        <Typography.Text code className="login-demo-username">
                          {username || 'Chưa cấu hình tài khoản'}
                        </Typography.Text>
                      </div>
                      <Typography.Text type="secondary" className="login-demo-meta">
                        {acc.scope}{!username && ' · Cần quản trị viên cấp tài khoản'}
                      </Typography.Text>
                    </div>

                    <Space size={6}>
                      <Button
                        size="small"
                        onClick={event => {
                          event.stopPropagation();
                          if (demo) void quickLogin(demo.role); else selectRole(acc);
                        }}
                        aria-label={`${demo ? 'Đăng nhập nhanh' : 'Chọn vai trò'} ${roleLabel(acc.role)}`}
                        aria-pressed={isSelected}
                        disabled={loading}
                        loading={loading && isSelected}
                        className="login-demo-btn"
                      >
                        {demo ? 'Đăng nhập' : isSelected ? 'Đang chọn' : 'Chọn'}
                      </Button>
                    </Space>
                  </div>
                );
              })}
            </div>
          </div>
        </Card>
      </section>
    </main>
  );
}
