import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Select } from 'antd';
import { apiErrorMessage } from '../api/client';
import { hubApi } from '../api/hub';
import type { Warehouse } from '../types/hub';

interface Props {
  id?: string;
  value?: string;
  onChange?: (id: string) => void;
  onWarehouse?: (warehouse: Warehouse) => void;
  branchId?: string;
  disabled?: boolean;
  label: string;
  selectedLabel?: string;
}

const normalize = (text: string) => text.toLowerCase().normalize('NFD').replace(/đ/g, 'd').replace(/\p{M}/gu, '');

export default function AssignedWarehouseSelect({ id, value, onChange, onWarehouse, branchId, disabled, label, selectedLabel }: Props) {
  const [rows, setRows] = useState<Warehouse[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [more, setMore] = useState(true);
  const next = useRef(1);
  const pending = useRef(false);
  const term = normalize(search.trim());
  const options = rows.filter(w => (!branchId || w.managingBranchId === branchId) &&
    normalize(w.code + ' ' + w.name).includes(term)).map(w => ({ value: w.id, label: w.code + ' — ' + w.name }));

  async function loadMore() {
    if (pending.current || !more) return;
    pending.current = true;
    setLoading(true);
    setError('');
    try {
      const page = await hubApi.network(next.current);
      setRows(old => [...new Map([...old, ...page.items].map(w => [w.id, w])).values()]);
      next.current = page.page + 1;
      setMore(page.page * page.pageSize < page.total);
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }

  // The active network API pages across all branches. Scan remaining batches on search
  // or when the current branch has too few matches to make the popup scrollable.
  useEffect(() => {
    if (!disabled && more && !loading && !error && (term || options.length < 10 || (value && !rows.some(w => w.id === value)))) {
      void loadMore();
    }
  });

  return <>
    <Select id={id} aria-label={label} disabled={disabled} style={{ width: '100%' }} value={value}
      showSearch filterOption={false} loading={loading} options={options} placeholder="Tìm theo mã hoặc tên kho"
      labelRender={option => option.label ?? selectedLabel ?? value}
      notFoundContent={loading ? 'Đang tải kho…' : error || 'Không tìm thấy kho phù hợp'}
      onSearch={setSearch} onDropdownVisibleChange={open => { if (!open) setSearch(''); }}
      onPopupScroll={({ currentTarget: el }) => {
        if (!error && el.scrollHeight - el.scrollTop - el.clientHeight <= 80) void loadMore();
      }}
      onChange={warehouseId => {
        const warehouse = rows.find(w => w.id === warehouseId);
        if (!warehouse || (branchId && warehouse.managingBranchId !== branchId)) return;
        setSearch('');
        onWarehouse?.(warehouse);
        onChange?.(warehouse.id);
      }}
    />
    {error && <Alert type="error" message={error} action={<Button onClick={loadMore}>Thử lại</Button>} />}
  </>;
}
