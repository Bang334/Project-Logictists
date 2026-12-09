import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Select, Space } from 'antd';
import { hubApi } from '../api/hub';
import { Warehouse } from '../types/hub';
import { useHubResource } from '../utils/useHubResource';

export default function WarehouseSelect({ value, onChange, onWarehouse, branchId, disabled, label = 'Kho', selectedLabel, allowClear }: { value?: string; onChange?: (id: string) => void; onWarehouse?: (warehouse: Warehouse) => void; branchId?: string; disabled?: boolean; label?: string; selectedLabel?: string; allowClear?: boolean }) {
  const [page, setPage] = useState(1), [selected, setSelected] = useState<Warehouse>();
  const load = useCallback(() => hubApi.network(page), [page]);
  const resource = useHubResource(load);
  useEffect(() => { if (selected?.id !== value) setSelected(undefined); }, [value, selected?.id]);
  const rows = resource.data?.items ?? [];
  const options = rows.map(w => ({ value: w.id, label: `${w.code} — ${w.name}`, disabled: !!branchId && w.managingBranchId !== branchId }));
  if (value && !options.some(o => o.value === value)) options.unshift({ value, label: selected?.name ?? selectedLabel ?? value, disabled: false });
  return <Space direction="vertical" style={{ width: '100%' }}>
    <Select aria-label={label} disabled={disabled} style={{ width: '100%' }} value={value} loading={resource.loading} allowClear={allowClear} showSearch optionFilterProp="label" options={options} placeholder={`Chọn ${label.toLocaleLowerCase('vi-VN')}`} onChange={id => {
      const warehouse = rows.find(w => w.id === id);
      if (warehouse) { setSelected(warehouse); onWarehouse?.(warehouse); }
      onChange?.(id);
    }} />
    {resource.error && <Alert type="error" message={resource.error} action={<Button onClick={resource.reload}>Thử tải kho</Button>} />}
    <Space><Button size="small" disabled={disabled || page <= 1 || resource.loading} onClick={() => setPage(n => n - 1)}>Kho: trước</Button><span>Trang {page} · {resource.data?.total ?? 0} kho</span><Button size="small" disabled={disabled || !resource.data || page * resource.data.pageSize >= resource.data.total || resource.loading} onClick={() => setPage(n => n + 1)}>Kho: sau</Button></Space>
  </Space>;
}
