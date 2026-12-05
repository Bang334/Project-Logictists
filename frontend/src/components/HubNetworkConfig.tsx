import { useCallback, useState } from 'react';
import { Alert, Button, Form, Input, Modal, Select, Space, Table, Tag, Typography } from 'antd';
import { hubApi } from '../api/hub';
import type { HubNetworkBranch, Warehouse } from '../types/hub';
import { useHubMutation, useHubResource } from '../utils/useHubResource';

export default function HubNetworkConfig() {
  const [page, setPage] = useState(1), [warehousePage, setWarehousePage] = useState(1);
  const [branch, setBranch] = useState<HubNetworkBranch>(), [warehouse, setWarehouse] = useState<Warehouse>();
  const loadRegions = useCallback(() => hubApi.regions(), []), loadBranches = useCallback(() => hubApi.networkBranches(page), [page]);
  const loadWarehouses = useCallback(() => hubApi.warehouses(warehousePage), [warehousePage]);
  const regions = useHubResource(loadRegions), branches = useHubResource(loadBranches), warehouses = useHubResource(loadWarehouses), mutation = useHubMutation();
  const [regionForm] = Form.useForm<{ regionId: string }>(), [provinceForm] = Form.useForm<{ provinceCode: string }>();
  const reload = () => { regions.reload(); branches.reload(); warehouses.reload(); };
  return <>
    <Alert type="info" showIcon message="Miền hiện được gán cho chi nhánh quản lý. Mã tỉnh của kho dùng quy ước nội bộ; không tự suy miền từ địa chỉ hoặc thay đổi chi nhánh quản lý kho." />
    <Typography.Paragraph>Chỉ cập nhật thông tin phân nhóm. Không di chuyển hàng, thay tọa độ hay sửa lịch sử đơn/chuyến. Sau thay đổi từ người khác, bấm tải lại để lấy cấu hình mới.</Typography.Paragraph>
    <Button onClick={reload} loading={regions.loading || branches.loading || warehouses.loading}>Tải lại cấu hình mạng</Button>
    {(regions.error || branches.error || warehouses.error || mutation.error) && <Alert type="error" showIcon message={regions.error || branches.error || warehouses.error || mutation.error} />}
    <Typography.Title level={4}>Miền của chi nhánh</Typography.Title>
    <Table<HubNetworkBranch> rowKey="id" loading={branches.loading} dataSource={branches.data?.items ?? []} scroll={{ x: 800 }} pagination={{ current: page, pageSize: 25, total: branches.data?.total ?? 0, onChange: setPage }} columns={[
      { title: 'Chi nhánh', render: (_, b) => `${b.code} — ${b.name}` },
      { title: 'Miền quản lý', render: (_, b) => regions.data?.find(r => r.id === b.regionId)?.name ?? <Tag color="warning">Chưa gán / miền không khả dụng</Tag> },
      { title: 'Kho hoạt động', dataIndex: 'warehouseCount' },
      { title: 'Cấu hình', render: (_, b) => <Button disabled={!b.active || !regions.data?.some(r => r.active) || mutation.saving} onClick={() => { regionForm.resetFields(); regionForm.setFieldsValue({ regionId: b.regionId ?? undefined }); mutation.clearError(); setBranch(b); }}>Gán miền</Button> },
    ]} />
    <Typography.Title level={4}>Mã tỉnh của kho trong phạm vi đang chọn</Typography.Title>
    <Table<Warehouse> rowKey="id" loading={warehouses.loading} dataSource={warehouses.data?.items ?? []} scroll={{ x: 700 }} pagination={{ current: warehousePage, pageSize: 25, total: warehouses.data?.total ?? 0, onChange: setWarehousePage }} columns={[
      { title: 'Mã kho', dataIndex: 'code' }, { title: 'Tên kho', dataIndex: 'name' }, { title: 'Mã tỉnh', render: (_, w) => w.provinceCode || <Tag color="warning">Chưa khai báo</Tag> },
      { title: 'Cấu hình', render: (_, w) => <Space><Button disabled={w.active === false || !w.updatedAt || mutation.saving} onClick={() => { provinceForm.resetFields(); provinceForm.setFieldsValue({ provinceCode: w.provinceCode ?? '' }); mutation.clearError(); setWarehouse(w); }}>Sửa mã tỉnh</Button>{!w.updatedAt && <Typography.Text type="secondary">Thiếu phiên bản cập nhật</Typography.Text>}</Space> },
    ]} />
    <Modal title={branch ? `Gán miền — ${branch.code}` : 'Gán miền'} open={!!branch} footer={null} maskClosable={false} closable={!mutation.saving} onCancel={() => { if (!mutation.saving) setBranch(undefined); }}>
      {mutation.error && <Alert type="error" message={mutation.error} />}<Form form={regionForm} layout="vertical" disabled={mutation.saving} onFinish={async v => {
        if (!branch) return;
        const body = { regionId: v.regionId, expectedUpdatedAt: branch.updatedAt };
        const result = await mutation.run('branch-region', { id: branch.id, ...body }, key => hubApi.setBranchRegion(branch.id, body, key));
        if (result.ok) { setBranch(undefined); reload(); }
      }}><Form.Item name="regionId" label="Miền quản lý" rules={[{ required: true }]}><Select aria-label="Miền quản lý của chi nhánh" options={regions.data?.map(r => ({ value: r.id, label: r.name, disabled: !r.active }))} /></Form.Item><Button htmlType="submit" type="primary" loading={mutation.saving}>Lưu miền chi nhánh</Button></Form>
    </Modal>
    <Modal title={warehouse ? `Mã tỉnh — ${warehouse.code}` : 'Mã tỉnh'} open={!!warehouse} footer={null} maskClosable={false} closable={!mutation.saving} onCancel={() => { if (!mutation.saving) setWarehouse(undefined); }}>
      {mutation.error && <Alert type="error" message={mutation.error} />}<Form form={provinceForm} layout="vertical" disabled={mutation.saving} onFinish={async v => {
        if (!warehouse?.updatedAt) return;
        const body = { provinceCode: v.provinceCode.trim(), expectedUpdatedAt: warehouse.updatedAt };
        const result = await mutation.run('warehouse-province', { id: warehouse.id, ...body }, key => hubApi.setWarehouseProvince(warehouse.id, body, key));
        if (result.ok) { setWarehouse(undefined); reload(); }
      }}><Form.Item name="provinceCode" label="Mã tỉnh theo quy ước dữ liệu" rules={[{ required: true, whitespace: true, max: 20 }]}><Input maxLength={20} /></Form.Item><Button htmlType="submit" type="primary" loading={mutation.saving}>Lưu mã tỉnh kho</Button></Form>
    </Modal>
  </>;
}
