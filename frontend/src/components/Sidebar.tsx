import { canOpenTab, isCompanyAdmin } from '../utils/navigationAccess';

import React, { useState } from 'react';
import { Button, Drawer, Grid, Layout, Menu, Tooltip } from 'antd';
import {
  CarOutlined,
  BankOutlined,
  CheckCircleOutlined,
  CompassOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  InboxOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  SendOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  UserOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import { useAuth } from '../context/AuthContext';

const { Sider } = Layout;

interface SidebarProps {
  currentTab: string;
  onSelectTab: (key: string) => void;
  mobileOpen: boolean;
  onCloseMenu: () => void;
}

const Sidebar: React.FC<SidebarProps> = ({ currentTab, onSelectTab, mobileOpen, onCloseMenu }) => {
  const { can, user, branchId } = useAuth();
  const screens = Grid.useBreakpoint();
  const [collapsed, setCollapsed] = useState(false);
  const desktopCollapsed = Boolean(screens.lg && collapsed);
  const toggleLabel = collapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên';
  const approvalDesk = can('trips.approve') && !can('trips.plan');
  const warehouseOperations = can('warehouses.receive') || can('warehouses.release');
  const groups = isCompanyAdmin(user) ? [
    { label: 'Tổng quan & giám sát', items: [
      { key: 'dashboard', icon: <DashboardOutlined />, label: 'Tổng quan công ty' },
      { key: 'orders', icon: <InboxOutlined />, label: 'Tra cứu đơn vận tải' },
      { key: 'trips', icon: <CarOutlined />, label: 'Giám sát chuyến' },
    ] },
    { label: 'Tối ưu và mô phỏng', items: [
      { key: 'dispatch-auto', icon: <ThunderboltOutlined />, label: 'Điều phối tự động' },
    ] },
    { label: 'Danh mục & mạng lưới', items: [
      { key: 'branches', icon: <BankOutlined />, label: 'Quản lý chi nhánh' },
      { key: 'warehouses', icon: <DatabaseOutlined />, label: 'Kho và tuyến phục vụ' },
      { key: 'fleet', icon: <CarOutlined />, label: 'Xe và tài xế' },
      { key: 'customers', icon: <UserOutlined />, label: 'Khách hàng vận tải' },
    ] },
    { label: 'Quản trị hệ thống', items: [
      { key: 'accounts', icon: <UserOutlined />, label: 'Quản lý tài khoản' },
      { key: 'driver-payroll', icon: <WalletOutlined />, label: 'Bảng lương tài xế' },
      { key: 'settings', icon: <SettingOutlined />, label: can('settings.manage') ? 'Cấu hình hệ thống' : 'Cấu hình áp dụng' },
      { key: 'audit-logs', icon: <DatabaseOutlined />, label: 'Nhật ký thao tác' },
    ] },
  ] : [
    { label: 'Vận hành', items: [
      { key: 'dashboard', icon: <DashboardOutlined />, label: 'Tổng quan vận hành' },
      { key: 'hub-orders', icon: <InboxOutlined />, label: 'Yêu cầu liên kho' },
      { key: 'dispatch-manual', icon: approvalDesk ? <CheckCircleOutlined /> : <CompassOutlined />, label: approvalDesk ? 'Duyệt kế hoạch' : 'Lập kế hoạch' },
      { key: 'dispatch-auto', icon: <ThunderboltOutlined />, label: 'Điều phối tự động' },
      { key: 'dispatch-publish', icon: <SendOutlined />, label: 'Phát hành chuyến' },
      { key: 'trips', icon: <CarOutlined />, label: 'Giám sát chuyến' },
      { key: 'actual-costs', icon: <WalletOutlined />, label: 'Chi phí thực tế' },
      { key: 'driver-payroll', icon: <WalletOutlined />, label: 'Bảng lương tài xế' },
      ...(warehouseOperations ? [{ key: 'warehouses', icon: <DatabaseOutlined />, label: 'Kho & giao nhận kiện' }] : []),
    ] },
    { label: 'Tra cứu', items: [
      ...(!warehouseOperations ? [{ key: 'warehouses', icon: <DatabaseOutlined />, label: 'Tra cứu kho' }] : []),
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
      .map(item => ({ ...item, title: item.label, 'aria-label': item.label,
        icon: React.cloneElement(item.icon, { 'aria-hidden': true }) }));
    return children.length ? [{ type: 'group' as const, key: group.label, label: group.label, children }] : [];
  });
  const menu = <Menu id="tms-navigation" aria-label="Danh mục chức năng" className="tms-sidebar-menu" mode="inline" inlineCollapsed={desktopCollapsed}
    selectedKeys={[currentTab]} onClick={({ key }) => onSelectTab(key)} items={menuItems} />;
  if (!screens.lg) return <Drawer title="Danh mục chức năng" placement="left" width={288} open={mobileOpen}
    onClose={onCloseMenu} destroyOnHidden styles={{ body: { padding: 8 } }}>{menu}</Drawer>;
  return (
    <Sider
      className="tms-sidebar"
      width={240}
      collapsedWidth={64}
      collapsed={collapsed}
      trigger={null}
    >
      <div className="tms-sidebar-inner">
        <div className="tms-sidebar-heading">
          {!collapsed && <span className="tms-sidebar-label">Danh mục chức năng</span>}
          <Tooltip title={toggleLabel} placement="right">
            <Button type="text" className="tms-sidebar-toggle" aria-label={toggleLabel}
              aria-expanded={!collapsed} aria-controls="tms-navigation"
              icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              onClick={() => setCollapsed(value => !value)} />
          </Tooltip>
        </div>
        {menu}
      </div>
    </Sider>
  );
};

export default Sidebar;
