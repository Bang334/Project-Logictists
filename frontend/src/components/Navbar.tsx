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
  const roles = [...new Set(grants.map(grant => roleLabel(grant.role)))].join(', ');

  return (
    <Header className="tms-navbar">
      <div className="tms-brand">
        {!screens.lg && <Button icon={<MenuOutlined />} onClick={onOpenMenu} aria-label="Mở danh mục chức năng" />}
        <div
          style={{
            width: 30,
            height: 30,
            borderRadius: 10,
            background: 'linear-gradient(135deg, #e0f2fe 0%, #bae6fd 100%)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 2px 6px rgba(2, 132, 199, 0.15)',
          }}
        >
          <CarOutlined aria-hidden="true" style={{ color: '#0284c7', fontSize: '17px' }} />
        </div>
        <div>
          <span style={{ color: '#0f172a', fontWeight: 800, fontSize: '16px', letterSpacing: '-0.02em' }}>
            TMS LOGISTICS
          </span>
        </div>
      </div>

      <Space className="tms-navbar-actions" size={8} wrap>
        {user?.companyScope || (user?.branches.length ?? 0) > 1 ? (
        <Select className="tms-navbar-branch" aria-label="Chi nhánh làm việc" showSearch optionFilterProp="label" value={branchId || 'ALL'} onChange={value => setBranchId(value === 'ALL' ? undefined : value)} options={[{ value: 'ALL', label: user?.companyScope ? 'Toàn công ty' : 'Các chi nhánh được cấp' }, ...(user?.branches || []).map(b => ({ value: b.id, label: b.name }))]} />
        ) : user?.branches[0] && <Tag>{user.branches[0].name}</Tag>}
        {warehouseOnly && <Tag>Khu vực làm việc: kho được cấp</Tag>}

        <div className="tms-user-summary">
          <Tag color="geekblue" icon={<UserOutlined />} title={roles}>
            {roles}
          </Tag>
          <Text ellipsis={{ tooltip: true }}>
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
