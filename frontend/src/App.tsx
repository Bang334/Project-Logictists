import { canOpenTab, defaultTab } from './utils/navigationAccess';
import type { User } from './types';
import React, { useEffect, useState, lazy, Suspense } from 'react';
import AccountsPage from './pages/AccountsPage';
import { Layout, ConfigProvider, theme, App as AntdApp, Spin, Alert, Button, Result, Typography } from 'antd';
import { AuthProvider, useAuth } from './context/AuthContext';
import LoginPage from './pages/LoginPage';
import Navbar from './components/Navbar';
import Sidebar from './components/Sidebar';
import PageErrorBoundary from './components/PageErrorBoundary';

const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const AuditLogsPage = lazy(() => import('./pages/AuditLogsPage'));
const BranchDetailPage = lazy(() => import('./pages/BranchDetailPage'));
const BranchAdminPanel = lazy(() => import('./components/BranchAdminPanel'));
const TripMonitoringPage = lazy(() => import('./pages/TripMonitoringPage'));
const TripActualCostsPage = lazy(() => import('./pages/TripActualCostsPage'));
const DriverPayrollPage = lazy(() => import('./pages/DriverPayrollPage'));
const OrdersPage = lazy(() => import('./pages/OrdersPage'));
const HubOrdersPage = lazy(() => import('./pages/HubOrdersPage'));
const WarehousesPage = lazy(() => import('./pages/WarehousesPage'));
const CustomersPage = lazy(() => import('./pages/CustomersPage'));
const FleetPage = lazy(() => import('./pages/FleetPage'));
const DispatchPage = lazy(() => import('./pages/DispatchPage'));
const AutomaticDispatchPage = lazy(() => import('./pages/AutomaticDispatchPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const PublicOrderTrackingPage = lazy(() => import('./pages/PublicOrderTrackingPage'));

const { Content } = Layout;

function tripWorkspaceScope(user: User, branchId?: string) {
  const tripGrants = user.grants.flatMap(grant => {
    const permissions = grant.permissions.filter(permission => permission.startsWith('trips.')).sort();
    return permissions.length
      ? [JSON.stringify([grant.role, grant.scopeType, grant.branchId, grant.locationId ?? null, permissions])]
      : [];
  }).sort();
  return JSON.stringify([user.id, user.role, user.companyScope, branchId, tripGrants]);
}

const MainLayout: React.FC = () => {
  const { user, token, loading, error, retry, logout, scopeVersion, can, branchId } = useAuth();
  const [requestedTab, setTab] = useState(() => window.location.pathname.slice(1));
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const homeTab = user ? defaultTab(user, can, branchId) : '';
  const currentTab = requestedTab || homeTab;
  const setCurrentTab = (tab: string) => { setTab(tab.split('?')[0]); setMobileMenuOpen(false); window.history.pushState(null, '', '/' + tab); };
  useEffect(() => {
    const pop = () => setTab(window.location.pathname.slice(1));
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);

  if (loading) {
    return <Spin fullscreen aria-label="Đang kiểm tra phiên" />;
  }

  if (!user && token && error) return <Result status="warning" title="Chưa xác minh được phiên" subTitle={error} extra={<><Button onClick={() => void retry()}>Thử lại</Button><Button onClick={() => void logout()}>Xóa phiên</Button></>} />;
  if (!user) {
    return <LoginPage />;
  }
  // Permission changes outside trips must not discard the monitoring workspace.
  const contentKey = currentTab === 'trips' ? tripWorkspaceScope(user, branchId) : `${user.id}:${scopeVersion}`;

  const renderContent = () => {
    if (!homeTab && !currentTab) return <Result status="403" title="Tài khoản chưa được cấp trang làm việc" />;
    if (!canOpenTab(user, currentTab, can, branchId)) return <Result status="403" title="Không có quyền truy cập trong phạm vi đang chọn" extra={homeTab && <Button onClick={() => setCurrentTab('')}>Về trang làm việc</Button>} />;
    switch (currentTab) {
      case 'hub-orders': return <HubOrdersPage />;
      case 'warehouses': return <WarehousesPage />;
      case 'accounts': return <AccountsPage />;
      case 'audit-logs': return <AuditLogsPage />;
      case 'branches': return <main id="main-content" className="tms-page">
        <Typography.Title level={2}>Quản lý chi nhánh</Typography.Title>
        <BranchAdminPanel />
      </main>;
      case 'branch-detail': return <BranchDetailPage />;
      case 'trips':
        return <TripMonitoringPage />;
      case 'actual-costs':
        return <TripActualCostsPage />;
      case 'driver-payroll':
        return <DriverPayrollPage />;
      case 'dashboard':
        return <DashboardPage onNavigate={setCurrentTab} />;
      case 'orders':
        return <OrdersPage readOnly />;
      case 'customers':
        return <CustomersPage />;
      case 'fleet':
        return <FleetPage />;
      case 'dispatch-publish':
        return <DispatchPage key="publishing" publishView />;
      case 'dispatch-auto':
      case 'tracking-demo':
        return <AutomaticDispatchPage onNavigate={setCurrentTab} />;
      case 'settings':
        return <SettingsPage />;
      default:
        return <DashboardPage onNavigate={setCurrentTab} />;
    }
  };

  return (
    <Layout className="tms-app">
      <a className="skip-link" href="#main-content">Bỏ qua menu, tới nội dung chính</a>
      <Navbar onOpenMenu={() => setMobileMenuOpen(true)} onLogout={() => { setCurrentTab(''); void logout(); }} />
      <Layout>
        <Sidebar currentTab={currentTab} onSelectTab={setCurrentTab}
          mobileOpen={mobileMenuOpen} onCloseMenu={() => setMobileMenuOpen(false)} />
        <Content key={contentKey} className="tms-content" style={{ background: '#f8fafc' }}>
          {error && <Alert type="warning" showIcon message={error} />}
          <PageErrorBoundary key={currentTab}>
            <Suspense fallback={<Spin aria-label="Đang tải trang" />}>{renderContent()}</Suspense>
          </PageErrorBoundary>
        </Content>
      </Layout>
    </Layout>
  );
};

const App: React.FC = () => {
  const isPublicTracking = /^\/tra-cuu\/?$/.test(window.location.pathname);
  return (
    <ConfigProvider
      theme={{
        algorithm: theme.defaultAlgorithm,
        token: {
          colorPrimary: '#0f5593',
          colorInfo: '#0284c7',
          colorLink: '#0f5593',
          colorSuccess: '#16a34a',
          colorSuccessBg: '#f0fdf4',
          colorSuccessBgHover: '#dcfce7',
          colorSuccessBorder: '#bbf7d0',
          colorSuccessBorderHover: '#86efac',
          colorSuccessText: '#15803d',
          colorSuccessTextHover: '#166534',
          colorSuccessTextActive: '#14532d',
          colorInfoBg: '#f0f9ff',
          colorInfoBgHover: '#e0f2fe',
          colorInfoBorder: '#bae6fd',
          colorInfoBorderHover: '#7dd3fc',
          colorInfoText: '#0284c7',
          colorInfoTextHover: '#0369a1',
          colorInfoTextActive: '#075985',
          colorWarning: '#d97706',
          colorWarningBg: '#fffbeb',
          colorWarningBorder: '#fde68a',
          colorWarningText: '#b45309',
          colorError: '#dc2626',
          colorErrorBg: '#fef2f2',
          colorErrorBorder: '#fecaca',
          colorErrorText: '#b91c1c',
          colorText: '#18243a',
          colorTextSecondary: '#526176',
          colorBorder: '#d6e1ec',
          colorBorderSecondary: '#e1e9f2',
          colorBgLayout: '#f2f7fc',
          borderRadius: 8,
          borderRadiusLG: 10,
          controlHeight: 42,
          fontFamily: "'Be Vietnam Pro', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
          fontSize: 14,
          boxShadow: '0 8px 24px rgba(21, 55, 88, 0.08)',
          boxShadowSecondary: '0 2px 8px rgba(21, 55, 88, 0.06)',
        },
        components: {
          Button: {
            controlHeight: 42,
            fontWeight: 700,
            primaryShadow: '0 5px 12px rgba(15, 85, 147, 0.18)',
          },
          Card: {
            headerBg: '#ffffff',
          },
          Menu: {
            itemBorderRadius: 10,
            itemSelectedBg: '#edf5fc',
            itemSelectedColor: '#0b477d',
            itemHoverBg: '#f3f7fb',
          },
          Table: {
            headerBg: '#f3f7fb',
            headerColor: '#26364d',
            rowHoverBg: '#f0f6fc',
            borderColor: '#e1e9f2',
          },
          Tabs: {
            itemSelectedColor: '#0b477d',
            inkBarColor: '#d51f2b',
          },
          Tag: {
            defaultBg: '#f8fafc',
            defaultColor: '#334155',
          },
        },
      }}
    >
      <AntdApp>
        {isPublicTracking ? <PageErrorBoundary><Suspense fallback={<Spin fullscreen aria-label="Đang tải trang tra cứu" />}>
          <PublicOrderTrackingPage />
        </Suspense></PageErrorBoundary> : <AuthProvider>
          <MainLayout />
        </AuthProvider>}
      </AntdApp>
    </ConfigProvider>
  );
};

export default App;
