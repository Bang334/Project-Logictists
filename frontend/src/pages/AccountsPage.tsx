import { useEffect, useRef, useState } from 'react';
import { Alert, App, Button, Form, Input, Modal, Popconfirm, Select, Space, Table, Tag, Tooltip, Typography } from 'antd';
import { EditOutlined, LockOutlined, UnlockOutlined } from '@ant-design/icons';
import axios from 'axios';
import { accountsApi, apiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { Account, AccountDetail, AccountList, AccountQuery, canManageAccounts, CreateAccount, branchRoleLabels, isBranchAccountRole, roleLabel } from '../types/accounts';
import WarehouseSelect from '../components/WarehouseSelect';
import EmployeeProfileSelect from '../components/EmployeeProfileSelect';

const webRoles = Object.entries(branchRoleLabels).map(([value, label]) => ({ value, label }));

type FormValues = CreateAccount & { confirmPassword: string };
type EditValues = { fullName: string; branchIds: string[]; roleCode?: keyof typeof branchRoleLabels; locationId?: string };

function editValues(account: AccountDetail): EditValues {
  const scope = account.roleScopes.find(item => isBranchAccountRole(item.role.code));
  const code = scope?.role.code;
  const branchIds = scope?.branch ? [scope.branch.id] : [...new Set(account.scopeHistory.flatMap(
    item => item.active && item.branch?.active ? [item.branch.id] : [],
  ))];
  return {
    fullName: account.fullName,
    roleCode: code && isBranchAccountRole(code) ? code : undefined,
    locationId: scope?.locationId ?? undefined,
    branchIds: branchIds.length === 1 ? branchIds : [],
  };
}

function canLockAccount(account: Account): boolean {
  return account.lockable ?? (account.role !== 'ADMIN' && !account.roleScopes.some(scope => scope.role.code === 'ADMIN'));
}

export default function AccountsPage() {
  const { user } = useAuth();
  const { message } = App.useApp();
  const [query, setQuery] = useState<AccountQuery>({ page: 1, pageSize: 20 });
  const [data, setData] = useState<AccountList>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string>();
  const [locking, setLocking] = useState<string>();
  const savingRef = useRef(false);
  const createKey = useRef(crypto.randomUUID());
  const lockingRef = useRef(false);
  const mounted = useRef(true);
  const [form] = Form.useForm<FormValues>();
  const [editing, setEditing] = useState<AccountDetail>();
  const canEditTarget = !!editing && editing.id !== user?.id && ['DISPATCHER', 'STAFF'].includes(editing.role) && !editing.scopeHistory.some(scope => scope.role.code === 'ADMIN') && canManageAccounts(user, 'users.create');
  const [editForm] = Form.useForm<EditValues>();
  const createBranches: string[] | undefined = Form.useWatch('branchIds', form);
  const editBranches: string[] | undefined = Form.useWatch('branchIds', editForm);
  const editRole: string | undefined = Form.useWatch('roleCode', editForm);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('account');
    let live = true;
    if (id) void accountsApi.detail(id).then(fresh => {
      if (!live) return;
      setEditing(fresh); editForm.setFieldsValue(editValues(fresh));
    }).catch(e => { if (live) setError(apiErrorMessage(e)); });
    return () => { live = false; };
  }, [editForm]);
  const openEdit = async (account: Account) => {
    try { const fresh = await accountsApi.detail(account.id); setEditing(fresh); setFormError(undefined); editForm.setFieldsValue(editValues(fresh)); }
    catch (e) { setError(apiErrorMessage(e)); }
  };
  const edit = async (values: EditValues) => {
    if (!editing || !canEditTarget || savingRef.current) return;
    savingRef.current = true; setSaving(true); setFormError(undefined);
    try {
      await accountsApi.update(editing.id, { fullName: values.fullName, expectedUpdatedAt: editing.updatedAt, branchIds: values.branchIds, roleCode: values.roleCode, ...(values.roleCode === 'WAREHOUSE_OPERATOR' ? { locationId: values.locationId } : {}) });
      setEditing(undefined); setRevision(v => v + 1);
    } catch (e) { setFormError(apiErrorMessage(e)); }
    finally { savingRef.current = false; setSaving(false); }
  };
  const unlock = async (account: Account) => {
    if (lockingRef.current) return; lockingRef.current = true; setLocking(account.id);
    try { await accountsApi.unlock(account.id, account.updatedAt); setRevision(v => v + 1); }
    catch (e) { setError(apiErrorMessage(e)); }
    finally { lockingRef.current = false; setLocking(undefined); }
  };
  const roleCode = Form.useWatch('roleCode', form);
  const branchOptions = user?.branches.map(b => ({ value: b.id, label: `${b.code} — ${b.name}` })) ?? [];
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let current = true;
    setLoading(true); setError(undefined); setData(undefined);
    accountsApi.list(query).then(result => { if (current) setData(result); }).catch(e => {
      if (current && !axios.isCancel(e)) setError(apiErrorMessage(e));
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [query, revision]);

  const create = async (values: FormValues) => {
    if (savingRef.current) return;
    savingRef.current = true; setSaving(true); setFormError(undefined);
    try {
      await accountsApi.create({ username: values.username.trim(), fullName: values.fullName.trim(), password: values.password, roleCode: values.roleCode, branchIds: values.branchIds, employeeId: values.employeeId, ...(values.roleCode === 'WAREHOUSE_OPERATOR' ? { locationId: values.locationId } : {}) }, createKey.current);
      if (!mounted.current) return;
      setOpen(false); form.resetFields(); setQuery(q => ({ ...q, page: 1 }));
      void message.success('Đã tạo tài khoản');
    } catch (e) {
      if (!mounted.current || axios.isCancel(e)) return;
      setFormError(apiErrorMessage(e));
      if (axios.isAxiosError(e)) {
        const field: unknown = e.response?.data?.field;
        if (field === 'username' || field === 'fullName' || field === 'password' || field === 'roleCode' || field === 'branchIds' || field === 'employeeId') form.setFields([{ name: field, errors: [apiErrorMessage(e)] }]);
      }
    } finally { savingRef.current = false; if (mounted.current) setSaving(false); }
  };
  const lock = async (account: Account) => {
    if (lockingRef.current) return;
    lockingRef.current = true; setLocking(account.id); setError(undefined);
    try {
      await accountsApi.lock(account.id, account.updatedAt);
      if (!mounted.current) return;
      setRevision(r => r + 1); void message.success('Đã khóa tài khoản và thu hồi các phiên');
    } catch (e) { if (mounted.current && !axios.isCancel(e)) setError(apiErrorMessage(e)); }
    finally { lockingRef.current = false; if (mounted.current) setLocking(undefined); }
  };

  return <section style={{ padding: 24 }}>
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 16, marginBottom: 16 }}>
      <Typography.Title level={2} style={{ margin: 0 }}>Quản lý tài khoản</Typography.Title>
      {canManageAccounts(user, 'users.create') && <Button type="primary" style={{ marginLeft: 'auto' }} onClick={() => { setFormError(undefined); setOpen(true); }}>Tạo tài khoản</Button>}
    </div>
    <Space wrap style={{ marginBottom: 16 }}>
      <Input.Search aria-label="Tìm tài khoản" placeholder="Username hoặc họ tên" allowClear maxLength={100} onSearch={search => setQuery(q => ({ ...q, search: search.trim() || undefined, page: 1 }))} style={{ width: 260 }} />
      <Select aria-label="Lọc trạng thái" placeholder="Tất cả trạng thái" allowClear style={{ width: 190 }} options={[{ value: 'active', label: 'Đang hoạt động' }, { value: 'locked', label: 'Đã khóa' }]} onChange={(status: AccountQuery['status']) => setQuery(q => ({ ...q, status, page: 1 }))} />
      <Select aria-label="Lọc chi nhánh" placeholder="Tất cả chi nhánh" allowClear showSearch optionFilterProp="label" style={{ width: 300 }} options={branchOptions} onChange={(branchId: string | undefined) => setQuery(q => ({ ...q, branchId, page: 1 }))} />
      <Button onClick={() => setRevision(r => r + 1)} loading={loading}>Tải lại</Button>
    </Space>
    {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} action={<Button onClick={() => setRevision(r => r + 1)}>Thử lại</Button>} />}
    <Table<Account> rowKey="id" size="middle" tableLayout="fixed" dataSource={data?.items ?? []} loading={loading} scroll={{ x: 1080 }}
      locale={{ emptyText: error ? 'Chưa tải được danh sách tài khoản' : 'Không có tài khoản phù hợp' }}
      pagination={{ current: query.page, pageSize: query.pageSize, total: data?.total ?? 0, showSizeChanger: true, pageSizeOptions: [10, 20, 50, 100], onChange: (page, pageSize) => setQuery(q => ({ ...q, page, pageSize })) }}
      columns={[
        { title: 'Username', dataIndex: 'username', width: 205, ellipsis: true },
        { title: 'Họ tên', dataIndex: 'fullName', onCell: () => ({ style: { overflowWrap: 'anywhere' } }) },
        { title: 'Vai trò', width: 130, render: (_, a) => [...new Set(a.roleScopes.map(s => roleLabel(s.role.code)))].join(', ') ||
          (a.role === 'CUSTOMER' || a.role === 'DRIVER' ? roleLabel(a.role) : 'Chưa có vai trò hoạt động') },
        { title: 'Chi nhánh', width: 192, render: (_, a) => a.roleScopes.some(s => s.scopeType === 'COMPANY') ? 'Toàn công ty' : [...new Set(a.roleScopes.flatMap(s => s.branch ? [s.branch.name] : []))].join(', ') || 'Chưa có phạm vi' },
        { title: 'Trạng thái', width: 150, render: (_, a) => {
          const enabled = a.active && (a.roleScopes.length > 0 || a.role === 'CUSTOMER');
          return <Tag style={{ whiteSpace: 'normal', marginInlineEnd: 0 }} color={enabled ? 'green' : 'default'}>{!a.active ? 'Đã khóa' : enabled ? 'Đang hoạt động' : 'Chưa có quyền đăng nhập'}</Tag>;
        } },
        { title: 'Ngày tạo', width: 125, render: (_, a) => new Date(a.createdAt).toLocaleString('vi-VN') },
        { title: 'Thao tác', width: 106, fixed: 'right', render: (_, a) => <Space size={6}>
          <Tooltip title="Chi tiết / sửa"><Button size="small" aria-label="Chi tiết / sửa" icon={<EditOutlined />} onClick={() => void openEdit(a)} /></Tooltip>
          {!a.active && (a.roleScopes.length > 0 || a.role === 'CUSTOMER') && a.id !== user?.id && canLockAccount(a) && canManageAccounts(user, 'users.lock') && <Popconfirm title="Mở khóa tài khoản?" description="Người dùng phải đăng nhập lại." onConfirm={() => unlock(a)}>
            <Button size="small" aria-label="Mở khóa" title="Mở khóa tài khoản" icon={<UnlockOutlined />} disabled={!!locking} loading={locking === a.id} />
          </Popconfirm>}
          {a.active && a.id !== user?.id && canLockAccount(a) && canManageAccounts(user, 'users.lock') && <Popconfirm title={`Khóa tài khoản ${a.username}?`} description="Mọi phiên đang hoạt động sẽ bị thu hồi." okText="Xác nhận khóa" cancelText="Hủy" onConfirm={() => lock(a)}>
            <Button size="small" danger aria-label="Khóa" title="Khóa tài khoản" icon={<LockOutlined />} disabled={!!locking} loading={locking === a.id} />
          </Popconfirm>}
        </Space> },
      ]} />
    <Modal title="Tạo tài khoản" open={open} destroyOnClose maskClosable={!saving} closable={!saving} onCancel={() => { if (!saving) { setOpen(false); form.resetFields(); } }} footer={null}>
      {formError && <Alert type="error" showIcon message={formError} style={{ marginBottom: 16 }} />}
      <Form form={form} layout="vertical" onFinish={create} onValuesChange={changed => {
        createKey.current = crypto.randomUUID();
        if ('roleCode' in changed || 'branchIds' in changed) {
          if (form.getFieldValue('employeeId')) form.setFieldValue('fullName', undefined);
          form.setFieldsValue({ employeeId: undefined, locationId: undefined, ...('roleCode' in changed ? { branchIds: [] } : {}) });
        }
      }} disabled={saving} requiredMark>
        <Form.Item name="username" label="Username" rules={[{ required: true, whitespace: true, message: 'Nhập username' }, { max: 100, message: 'Username tối đa 100 ký tự' }]}><Input autoComplete="off" /></Form.Item>
        <Form.Item name="roleCode" label="Vai trò" rules={[{ required: true, message: 'Chọn vai trò' }]}><Select virtual={false} options={webRoles} placeholder="Chọn vai trò" /></Form.Item>
        <Form.Item name="branchIds" label="Chi nhánh được cấp" rules={[{ required: true, type: 'array', min: 1, message: 'Chọn ít nhất một chi nhánh' }]}><Select maxCount={1} mode="multiple" options={branchOptions} optionFilterProp="label" placeholder="Chọn một chi nhánh" /></Form.Item>
        {createBranches?.[0] && <Form.Item name="employeeId" label="Hồ sơ nhân viên (không bắt buộc)" preserve={false}>
          <EmployeeProfileSelect key={createBranches[0]} branchId={createBranches[0]} onProfile={profile => form.setFieldValue('fullName', profile.fullName)} />
        </Form.Item>}
        {roleCode === 'WAREHOUSE_OPERATOR' && <Form.Item name="locationId" label="Kho được cấp" rules={[{ required: true, message: 'Chọn kho thuộc chi nhánh' }]}><WarehouseSelect label="Kho được cấp" branchId={createBranches?.[0]} disabled={!createBranches?.length} /></Form.Item>}
        <Form.Item name="fullName" label="Họ tên" rules={[{ required: true, whitespace: true, message: 'Nhập họ tên' }, { max: 200, message: 'Họ tên tối đa 200 ký tự' }]}><Input autoComplete="off" /></Form.Item>
        <Form.Item name="password" label="Mật khẩu" rules={[{ required: true, message: 'Nhập mật khẩu' }, { validator: (_, value: unknown) => typeof value === 'string' && new TextEncoder().encode(value).length >= 12 && new TextEncoder().encode(value).length <= 72 ? Promise.resolve() : Promise.reject(new Error('Mật khẩu phải có từ 12 đến 72 byte UTF-8')) }]}><Input.Password autoComplete="new-password" /></Form.Item>
        <Form.Item name="confirmPassword" label="Xác nhận mật khẩu" dependencies={['password']} rules={[{ required: true, message: 'Xác nhận mật khẩu' }, { validator: (_, value: unknown) => value === form.getFieldValue('password') ? Promise.resolve() : Promise.reject(new Error('Mật khẩu xác nhận không khớp')) }]}><Input.Password autoComplete="new-password" /></Form.Item>
        <Button type="primary" htmlType="submit" loading={saving}>Lưu tài khoản</Button>
      </Form>
    </Modal>
    <Modal title="Chi tiết và phạm vi tài khoản" open={!!editing} footer={null} closable={!saving} maskClosable={!saving} onCancel={() => { if (!saving) setEditing(undefined); }}>
      <Typography.Paragraph>{editing?.username} — {editing?.roleScopes.map(scope => scope.role.code).filter((value, index, values) => values.indexOf(value) === index).join(', ')}</Typography.Paragraph>
      {editing?.employee && <Typography.Paragraph>Hồ sơ nhân viên · {editing.employee.employeeCode} — {editing.employee.fullName}</Typography.Paragraph>}
      {canEditTarget && <Alert type="warning" message="Lưu thay đổi sẽ thu hồi phiên hiện tại của tài khoản." />}
      {editing?.scopeHistory.map((scope, index) => <div key={index}>{roleLabel(scope.role.code)} — {scope.branch?.name ?? 'Toàn công ty'} <Tag>{!scope.active ? 'Đã thu hồi' : !scope.role.active || (scope.role.code !== 'ADMIN' && !isBranchAccountRole(scope.role.code)) ? 'Vai trò đã ngừng' : editing.roleScopes.some(current => current.role.code === scope.role.code && current.branch?.id === scope.branch?.id && current.locationId === scope.locationId) ? 'Đang được cấp' : 'Phạm vi đã ngừng'}</Tag></div>)}
      {formError && <Alert type="error" message={formError} />}
      <Form form={editForm} layout="vertical" onFinish={edit} onValuesChange={changed => { if ('roleCode' in changed || 'branchIds' in changed) editForm.setFieldValue('locationId', undefined); }} disabled={saving || !canEditTarget}>
        <Form.Item name="fullName" label="Tên hiển thị" rules={[{ required: true, whitespace: true }, { max: 200 }]}><Input /></Form.Item>
        {editing && editing.role !== 'DRIVER' && <Form.Item name="roleCode" label="Vai trò quản lý" rules={[{ required: true }]}><Select virtual={false} options={webRoles} /></Form.Item>}
        {editing && editing.role !== 'DRIVER' && <Form.Item name="branchIds" label="Phạm vi chi nhánh" rules={[{ required: true, type: 'array', min: 1 }]}><Select maxCount={1} mode="multiple" options={[...branchOptions, ...editing.scopeHistory.flatMap(scope => scope.active && scope.branch && !scope.branch.active ? [{ value: scope.branch.id, label: `${scope.branch.name} (đã ngừng)`, disabled: true }] : [])]} /></Form.Item>}
        {editRole === 'WAREHOUSE_OPERATOR' && <Form.Item name="locationId" label="Kho được cấp" rules={[{ required: true, message: 'Chọn kho được cấp' }]}><WarehouseSelect label="Kho được cấp khi sửa" branchId={editBranches?.[0]} disabled={!editBranches?.length} selectedLabel={editing?.roleScopes.find(s => s.scopeType === 'LOCATION')?.location?.name} /></Form.Item>}
        {canEditTarget && <Button type="primary" htmlType="submit" loading={saving}>Xác nhận lưu thay đổi</Button>}
      </Form>
    </Modal>
  </section>;
}
