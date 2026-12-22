import { useCallback, useMemo, useState } from 'react';
import { Alert, Button, Card, Empty, Segmented, Select, Space, Tag, Tooltip, Typography } from 'antd';
import {
  ArrowRightOutlined,
  BankOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  NodeIndexOutlined,
} from '@ant-design/icons';
import type {
  ScheduleDemoHandoff,
  ScheduleDemoOrder,
  ScheduleDemoResult,
  ScheduleDemoShift,
} from '../types/scheduleDemo';
import { formatDayClock, shortLocation } from '../utils/scheduleDemoFormat';
import {
  buildFallbackCoords,
  buildShiftMarkers,
  extractWaypoints,
  hydrateShiftCoords,
  shiftToOptimizedRoute,
  useShiftRoad,
  type ShiftRoadCache,
} from '../utils/scheduleDemoMap';
import MapboxMap, { MAP_ROUTE_COLORS, type MapMarker } from './MapboxMap';
import { ShiftPlaybackPair } from './ShiftPlaybackPair';
import RouteOrderSearch from './RouteOrderSearch';
import './ScheduleDemoSimulationPanel.css';

const { Text } = Typography;
const EMPTY_HIGHLIGHT_ORDERS = new Set<string>();

export interface ScheduleDemoSimulationPanelProps {
  activeResult: ScheduleDemoResult;
  beforeResult?: ScheduleDemoResult;
  beforeLabel?: string;
  afterLabel?: string;
  drivers: { id: string; name: string }[];
  orders: Map<string, ScheduleDemoOrder>;
  selectedShiftId?: string | null;
  onSelectShiftId?: (shiftId: string | null) => void;
}

function defaultShiftSelection(shifts: readonly ScheduleDemoShift[]): string {
  const withPackingAndCoords = shifts.find(
    shift => Boolean(shift.packing) && extractWaypoints(shift).length >= 2,
  );
  if (withPackingAndCoords) return withPackingAndCoords.id;
  const withPacking = shifts.find(shift => Boolean(shift.packing));
  if (withPacking) return withPacking.id;
  const withCoords = shifts.find(shift => extractWaypoints(shift).length >= 2);
  return withCoords ? withCoords.id : 'ALL';
}

export function ScheduleDemoSimulationPanel({
  activeResult,
  beforeResult,
  beforeLabel,
  afterLabel,
  drivers,
  orders,
  selectedShiftId,
  onSelectShiftId,
}: ScheduleDemoSimulationPanelProps) {
  const hasCompareVersion = Boolean(beforeResult && beforeResult.snapshot_id !== activeResult.snapshot_id);
  const [versionState, setVersionState] = useState<{ snapshotId: string; version: 'before' | 'after' }>({
    snapshotId: activeResult.snapshot_id,
    version: 'after',
  });
  const planVersion: 'before' | 'after' =
    hasCompareVersion && versionState.snapshotId === activeResult.snapshot_id
      ? versionState.version
      : 'after';

  const displayedResult =
    planVersion === 'before' && hasCompareVersion && beforeResult ? beforeResult : activeResult;

  const fallbackCoords = useMemo(
    () => buildFallbackCoords([beforeResult?.plan, activeResult.plan]),
    [beforeResult?.plan, activeResult.plan],
  );

  const driverNames = useMemo(() => new Map(drivers.map(d => [d.id, d.name])), [drivers]);

  const sortedShifts = useMemo(() => {
    const raw = [...displayedResult.plan.shifts].sort((a, b) => a.start_sec - b.start_sec);
    return raw.map(shift => hydrateShiftCoords(shift, undefined, fallbackCoords) ?? shift);
  }, [displayedResult.plan.shifts, fallbackCoords]);

  const hasAnySpatialData = useMemo(
    () => sortedShifts.some(shift => Boolean(shift.packing) || extractWaypoints(shift).length >= 2),
    [sortedShifts],
  );

  const [selectionState, setSelectionState] = useState<{ snapshotId: string; shiftId: string }>(() => ({
    snapshotId: displayedResult.snapshot_id,
    shiftId: selectedShiftId ?? defaultShiftSelection(sortedShifts),
  }));
  const [initialFocusStep, setInitialFocusStep] = useState<number | null>(null);
  const [overviewLayoutMode, setOverviewLayoutMode] = useState<'HALF' | 'FULL'>('HALF');
  const [retryRoadAttempt, setRetryRoadAttempt] = useState(0);
  const [roadCache] = useState<ShiftRoadCache>(() => new Map());

  const resolvedShiftSelection = useMemo(() => {
    if (selectedShiftId !== undefined && selectedShiftId !== null) {
      if (selectedShiftId === 'ALL' || sortedShifts.some(s => s.id === selectedShiftId)) {
        return selectedShiftId;
      }
    }
    if (selectionState.snapshotId === displayedResult.snapshot_id) {
      if (
        selectionState.shiftId === 'ALL' ||
        sortedShifts.some(s => s.id === selectionState.shiftId)
      ) {
        return selectionState.shiftId;
      }
    }
    return defaultShiftSelection(sortedShifts);
  }, [selectedShiftId, selectionState, displayedResult.snapshot_id, sortedShifts]);

  const activeShiftIndex = useMemo(() => {
    if (resolvedShiftSelection === 'ALL') return -1;
    return sortedShifts.findIndex(shift => shift.id === resolvedShiftSelection);
  }, [resolvedShiftSelection, sortedShifts]);

  const activeShift = activeShiftIndex >= 0 ? sortedShifts[activeShiftIndex] : undefined;

  const selectShift = useCallback(
    (nextShiftId: string, stepIndex?: number) => {
      setSelectionState({ snapshotId: displayedResult.snapshot_id, shiftId: nextShiftId });
      setInitialFocusStep(stepIndex ?? null);
      onSelectShiftId?.(nextShiftId === 'ALL' ? null : nextShiftId);
    },
    [displayedResult.snapshot_id, onSelectShiftId],
  );

  const road = useShiftRoad(Boolean(activeShift), activeShift, retryRoadAttempt, roadCache);

  const handoffByOrder = useMemo(() => {
    const map = new Map<string, ScheduleDemoHandoff>();
    for (const h of displayedResult.plan.handoffs ?? []) {
      map.set(h.order_id, h);
    }
    return map;
  }, [displayedResult.plan.handoffs]);

  const adaptedRoutes = useMemo(
    () =>
      sortedShifts.map(shift =>
        shiftToOptimizedRoute(shift, driverNames.get(shift.driver_id) ?? shift.driver_id, orders),
      ),
    [sortedShifts, driverNames, orders],
  );

  const activeRoute = activeShiftIndex >= 0 ? adaptedRoutes[activeShiftIndex] : undefined;
  const routeOrderCodes = useMemo(() => new Map([...orders].map(([id, order]) => [id, order.code])), [orders]);
  const [searchSequence, setSearchSequence] = useState(0);

  const overviewMarkers = useMemo(() => {
    if (activeShift) return [];
    const depotMap = new Map<string, MapMarker>();
    const stopMarkers: MapMarker[] = [];
    const depotCounts = new Map<string, number>();

    for (const shift of sortedShifts) {
      if (shift.depot_latitude !== undefined && shift.depot_longitude !== undefined) {
        const key = `${shift.depot_latitude.toFixed(4)},${shift.depot_longitude.toFixed(4)}`;
        depotCounts.set(key, (depotCounts.get(key) ?? 0) + 1);
      }
    }

    sortedShifts.forEach((shift, index) => {
      if (shift.depot_latitude !== undefined && shift.depot_longitude !== undefined) {
        const key = `${shift.depot_latitude.toFixed(4)},${shift.depot_longitude.toFixed(4)}`;
        if (!depotMap.has(key)) {
          depotMap.set(key, {
            id: `overview-depot-${key}`,
            latitude: shift.depot_latitude,
            longitude: shift.depot_longitude,
            title: `Kho xuất phát · ${shortLocation(shift.depot_name ?? 'Kho')}`,
            subtitle: `${depotCounts.get(key) ?? 1} chuyến xe`,
            type: 'DEPOT',
            color: '#0f3d5e',
          });
        }
      }
      stopMarkers.push(
        ...buildShiftMarkers(
          shift,
          orders,
          index,
          `overview-${shift.id}`,
          EMPTY_HIGHLIGHT_ORDERS,
          '#d97706',
          undefined,
          handoffByOrder,
          driverNames,
          undefined,
          undefined,
          false,
          true,
        ),
      );
    });
    return [...depotMap.values(), ...stopMarkers];
  }, [activeShift, sortedShifts, orders, handoffByOrder, driverNames]);

  const overviewRouteGeometry = useMemo(() => {
    if (activeShift) return undefined;
    const features = sortedShifts.flatMap((shift, index) => {
      const coords = extractWaypoints(shift);
      if (coords.length < 2) return [];
      return [
        {
          type: 'Feature' as const,
          properties: { routeIndex: index },
          geometry: { type: 'LineString' as const, coordinates: coords },
        },
      ];
    });
    return features.length > 0 ? { type: 'FeatureCollection' as const, features } : undefined;
  }, [activeShift, sortedShifts]);

  const handleOverviewMarkerClick = useCallback(
    (marker: MapMarker) => {
      if (marker.type === 'DEPOT') return;
      const targetShift = marker.routeIndex !== undefined ? sortedShifts[marker.routeIndex] : undefined;
      if (targetShift) {
        selectShift(targetShift.id, marker.sequence ?? 0);
      }
    },
    [sortedShifts, selectShift],
  );

  if (sortedShifts.length === 0 || !hasAnySpatialData) {
    return (
      <section className="demo-panel schedule-demo-sim" aria-labelledby="schedule-demo-sim-title">
        <div className="schedule-demo-sim__head">
          <div>
            <h2 id="schedule-demo-sim-title">Bản đồ lộ trình &amp; Mô phỏng xếp dỡ 3D</h2>
            <p>Xem xe di chuyển theo tuyến đường bộ và trạng thái xếp/dỡ 3D tại từng điểm dừng.</p>
          </div>
          <Tag>{sortedShifts.length} chuyến</Tag>
        </div>
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="Lượt demo này chưa có tọa độ tuyến đường hoặc dữ liệu xếp hàng 3D chi tiết."
        />
      </section>
    );
  }

  const shiftSelector = (
    <div className="automatic-map-filter">
      <Text strong>Chuyến xe</Text>
      <Select
        aria-label="Chọn chuyến xe hiển thị trên bản đồ"
        size="small"
        value={resolvedShiftSelection}
        onChange={value => selectShift(value)}
        popupMatchSelectWidth={false}
        showSearch
        optionFilterProp="searchLabel"
        options={[
          {
            value: 'ALL',
            searchLabel: `Tất cả các chuyến trong phương án (${sortedShifts.length})`,
            label: `Tất cả các chuyến (${sortedShifts.length})`,
          },
          ...sortedShifts.map((shift, index) => {
            const dName = driverNames.get(shift.driver_id) ?? shift.driver_id;
            const plate = shift.vehicle_plate ?? shift.id;
            const stopCount = shift.stops?.length ?? shift.deliveries.length;
            const text = `${plate} · ${dName} · ${formatDayClock(shift.start_sec)} (${stopCount} điểm)`;
            return {
              value: shift.id,
              searchLabel: text,
              label: (
                <span>
                  <span
                    className="route-color-dot"
                    style={{ backgroundColor: MAP_ROUTE_COLORS[index % MAP_ROUTE_COLORS.length] }}
                    aria-hidden="true"
                  />
                  {text}
                </span>
              ),
            };
          }),
        ]}
      />
    </div>
  );

  return (
    <section
      className="demo-panel schedule-demo-sim"
      aria-labelledby="schedule-demo-sim-title"
    >
      <div className="schedule-demo-sim__head">
        <div>
          <div className="schedule-demo-sim__title">
            <h2 id="schedule-demo-sim-title">Bản đồ lộ trình &amp; Mô phỏng xếp dỡ 3D</h2>
            <Tag color="blue">{sortedShifts.length} chuyến trong phương án</Tag>
          </div>
          <p>
            Chọn từng chuyến xe để chạy mô phỏng xe di chuyển trên bản đồ đồng bộ theo từng chặng với sơ đồ xếp dỡ 3D trong thùng xe.
          </p>
        </div>

        <div className="schedule-demo-sim__actions">
          {hasCompareVersion && beforeLabel && afterLabel && (
            <Segmented
              size="small"
              aria-label="Chọn phiên bản lịch hiển thị trên bản đồ"
              value={planVersion}
              onChange={value => {
                setVersionState({
                  snapshotId: activeResult.snapshot_id,
                  version: value as 'before' | 'after',
                });
                setInitialFocusStep(null);
              }}
              options={[
                { label: beforeLabel, value: 'before' },
                { label: afterLabel, value: 'after' },
              ]}
            />
          )}
        </div>
      </div>

      <RouteOrderSearch
        key={displayedResult.snapshot_id}
        routes={adaptedRoutes}
        codes={routeOrderCodes}
        pending={displayedResult.pending_order_ids?.map(id => orders.get(id)?.code ?? id)}
        onSelect={(id, step) => {
          setSearchSequence(value => value + 1);
          selectShift(id, step);
        }}
      />
      {activeShift ? (
        <ShiftPlaybackPair
          key={`${displayedResult.snapshot_id}:${activeShift.id}:${initialFocusStep ?? 'none'}:${searchSequence}`}
          shift={activeShift}
          driverName={driverNames.get(activeShift.driver_id) ?? activeShift.driver_id}
          orders={orders}
          road={road}
          routeIndex={activeShiftIndex}
          adaptedRoute={activeRoute}
          allRoutes={adaptedRoutes}
          onSelectRoute={routeId => selectShift(routeId)}
          handoffByOrder={handoffByOrder}
          driverNames={driverNames}
          toolbarLeft={shiftSelector}
          onViewAll={() => selectShift('ALL')}
          onRetryRoad={() => setRetryRoadAttempt(n => n + 1)}
          initialFocusStep={initialFocusStep}
        />
      ) : (
        <div className={`schedule-demo-sim__grid${overviewLayoutMode === 'FULL' ? ' is-full' : ''}`}>
          <div className="automatic-dispatch-pair-col">
            <Card
              id="schedule-demo-map-card"
              styles={{
                header: { padding: '10px 14px', minHeight: 54, borderBottom: '1px solid #f1f5f9' },
                body: { padding: '12px 14px' },
              }}
              title={
                <Space wrap size={[6, 6]}>
                  <NodeIndexOutlined style={{ color: '#1677ff', fontSize: 16 }} />
                  <span>Bản đồ lộ trình</span>
                </Space>
              }
              extra={
                <Tooltip title={overviewLayoutMode === 'HALF' ? 'Mở rộng bản đồ' : 'Thu về bố cục hai cột'}>
                  <Button
                    size="small"
                    type={overviewLayoutMode === 'FULL' ? 'primary' : 'default'}
                    icon={overviewLayoutMode === 'HALF' ? <FullscreenOutlined /> : <FullscreenExitOutlined />}
                    aria-label={overviewLayoutMode === 'HALF' ? 'Mở rộng bản đồ' : 'Thu nhỏ bản đồ'}
                    onClick={() => setOverviewLayoutMode(prev => (prev === 'HALF' ? 'FULL' : 'HALF'))}
                  >
                    {overviewLayoutMode === 'HALF' ? 'Mở rộng' : 'Thu gọn'}
                  </Button>
                </Tooltip>
              }
            >
              <div className="automatic-map-toolbar">{shiftSelector}</div>
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 8 }}
                message="Đang xem tổng quan toàn bộ tuyến. Chọn một chuyến xe từ danh sách hoặc bấm vào điểm dừng trên bản đồ để chạy mô phỏng & xem 3D."
              />
              <div className="automatic-map-legend" aria-label="Chú giải bản đồ">
                <span className="map-legend-item map-legend-depot">
                  <BankOutlined /> Kho xuất phát
                </span>
                <ArrowRightOutlined aria-hidden="true" />
                <span className="map-legend-item map-legend-sequence">1 · 2 · 3 · … Điểm dừng</span>
                <span className="map-legend-item map-legend-pickup">Nhận hàng</span>
                <span className="map-legend-item map-legend-delivery">Giao hàng</span>
              </div>
              <MapboxMap
                height={overviewLayoutMode === 'FULL' ? 580 : 460}
                markers={overviewMarkers}
                routeGeometry={overviewRouteGeometry}
                enableSimulation={false}
                showControls
                onMarkerClick={handleOverviewMarkerClick}
              />
            </Card>
          </div>

          <div
            className="automatic-dispatch-pair-col"
            style={{ display: overviewLayoutMode === 'FULL' ? 'none' : 'flex' }}
          >
            <Card
              title={`Danh sách chuyến có thể mô phỏng (${sortedShifts.length})`}
              styles={{ body: { padding: '12px 14px' } }}
              style={{ width: '100%' }}
            >
              <Text type="secondary">
                Chọn một chuyến bên dưới (hoặc bấm vào điểm dừng trên bản đồ) để mở mô phỏng xe chạy và sơ đồ xếp dỡ 3D từng bước:
              </Text>
              <div className="schedule-demo-sim__overview-list">
                {sortedShifts.map((shift, index) => {
                  const dName = driverNames.get(shift.driver_id) ?? shift.driver_id;
                  const plate = shift.vehicle_plate ?? shift.id;
                  const stopsCount = shift.stops?.length ?? shift.deliveries.length;
                  const transferCount = (shift.stops ?? []).filter(s => s.transfer_role).length;
                  return (
                    <button
                      key={shift.id}
                      type="button"
                      className="schedule-demo-sim__shift-item"
                      onClick={() => selectShift(shift.id)}
                    >
                      <div className="schedule-demo-sim__shift-main">
                        <div className="schedule-demo-sim__shift-title">
                          <span
                            className="route-color-dot"
                            style={{ backgroundColor: MAP_ROUTE_COLORS[index % MAP_ROUTE_COLORS.length] }}
                            aria-hidden="true"
                          />
                          <strong>{plate}</strong>
                          <span>· {dName}</span>
                          {shift.packing && <Tag color="green">3D</Tag>}
                          {transferCount > 0 && <Tag color="orange">Trung chuyển ({transferCount})</Tag>}
                        </div>
                        <div className="schedule-demo-sim__shift-meta">
                          <span>{formatDayClock(shift.start_sec)} – {formatDayClock(shift.end_sec)}</span>
                          <span>· {stopsCount} điểm dừng</span>
                          {shift.total_distance_meters !== undefined && (
                            <span>· {(shift.total_distance_meters / 1000).toFixed(1)} km</span>
                          )}
                        </div>
                      </div>
                      <Tag color="blue">Xem &amp; 3D</Tag>
                    </button>
                  );
                })}
              </div>
            </Card>
          </div>
        </div>
      )}
    </section>
  );
}

export default ScheduleDemoSimulationPanel;
