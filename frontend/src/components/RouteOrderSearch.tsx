import { useEffect, useRef, useState } from 'react';
import { Button, Input } from 'antd';
import type { OptimizedRouteUI } from '../types';

interface Props {
  routes: OptimizedRouteUI[];
  codes: ReadonlyMap<string, string>;
  pending?: string[];
  lookup?: (code: string) => Promise<string | undefined>;
  onSelect: (routeId: string, step: number) => void;
}

const normalize = (value: string) => value.trim().toUpperCase();

export default function RouteOrderSearch({ routes, codes, pending, lookup, onSelect }: Props) {
  const [value, setValue] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [found, setFound] = useState<string>();
  const request = useRef(0);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => () => { request.current++; }, []);

  function openStop(routeId: string, step: number) {
    onSelect(routeId, step);
    container.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }

  const stopsFor = (id: string) => routes.flatMap(route =>
    route.stops.flatMap((stop, index) => stop.order_id === id
      ? [{ route, stop, step: index + 1 }] : []),
  ).sort((a, b) => a.stop.arrival_time_sec - b.stop.arrival_time_sec);

  async function search() {
    const code = normalize(value);
    if (!code || loading) return;
    const current = ++request.current;
    setNotice('');
    setFound(undefined);
    const ids = new Set(routes.flatMap(route => route.stops.map(stop => stop.order_id)).filter(
      (id): id is string => Boolean(id),
    ));
    let matches = [...ids].filter(id => normalize(codes.get(id) ?? id) === code);
    if (!matches.length && pending?.some(item => normalize(item) === code)) {
      setNotice('Đơn này chưa được xếp chuyến trong phương án đang xem.');
      return;
    }
    if (!matches.length && lookup && [...ids].some(id => !codes.has(id))) {
      setLoading(true);
      try {
        const id = await lookup(code);
        if (current !== request.current) return;
        if (id && ids.has(id)) matches = [id];
      } catch {
        if (current === request.current) setNotice('Không tra được mã đơn. Vui lòng thử lại.');
        return;
      } finally {
        if (current === request.current) setLoading(false);
      }
    }
    if (!matches.length) {
      matches = [...ids].filter(id => normalize(id.length > 10 ? 'DH-' + id.slice(-6) : id) === code);
    }
    if (matches.length !== 1) {
      setNotice(matches.length ? 'Mã rút gọn trùng nhiều đơn. Hãy nhập mã đơn đầy đủ.' :
        'Không tìm thấy mã đơn trong các chuyến đang xem.');
      return;
    }
    const stops = stopsFor(matches[0]);
    const first = stops.find(({ stop }) => stop.stop_type === 'PICKUP' && !stop.hub_location_id) ?? stops[0];
    setFound(matches[0]);
    openStop(first.route.route_id, first.step);
  }

  return (
    <div ref={container} style={{ marginBottom: 12, scrollMarginTop: 72, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
      <Input.Search
        aria-label="Tìm mã đơn trong phương án"
        placeholder="Nhập mã đơn rồi nhấn Enter"
        allowClear enterButton="Tìm đơn" loading={loading} value={value}
        style={{ width: 320, maxWidth: '100%' }}
        onChange={event => {
          request.current++;
          setLoading(false);
          setValue(event.target.value);
          setFound(undefined);
          setNotice('');
        }}
        onSearch={text => { if (text.trim()) void search(); }}
      />
      {notice && <span role="status">{notice}</span>}
      {found && stopsFor(found).map(({ route, stop, step }) => (
        <Button key={route.route_id + ':' + step} size="small"
          title={stop.location_name} onClick={() => openStop(route.route_id, step)}>
          {route.plate_number} · {stop.stop_type === 'PICKUP' ? 'Nhận' : 'Giao'}
          {stop.hub_location_id ? ' trung chuyển' : ''} · Điểm {step}
        </Button>
      ))}
    </div>
  );
}
