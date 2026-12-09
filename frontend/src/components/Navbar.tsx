import React from 'react';
import { Layout, Button, Space, Typography, Tag, Select, Grid } from 'antd';
import { CarOutlined, LogoutOutlined, MenuOutlined, UserOutlined } from '@ant-design/icons';
import { useAuth } from '../context/AuthContext';
import { roleLabel } from '../types/accounts';
import ChangePasswordButton from './ChangePasswordButton';

const { Header } = Layout;
const { Text } = Typography;

const Navbar: React.FC<{ onOpenMenu: () => void; onLogout: () => void }> = ({ onOpenMenu, onLogout }) => {
  const screens = Grid.useBreakpoint();
  const { user, branchId, setBranchId } = useAuth();
  const grants = user?.grants.filter(grant => grant.scopeType === 'COMPANY' || !branchId || grant.branchId === branchId) ?? [];
  const warehouseOnly = grants.length > 0 && grants.every(grant => grant.scopeType === 'LOCATION');

  return (
    <Header
      className="tms-navbar"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '8px 16px',
        height: 'auto',
        flexWrap: 'wrap',
        gap: 12,
        background: '#ffffff',
        borderBottom: '1px solid #e2e8f0',
        boxShadow: '0 2px 8px rgba(15, 23, 42, 0.05)',
        minHeight: 64,
        position: 'sticky',
        top: 0,
        zIndex: 100,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
        {!screens.lg && <Button icon={<MenuOutlined />} onClick={onOpenMenu} aria-label="Mở danh mục chức năng" />}
        <div
          style={{
            width: 38,
            height: 38,
            borderRadius: 10,
            background: 'linear-gradient(135deg, #e0f2fe 0%, #bae6fd 100%)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 2px 6px rgba(2, 132, 199, 0.15)',
          }}
        >
          <CarOutlined aria-label="TMS Logistics" style={{ color: '#0284c7', fontSize: '20px' }} />
        </div>
        <div>
          <span style={{ color: '#0f172a', fontWeight: 800, fontSize: '18px', letterSpacing: '-0.02em' }}>
            TMS LOGISTICS
          </span>
        </div>
      </div>

      <Space size="middle" wrap style={{ maxWidth: '100%' }}>
        {user?.companyScope || (user?.branches.length ?? 0) > 1 ? (
        <Select aria-label="Chi nhánh làm việc" showSearch optionFilterProp="label" style={{ width: screens.sm ? 260 : 'calc(100vw - 32px)', maxWidth: '100%' }} value={branchId || 'ALL'} onChange={value => setBranchId(value === 'ALL' ? undefined : value)} options={[{ value: 'ALL', label: user?.companyScope ? 'Toàn công ty' : 'Các chi nhánh được cấp' }, ...(user?.branches || []).map(b => ({ value: b.id, label: b.name }))]} />
        ) : user?.branches[0] && <Tag>{user.branches[0].name}</Tag>}
        {warehouseOnly && <Tag>Khu vực làm việc: kho được cấp</Tag>}

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Tag color="geekblue" icon={<UserOutlined />}>
            {[...new Set(grants.map(g => roleLabel(g.role)))].join(', ')}
          </Tag>
          <Text style={{ color: '#1e293b', fontWeight: 600 }}>
            {user?.fullName || user?.username}
          </Text>
        </div>

        <ChangePasswordButton />
        <Button
          className="tms-logout-button"
          type="text"
          icon={<LogoutOutlined />}
          onClick={onLogout}
          aria-label="Đăng xuất"
        >
          {screens.lg ? 'Đăng xuất' : null}
        </Button>
      </Space>
    </Header>
  );
};

export default Navbar;
