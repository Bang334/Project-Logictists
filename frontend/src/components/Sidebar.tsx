import { canOpenTab, isCompanyAdmin } from '../utils/navigationAccess';

import React from 'react';
import { Drawer, Grid, Layout, Menu } from 'antd';
import {
  CalendarOutlined,
  CarOutlined,
  BankOutlined,
  CheckCircleOutlined,
  CompassOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  InboxOutlined,
  SendOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useAuth } from '../context/AuthContext';

const { Sider } = Layout;

const optimizationItems = [
  { key: 'dispatch-auto', icon: <ThunderboltOutlined />, label: 'Điều phối tự động' },
  { key: 'demo-lich-tai-xe', icon: <CalendarOutlined />, label: 'Demo lịch tài xế' },
];

interface SidebarProps {
  currentTab: string;
  onSelectTab: (key: string) => void;
  mobileOpen: boolean;
  onCloseMenu: () => void;
}

const Sidebar: React.FC<SidebarProps> = ({ currentTab, onSelectTab, mobileOpen, onCloseMenu }) => {
  const { can, user, branchId } = useAuth();
  const screens = Grid.useBreakpoint();
  const approvalDesk = can('trips.approve') && !can('trips.plan');
  const warehouseOperations = can('warehouses.receive') || can('warehouses.release');
  const groups = isCompanyAdmin(user) ? [
    { label: 'Tổng quan & giám sát', items: [
      { key: 'dashboard', icon: <DashboardOutlined />, label: 'Tổng quan công ty' },
      { key: 'orders', icon: <InboxOutlined />, label: 'Tra cứu đơn vận tải' },
      { key: 'trips', icon: <CarOutlined />, label: 'Giám sát chuyến' },
    ] },
    { label: 'Tối ưu và mô phỏng', items: optimizationItems },
    { label: 'Danh mục & mạng lưới', items: [
      { key: 'branches', icon: <BankOutlined />, label: 'Quản lý chi nhánh' },
      { key: 'warehouses', icon: <DatabaseOutlined />, label: 'Kho và tuyến phục vụ' },
      { key: 'fleet', icon: <CarOutlined />, label: 'Xe và tài xế' },
      { key: 'customers', icon: <UserOutlined />, label: 'Khách hàng vận tải' },
    ] },
    { label: 'Quản trị hệ thống', items: [
      { key: 'accounts', icon: <UserOutlined />, label: 'Quản lý tài khoản' },
      { key: 'settings', icon: <SettingOutlined />, label: can('settings.manage') ? 'Cấu hình hệ thống' : 'Cấu hình áp dụng' },
      { key: 'audit-logs', icon: <DatabaseOutlined />, label: 'Nhật ký thao tác' },
    ] },
  ] : [
    { label: 'Vận hành', items: [
      { key: 'dashboard', icon: <DashboardOutlined />, label: 'Tổng quan vận hành' },
      { key: 'hub-orders', icon: <InboxOutlined />, label: 'Yêu cầu liên kho' },
      { key: 'dispatch-manual', icon: approvalDesk ? <CheckCircleOutlined /> : <CompassOutlined />, label: approvalDesk ? 'Duyệt kế hoạch' : 'Lập kế hoạch' },
      ...optimizationItems,
      { key: 'dispatch-publish', icon: <SendOutlined />, label: 'Phát hành chuyến' },
      { key: 'trips', icon: <CarOutlined />, label: 'Giám sát chuyến' },
      { key: 'warehouses', icon: <DatabaseOutlined />, label: warehouseOperations ? 'Kho & giao nhận kiện' : 'Tra cứu kho' },
    ] },
    { label: 'Tra cứu', items: [
      { key: 'fleet', icon: <CarOutlined />, label: can('vehicles.manage') || can('drivers.manage') ? 'Quản lý xe và tài xế' : 'Tra cứu xe và tài xế' },
      { key: 'customers', icon: <UserOutlined />, label: 'Khách hàng vận tải' },
      { key: 'orders', icon: <InboxOutlined />, label: 'Đơn vận chuyển hiện có' },
      ...(!can('settings.manage') ? [{ key: 'settings', icon: <SettingOutlined />, label: 'Cấu hình áp dụng' }] : []),
    ] },
    { label: 'Quản trị', items: [
      { key: 'accounts', icon: <UserOutlined />, label: 'Quản lý tài khoản' },
      { key: 'audit-logs', icon: <DatabaseOutlined />, label: 'Nhật ký thao tác' },
      ...(can('settings.manage') ? [{ key: 'settings', icon: <SettingOutlined />, label: 'Cấu hình hệ thống' }] : []),
    ] },
  ];

  const menuItems = groups.flatMap(group => {
    const children = group.items.filter(item => canOpenTab(user, item.key, can, branchId))
      .map(item => ({ ...item, icon: <span aria-hidden="true">{item.icon}</span> }));
    return children.length ? [{ type: 'group' as const, key: group.label, label: group.label, children }] : [];
  });
  const menu = <Menu aria-label="Danh mục chức năng" className="tms-sidebar-menu" mode="inline"
    selectedKeys={[currentTab]} onClick={({ key }) => onSelectTab(key)} items={menuItems} />;
  if (!screens.lg) return <Drawer title="Danh mục chức năng" placement="left" width={288} open={mobileOpen}
    onClose={onCloseMenu} destroyOnHidden styles={{ body: { padding: 8 } }}>{menu}</Drawer>;
  return (
    <Sider
      className="tms-sidebar"
      width={240}
      style={{
        background: '#ffffff',
        borderRight: '1px solid #e2e8f0',
        minHeight: 'calc(100vh - 64px)',
      }}
    >
      <div className="tms-sidebar-inner">
        <div className="tms-sidebar-label">Danh mục chức năng</div>
        {menu}
      </div>
    </Sider>
  );
};

export default Sidebar;
