import { useEffect, useState } from 'react';
import { Alert, Button, Select, Space } from 'antd';
import { accountsApi, apiErrorMessage } from '../api/client';
import type { EmployeeProfile } from '../types/accounts';

interface Props {
  id?: string;
  branchId: string;
  value?: string;
  onChange?: (id?: string) => void;
  onProfile: (profile: EmployeeProfile) => void;
}

export default function EmployeeProfileSelect({ id, branchId, value, onChange, onProfile }: Props) {
  const [search, setSearch] = useState('');
  const [revision, setRevision] = useState(0);
  const [profiles, setProfiles] = useState<EmployeeProfile[]>([]);
  const [selected, setSelected] = useState<EmployeeProfile>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const request = new AbortController();
    const delay = window.setTimeout(() => {
      setProfiles([]);
      setLoading(true);
      setError(undefined);
      void accountsApi.employeeProfiles(branchId, search.trim(), request.signal).then(rows => {
        if (!request.signal.aborted) setProfiles(rows);
      }).catch(cause => {
        if (!request.signal.aborted) setError(apiErrorMessage(cause));
      }).finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    }, search ? 250 : 0);
    return () => { window.clearTimeout(delay); request.abort(); };
  }, [branchId, revision, search]);

  const rows = selected?.id === value && selected && !profiles.some(row => row.id === selected.id)
    ? [selected, ...profiles] : profiles;
  return <Space direction="vertical" style={{ width: '100%' }}>
    <Select id={id} aria-label="Hồ sơ nhân viên" style={{ width: '100%' }} value={value} allowClear loading={loading}
      showSearch filterOption={false} onSearch={text => {
        if (text === search) return;
        setSearch(text);
        setProfiles([]);
        setLoading(true);
        setError(undefined);
      }} placeholder="Tìm theo mã nhân viên hoặc họ tên"
      notFoundContent={loading ? 'Đang tải hồ sơ…' : error ? 'Không tải được hồ sơ' : 'Không có hồ sơ phù hợp'}
      options={rows.map(profile => ({ value: profile.id, label: `${profile.employeeCode} — ${profile.fullName}` }))}
      onChange={(employeeId?: string) => {
        const profile = rows.find(row => row.id === employeeId);
        setSelected(profile);
        onChange?.(employeeId);
        if (profile) onProfile(profile);
      }} />
    {error && <Alert type="error" message={error} action={<Button size="small" onClick={() => setRevision(value => value + 1)}>Tải lại hồ sơ</Button>} />}
  </Space>;
}
