import { canOpenTab } from '../utils/navigationAccess';

import React from 'react';
import { Layout, Menu } from 'antd';
import {
  CarOutlined,
  CalendarOutlined,
  CompassOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  InboxOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useAuth } from '../context/AuthContext';

const { Sider } = Layout;

interface SidebarProps {
  currentTab: string;
  onSelectTab: (key: string) => void;
}

const Sidebar: React.FC<SidebarProps> = ({ currentTab, onSelectTab }) => {
  const { can, user, branchId } = useAuth();
  const menuItems = [
    { key: 'audit-logs', icon: <DatabaseOutlined />, label: 'Nhật ký thao tác' },
    { key: 'trips', icon: <CarOutlined />, label: 'Chuyến vận tải' },
    { key: 'customers', icon: <UserOutlined aria-hidden="true" />, label: 'Khách hàng vận tải' },
    {
      key: 'dashboard',
      icon: <DashboardOutlined style={{ fontSize: '16px' }} />,
      label: 'Tổng quan Vận hành',
    },
    {
      key: 'orders',
      icon: <InboxOutlined style={{ fontSize: '16px' }} />,
      label: 'Đơn hàng',
    },
    {
      key: 'dispatch-manual',
      icon: <CompassOutlined style={{ fontSize: '16px' }} />,
      label: can('trips.publish') && !can('trips.plan') ? 'Phát hành chuyến' : 'Lập và duyệt kế hoạch',
    },
    {
      key: 'dispatch-auto',
      icon: <ThunderboltOutlined style={{ fontSize: '16px' }} />,
      label: 'Điều Phối Tự Động',
    },
    { key: 'demo-lich-tai-xe', icon: <CalendarOutlined aria-hidden="true" />, label: 'Demo lịch tài xế' },
    {
      key: 'fleet',
      icon: <CarOutlined style={{ fontSize: '16px' }} />,
      label: 'Đội Xe & Tài Xế',
    },
    { key: 'delivery-appointments', icon: <InboxOutlined />, label: 'Lịch hẹn giao hàng' },
    { key: 'settings', icon: <SettingOutlined aria-hidden="true" />, label: 'Cấu hình chung' },
    { key: 'accounts', icon: <UserOutlined aria-hidden="true" />, label: 'Quản lý tài khoản' },
  ];



  return (
    <Sider
      className="tms-sidebar"
      width={240}
      breakpoint="lg"
      collapsedWidth={0}
      style={{
        background: '#ffffff',
        borderRight: '1px solid #e2e8f0',
        minHeight: 'calc(100vh - 64px)',
      }}
    >
      <div className="tms-sidebar-inner">
        <div className="tms-sidebar-label">Danh mục chức năng</div>
        <Menu
          className="tms-sidebar-menu"
          mode="inline"
          selectedKeys={[currentTab]}
          onClick={({ key }) => onSelectTab(key)}
          items={menuItems.filter((item) => canOpenTab(user, item.key, can, branchId)).map(item => ({ ...item, icon: <span aria-hidden="true">{item.icon}</span> }))}
        />
        <div className="tms-sidebar-footer">
          <span
            style={{
              display: 'inline-block',
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: '#22c55e',
              boxShadow: '0 0 6px rgba(34, 197, 94, 0.6)',
            }}
          />
          <span style={{ fontWeight: 500, color: '#475569' }}>Hệ thống trực tuyến</span>
        </div>
      </div>
    </Sider>
  );
};

export default Sidebar;
