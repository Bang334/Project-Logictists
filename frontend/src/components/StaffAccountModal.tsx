import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Form, Input, Modal, Radio, Select, Switch, Typography } from 'antd';
import { apiClient, apiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { branchRoleLabels } from '../types/accounts';
import { useHubResource } from '../utils/useHubResource';
import AssignedWarehouseSelect from './AssignedWarehouseSelect';

const roles = { ...branchRoleLabels, DRIVER: 'Tài xế' };
type Role = keyof typeof roles;
type Profile = {
  id: string;
  fullName: string;
  employeeCode: string;
  version: number;
  branchId: string;
  driverId: string | null;
  hasPhone: boolean;
  hasCitizenId: boolean;
};
type Values = {
  roleCode: Role;
  mode: 'new' | 'existing';
  branchId: string;
  locationId?: string;
  fullName: string;
  employeeId?: string;
  phone?: string;
  citizenId?: string;
  licenseClass?: string;
  licenseNumber?: string;
  licenseExpiry?: string;
  custom?: boolean;
  password?: string;
  confirm?: string;
};
const required = { required: true, message: 'Vui lòng điền thông tin này' };
const invalid = 'Dữ liệu tài khoản không hợp lệ.';
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object';
}
function validProfile(v: unknown): v is Profile {
  return (
    record(v) &&
    typeof v.id === 'string' &&
    typeof v.fullName === 'string' &&
    typeof v.employeeCode === 'string' &&
    typeof v.branchId === 'string' &&
    typeof v.version === 'number' &&
    (v.driverId === null || typeof v.driverId === 'string') &&
    typeof v.hasPhone === 'boolean' &&
    typeof v.hasCitizenId === 'boolean'
  );
}
function useDelayed(value: string) {
  const [delayed, set] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => set(value), 250);
    return () => clearTimeout(timer);
  }, [value]);
  return delayed;
}
function useProfileOptions(roleCode: Role | undefined, branchId: string | undefined, search: string) {
  const [rows, setRows] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const next = useRef<(() => Promise<void>) | undefined>(undefined);

  useEffect(() => {
    setRows([]);
    setError('');
    setLoading(!!roleCode);
    if (!roleCode) return;

    const controller = new AbortController();
    const { signal } = controller;
    let page = 1;
    const loaded = new Map<string, Profile>();
    async function load() {
      next.current = undefined;
      setLoading(true);
      setError('');
      try {
        const { data } = await apiClient.get<unknown>('/users/staff/profiles', {
          params: { roleCode, branchId, search, page },
          signal,
        });
        if (signal.aborted) return;
        if (!record(data) || !Array.isArray(data.items) || !data.items.every(validProfile) || typeof data.more !== 'boolean')
          throw Error(invalid);
        for (const item of data.items) loaded.set(item.id, item);
        setRows([...loaded.values()]);
        if (data.more) {
          page++;
          next.current = load;
        }
      } catch (e) {
        if (!signal.aborted) {
          setError(apiErrorMessage(e));
          next.current = load;
        }
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    const timer = window.setTimeout(() => void load(), search ? 250 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
      next.current = undefined;
    };
  }, [roleCode, branchId, search]);
  return { rows, loading, error, loadMore: () => void next.current?.() };
}

export default function StaffAccountModal({
  close,
  created,
}: {
  close: () => void;
  created: (username: string) => void;
}) {
  const { user } = useAuth();
  const [form] = Form.useForm<Values>();
  const [profile, select] = useState<Profile>();
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const busy = useRef(false),
    key = useRef(crypto.randomUUID());
  const roleCode = Form.useWatch('roleCode', form) as Role | undefined;
  const mode = Form.useWatch('mode', form);
  const existing = mode === 'existing';
  const branchId = Form.useWatch('branchId', form);
  const locationId = Form.useWatch('locationId', form);
  const name = (Form.useWatch('fullName', form) ?? '').trim();
  const custom = Form.useWatch('custom', form);
  const fullName = useDelayed(name);
  const warehouse = roleCode === 'WAREHOUSE_OPERATOR';
  const newDriver = roleCode === 'DRIVER' && !profile?.driverId;
  const branches = user?.branches ?? [];
  const profiles = useProfileOptions(existing ? roleCode : undefined, branchId, search.trim());
  const preview = useHubResource(
    useCallback(async () => {
      if (!roleCode || !branchId || !fullName || (warehouse && !locationId) || (existing && !profile)) return;
      const { data } = await apiClient.post<unknown>('/users/staff/preview', {
        roleCode,
        branchId,
        fullName,
        locationId: warehouse ? locationId : undefined,
      });
      if (!record(data) || typeof data.username !== 'string' || typeof data.hasDefault !== 'boolean')
        throw Error(invalid);
      return { username: data.username, hasDefault: data.hasDefault };
    }, [roleCode, branchId, fullName, warehouse, locationId, existing, profile]),
  );
  const { rows } = profiles;
  const options = profile && !search && !rows.some((r) => r.id === profile.id) ? [profile, ...rows] : rows;
  const ownPassword = custom || preview.data?.hasDefault === false;
  const submit = async (v: Values) => {
    if (busy.current || !preview.data || name !== fullName || (existing && !profile)) return;
    busy.current = true;
    setSaving(true);
    setError('');
    try {
      const { data } = await apiClient.post<unknown>(
        '/users/staff',
        {
          mode,
          roleCode,
          branchId,
          fullName,
          locationId: warehouse ? locationId : undefined,
          employeeId: profile?.id,
          employeeVersion: profile?.version,
          driverId: profile?.driverId ?? undefined,
          ...(newDriver
            ? {
                phone: v.phone,
                citizenId: v.citizenId,
                licenseNumber: v.licenseNumber,
                licenseClass: v.licenseClass,
                licenseExpiry: v.licenseExpiry,
              }
            : {}),
          password: ownPassword ? v.password : undefined,
        },
        { headers: { 'Idempotency-Key': key.current }, timeout: 20000 },
      );
      if (!record(data) || typeof data.username !== 'string' || typeof data.employeeId !== 'string')
        throw Error(invalid);
      created(data.username);
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  function resetSearch() {
    setSearch('');
  }
  return (
    <Modal
      title="Tạo tài khoản"
      open
      footer={null}
      width={600}
      maskClosable={!saving}
      closable={!saving}
      onCancel={() => {
        if (!busy.current) close();
      }}
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={{ mode: 'existing' }}
        disabled={saving}
        onFinish={submit}
        onValuesChange={(changed) => {
          key.current = crypto.randomUUID();
          setError('');
          if ('mode' in changed || 'roleCode' in changed) {
            select(undefined);
            resetSearch();
            form.setFieldsValue({
              employeeId: undefined,
              fullName: '',
              branchId: undefined,
              locationId: undefined,
              phone: undefined,
              citizenId: undefined,
              licenseNumber: undefined,
              licenseClass: undefined,
              licenseExpiry: undefined,
            });
          }
          if ('branchId' in changed) {
            resetSearch();
            form.setFieldValue('locationId', undefined);
          }
        }}
      >
        <Form.Item name="roleCode" label="Vai trò" rules={[required]}>
          <Select
            virtual={false}
            placeholder="Chọn vai trò"
            options={Object.entries(roles).map(([value, label]) => ({ value, label }))}
          />
        </Form.Item>
        <Form.Item name="mode">
          <Radio.Group
            optionType="button"
            buttonStyle="solid"
            options={[
              { value: 'existing', label: 'Hồ sơ có sẵn' },
              { value: 'new', label: 'Tạo hồ sơ mới' },
            ]}
          />
        </Form.Item>
        {existing && (
          <Form.Item
            label="Hồ sơ nhân viên"
            required
            extra={
              roleCode && !profile && !profiles.loading && !profiles.error && rows.length === 0
                ? 'Không tìm thấy hồ sơ phù hợp. Bạn có thể tạo hồ sơ mới.'
                : undefined
            }
          >
            <Form.Item name="employeeId" noStyle preserve={false} rules={[required]}>
              <Select
                aria-label="Hồ sơ nhân viên"
                showSearch
                allowClear
                filterOption={false}
                disabled={!roleCode || saving}
                loading={profiles.loading}
                placeholder="Tìm theo tên hoặc mã nhân viên"
                onSearch={setSearch}
                onDropdownVisibleChange={(visible) => { if (!visible) resetSearch(); }}
                onPopupScroll={({ currentTarget }) => {
                  const { scrollTop, scrollHeight, clientHeight } = currentTarget;
                  if (!profiles.error && scrollHeight - scrollTop - clientHeight <= 80) profiles.loadMore();
                }}
                options={options.map((r) => ({
                  value: r.id,
                  label:
                    r.fullName +
                    ' · ' +
                    r.employeeCode +
                    ' · ' +
                    (branches.find((b) => b.id === r.branchId)?.code ?? ''),
                }))}
                onChange={(id) => {
                  const item = options.find((r) => r.id === id);
                  select(item);
                  resetSearch();
                  form.setFieldsValue({
                    fullName: item?.fullName ?? '',
                    branchId: item?.branchId,
                    locationId: undefined,
                    phone: undefined,
                    citizenId: undefined,
                    licenseNumber: undefined,
                    licenseClass: undefined,
                    licenseExpiry: undefined,
                  });
                }}
              />
            </Form.Item>
            {profiles.error && (
              <Alert
                type="error"
                message={profiles.error}
                action={<Button onClick={profiles.loadMore}>Thử lại</Button>}
              />
            )}
          </Form.Item>
        )}
        <Form.Item name="branchId" label="Chi nhánh được cấp" rules={[required]}>
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder={existing ? 'Tất cả chi nhánh · tự điền khi chọn hồ sơ' : 'Chọn chi nhánh'}
            disabled={!!profile || saving}
            options={branches.map((b) => ({ value: b.id, label: b.code + ' · ' + b.name }))}
          />
        </Form.Item>
        {warehouse && (
          <Form.Item name="locationId" label="Kho được cấp" preserve={false} rules={[required]}>
            <AssignedWarehouseSelect
              label="Kho được cấp"
              branchId={branchId}
              disabled={saving || (existing && !profile)}
              onWarehouse={(w) => {
                if (!existing) form.setFieldValue('branchId', w.managingBranchId);
              }}
            />
          </Form.Item>
        )}
        <Form.Item name="fullName" label="Họ tên" rules={[required, { whitespace: true, max: 200 }]}>
          <Input disabled={existing || saving} autoComplete="off" />
        </Form.Item>
        {newDriver && (!existing || profile) && (
          <>
            {!profile?.hasCitizenId && (
              <Form.Item
                name="citizenId"
                label="CCCD"
                preserve={false}
                rules={[required, { pattern: /^\d{12}$/, message: 'Nhập 12 chữ số' }]}
              >
                <Input inputMode="numeric" />
              </Form.Item>
            )}
            {!profile?.hasPhone && (
              <Form.Item
                name="phone"
                label="Điện thoại"
                preserve={false}
                rules={[required, { pattern: /^(?:0|\+84)[1-9]\d{8,9}$/, message: 'Kiểm tra số điện thoại' }]}
              >
                <Input type="tel" />
              </Form.Item>
            )}
            <Form.Item
              name="licenseNumber"
              label="Số giấy phép lái xe"
              preserve={false}
              rules={[required, { max: 80, whitespace: true }]}
            >
              <Input />
            </Form.Item>
            <Form.Item
              name="licenseClass"
              label="Hạng giấy phép"
              preserve={false}
              rules={[required, { max: 30, whitespace: true }]}
            >
              <Input />
            </Form.Item>
            <Form.Item name="licenseExpiry" label="Ngày hết hạn giấy phép" preserve={false} rules={[required]}>
              <Input type="date" />
            </Form.Item>
          </>
        )}
        <Form.Item
          label="Username"
          htmlFor="staff-username"
          extra="Nếu trùng khi lưu, hệ thống tự thêm số vào cuối tên."
        >
          <Input
            id="staff-username"
            readOnly
            value={name === fullName ? (preview.data?.username ?? '') : ''}
            placeholder="Tự tạo theo vai trò và hồ sơ"
          />
        </Form.Item>
        {preview.error && (
          <Alert type="error" message={preview.error} action={<Button onClick={preview.reload}>Thử lại</Button>} />
        )}
        {preview.data?.hasDefault === false ? (
          <Typography.Paragraph>Chưa cấu hình mật khẩu mặc định. Hãy nhập mật khẩu riêng.</Typography.Paragraph>
        ) : (
          <Form.Item name="custom" label="Mật khẩu" valuePropName="checked">
            <Switch checkedChildren="Nhập riêng" unCheckedChildren="Dùng mặc định" />
          </Form.Item>
        )}
        {ownPassword && (
          <>
            <Form.Item
              label="Mật khẩu riêng"
              name="password"
              preserve={false}
              rules={[
                required,
                {
                  validator: (_, v: string) => {
                    const size = new TextEncoder().encode(v).length;
                    return size >= 12 && size <= 72
                      ? Promise.resolve()
                      : Promise.reject(Error('Mật khẩu phải có từ 12 đến 72 byte UTF-8'));
                  },
                },
              ]}
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Form.Item
              label="Xác nhận mật khẩu"
              name="confirm"
              preserve={false}
              dependencies={['password']}
              rules={[
                required,
                {
                  validator: (_, v: string) =>
                    v === form.getFieldValue('password')
                      ? Promise.resolve()
                      : Promise.reject(Error('Mật khẩu xác nhận không khớp')),
                },
              ]}
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
          </>
        )}
        {error && <Alert type="error" message={error} showIcon style={{ marginBottom: 12 }} />}
        <Button
          type="primary"
          htmlType="submit"
          loading={saving}
          disabled={!preview.data || name !== fullName || preview.loading}
        >
          Lưu tài khoản
        </Button>
      </Form>
    </Modal>
  );
}
