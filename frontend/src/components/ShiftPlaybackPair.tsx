import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Alert, Button, Card, Empty, Space, Tag, Tooltip, Typography } from 'antd';
import {
  ArrowRightOutlined,
  BankOutlined,
  CloseOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  NodeIndexOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
} from '@ant-design/icons';
import type { OptimizedRouteUI } from '../types';
import type {
  ScheduleDemoHandoff,
  ScheduleDemoOrder,
  ScheduleDemoShift,
  ScheduleDemoStop,
} from '../types/scheduleDemo';
import {
  buildRouteProfile,
  calculateStopMilestonesKm,
  getStepIndexForDistance,
  interpolateAlongRoute,
} from '../utils/geoSimulation';
import { buildRouteStopLabels } from '../utils/routeStopLabels';
import {
  formatDayClock,
  formatDuration,
  formatVnd,
  shortLocation,
  stopActionLabel,
} from '../utils/scheduleDemoFormat';
import {
  buildShiftMarkers,
  extractWaypoints,
  isDepotEndpoint,
  shiftToOptimizedRoute,
  type FetchedRoad,
} from '../utils/scheduleDemoMap';
import MapboxMap, {
  type MapMarker,
  type MapSimulationControls,
  type SimulationPositionSource,
} from './MapboxMap';
import FloorPackingVisualizer from './FloorPackingVisualizer';
import './ScheduleDemoSimulationPanel.css';

const { Text } = Typography;
const EMPTY_HIGHLIGHT_ORDERS = new Set<string>();

export interface ShiftPlaybackPairProps {
  shift: ScheduleDemoShift;
  driverName: string;
  orders: Map<string, ScheduleDemoOrder>;
  road: FetchedRoad;
  routeIndex?: number;
  adaptedRoute?: OptimizedRouteUI;
  allRoutes?: OptimizedRouteUI[];
  onSelectRoute?: (routeId: string) => void;
  handoffByOrder?: ReadonlyMap<string, ScheduleDemoHandoff>;
  driverNames?: ReadonlyMap<string, string>;
  markersOverride?: MapMarker[];
  highlightOrderIds?: Set<string>;
  highlightColor?: string;
  a1Stop?: ScheduleDemoStop;
  toolbarLeft?: React.ReactNode;
  onViewAll?: () => void;
  onRetryRoad?: () => void;
  onMarkerClick?: (marker: MapMarker) => void;
  initialFocusStep?: number | null;
  alwaysEnableSimulationWhenReady?: boolean;
  mapHeightHalf?: number;
}

export function ShiftPlaybackPair({
  shift,
  driverName,
  orders,
  road,
  routeIndex = 0,
  adaptedRoute: providedRoute,
  allRoutes,
  onSelectRoute,
  handoffByOrder,
  driverNames,
  markersOverride,
  highlightOrderIds = EMPTY_HIGHLIGHT_ORDERS,
  highlightColor = '#d97706',
  a1Stop,
  toolbarLeft,
  onViewAll,
  onRetryRoad,
  onMarkerClick,
  initialFocusStep = null,
  alwaysEnableSimulationWhenReady = false,
  mapHeightHalf = 460,
}: ShiftPlaybackPairProps) {
  const [mapLayoutMode, setMapLayoutMode] = useState<'HALF' | 'FULL'>('HALF');
  const [stepState, setStepState] = useState<{ shiftId: string; step: number }>({
    shiftId: shift.id,
    step: initialFocusStep ?? 0,
  });
  const [simState, setSimState] = useState<{ shiftId: string; enabled: boolean }>({
    shiftId: shift.id,
    enabled: false,
  });
  const [focusState, setFocusState] = useState<{ shiftId: string; step: number } | null>(() =>
    initialFocusStep !== null ? { shiftId: shift.id, step: initialFocusStep } : null,
  );
  const [mapPlaying, setMapPlaying] = useState(false);

  const activeStepIndex = stepState.shiftId === shift.id ? stepState.step : 0;
  const enableSim = simState.shiftId === shift.id ? simState.enabled : false;
  const activeFocus = focusState && focusState.shiftId === shift.id ? focusState : null;

  const displayedStepRef = useRef(activeStepIndex);
  useEffect(() => {
    displayedStepRef.current = activeStepIndex;
  }, [activeStepIndex]);

  const simulationControlsRef = useRef<MapSimulationControls | null>(null);

  const activeWaypoints = useMemo(() => extractWaypoints(shift), [shift]);

  const routeProfileForSim = useMemo(() => {
    if (road.status !== 'ready' || !road.coordinates || road.coordinates.length < 2) return null;
    return buildRouteProfile(road.coordinates);
  }, [road.status, road.coordinates]);

  const stopPoints = useMemo(
    () =>
      (shift.stops ?? []).flatMap(stop =>
        stop.latitude !== undefined && stop.longitude !== undefined
          ? [{ latitude: stop.latitude, longitude: stop.longitude }]
          : [],
      ),
    [shift.stops],
  );

  const stopMilestonesKm = useMemo(() => {
    if (!routeProfileForSim || stopPoints.length === 0) return [];
    return calculateStopMilestonesKm(routeProfileForSim, stopPoints);
  }, [routeProfileForSim, stopPoints]);

  const packing = shift.packing;
  const canSyncPackingMilestones =
    Boolean(routeProfileForSim) &&
    stopMilestonesKm.length === (shift.stops?.length ?? 0) &&
    (!packing || packing.steps.length === stopMilestonesKm.length);

  const canSimulate = (routeProfileForSim?.totalDistanceKm ?? 0) > 0 && canSyncPackingMilestones;
  const isSimulating = enableSim && canSimulate;
  const armedSimulation = alwaysEnableSimulationWhenReady && canSimulate;

  const stopCoordinatesOnRoute = useMemo(() => {
    if (!routeProfileForSim || routeProfileForSim.totalDistanceKm <= 0) return [];
    return stopMilestonesKm.map(distance =>
      interpolateAlongRoute(routeProfileForSim, distance / routeProfileForSim.totalDistanceKm).coord,
    );
  }, [routeProfileForSim, stopMilestonesKm]);

  const hasReturnLeg = isDepotEndpoint(shift);
  const hasSeparateEndLeg = Boolean(shift.end_location && !hasReturnLeg);
  const totalStopsCount = shift.stops?.length ?? 0;

  const simulationFocus = useMemo(() => {
    if (!activeFocus) return undefined;
    const step = activeFocus.step;
    const depot =
      shift.depot_latitude !== undefined && shift.depot_longitude !== undefined
        ? ([shift.depot_longitude, shift.depot_latitude] as [number, number])
        : undefined;
    const end = shift.end_location
      ? ([shift.end_location.longitude, shift.end_location.latitude] as [number, number])
      : depot;
    const stop = step > 0 ? shift.stops?.[step - 1] : undefined;
    const coord: [number, number] | undefined =
      step === 0
        ? depot
        : stop
          ? stopCoordinatesOnRoute[step - 1] ??
            (stop.longitude !== undefined && stop.latitude !== undefined
              ? [stop.longitude, stop.latitude]
              : undefined)
          : end;
    if (!coord) return undefined;
    const total = routeProfileForSim?.totalDistanceKm ?? 0;
    const distance = step === 0 ? 0 : stop ? stopMilestonesKm[step - 1] ?? total : total;
    return {
      coordinate: coord,
      progress: total > 0 ? distance / total : 0,
    };
  }, [activeFocus, shift, routeProfileForSim, stopCoordinatesOnRoute, stopMilestonesKm]);

  const showSimulation = isSimulating || armedSimulation || Boolean(simulationFocus);

  const jumpToStep = useCallback(
    (step: number) => {
      setStepState({ shiftId: shift.id, step });
      setSimState({ shiftId: shift.id, enabled: false });
      setFocusState({ shiftId: shift.id, step });
      setMapPlaying(false);
    },
    [shift.id],
  );

  const changePackingStep = useCallback(
    (step: number) => {
      if (showSimulation) {
        jumpToStep(step);
      } else {
        setStepState({ shiftId: shift.id, step });
      }
    },
    [showSimulation, jumpToStep, shift.id],
  );

  const stopSimulation = useCallback(() => {
    setSimState({ shiftId: shift.id, enabled: false });
    setFocusState(null);
    setMapPlaying(false);
  }, [shift.id]);

  const toggleMapPlayback = useCallback(() => {
    simulationControlsRef.current?.togglePlayback();
  }, []);

  const syncSimulationStep = useCallback(
    (
      progress: number,
      _coordinate: [number, number],
      _speed: number,
      traveledKm: number,
      source: SimulationPositionSource,
    ) => {
      const step =
        progress === 1 && (hasReturnLeg || hasSeparateEndLeg)
          ? totalStopsCount + 1
          : getStepIndexForDistance(stopMilestonesKm, traveledKm);
      if (step === displayedStepRef.current) return;
      if (source === 'animation') {
        flushSync(() => setStepState({ shiftId: shift.id, step }));
        return;
      }
      setStepState({ shiftId: shift.id, step });
    },
    [hasReturnLeg, hasSeparateEndLeg, totalStopsCount, stopMilestonesKm, shift.id],
  );

  const activeRoute = useMemo(
    () => providedRoute ?? shiftToOptimizedRoute(shift, driverName, orders),
    [providedRoute, shift, driverName, orders],
  );

  const selectedStopLabels = useMemo(
    () => buildRouteStopLabels(activeRoute.stops),
    [activeRoute.stops],
  );

  const markers = useMemo(
    () =>
      markersOverride ??
      buildShiftMarkers(
        shift,
        orders,
        routeIndex,
        `sim-${shift.id}`,
        highlightOrderIds,
        highlightColor,
        a1Stop,
        handoffByOrder,
        driverNames,
        stopCoordinatesOnRoute.length === totalStopsCount ? stopCoordinatesOnRoute : undefined,
        selectedStopLabels,
        true,
        false,
      ),
    [
      markersOverride,
      shift,
      orders,
      routeIndex,
      highlightOrderIds,
      highlightColor,
      a1Stop,
      handoffByOrder,
      driverNames,
      stopCoordinatesOnRoute,
      totalStopsCount,
      selectedStopLabels,
    ],
  );

  const isRoadLoading = activeWaypoints.length >= 2 && (road.status === 'idle' || road.status === 'loading');

  const routeGeometry = useMemo(() => {
    const coords =
      road.status === 'ready' && road.coordinates
        ? road.coordinates
        : road.status === 'failed' && activeWaypoints.length >= 2
          ? activeWaypoints
          : null;
    if (!coords) return undefined;
    return {
      type: 'FeatureCollection' as const,
      features: [
        {
          type: 'Feature' as const,
          properties: { routeIndex },
          geometry: { type: 'LineString' as const, coordinates: coords },
        },
      ],
    };
  }, [road.status, road.coordinates, activeWaypoints, routeIndex]);

  const handleMarkerClick = useCallback(
    (marker: MapMarker) => {
      onMarkerClick?.(marker);
      if (marker.type === 'DEPOT') {
        jumpToStep(0);
      } else if (marker.sequence !== undefined) {
        jumpToStep(marker.sequence);
      }
    },
    [onMarkerClick, jumpToStep],
  );

  const journeyArrowClass = (step: number) => {
    if (!showSimulation) return 'journey-arrow';
    if (step <= activeStepIndex) return 'journey-arrow journey-arrow-traveled';
    if (step === activeStepIndex + 1) return 'journey-arrow journey-arrow-next';
    return 'journey-arrow';
  };

  const activeDistanceMeters =
    road.status === 'ready' && road.distanceMeters !== undefined
      ? road.distanceMeters
      : shift.total_distance_meters;

  const isPlayingActive = isSimulating || mapPlaying;

  return (
    <div className={`schedule-demo-sim__grid${mapLayoutMode === 'FULL' ? ' is-full' : ''}`}>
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
              <Tag color="processing">{shift.vehicle_plate ?? shift.id}</Tag>
              {road.status === 'ready' && <Tag color="cyan">Tuyến đường bộ Valhalla</Tag>}
            </Space>
          }
          extra={
            <Tooltip title={mapLayoutMode === 'HALF' ? 'Mở rộng bản đồ' : 'Thu về bố cục hai cột'}>
              <Button
                size="small"
                type={mapLayoutMode === 'FULL' ? 'primary' : 'default'}
                icon={mapLayoutMode === 'HALF' ? <FullscreenOutlined /> : <FullscreenExitOutlined />}
                aria-label={mapLayoutMode === 'HALF' ? 'Mở rộng bản đồ' : 'Thu nhỏ bản đồ'}
                onClick={() => setMapLayoutMode(prev => (prev === 'HALF' ? 'FULL' : 'HALF'))}
              >
                {mapLayoutMode === 'HALF' ? 'Mở rộng' : 'Thu gọn'}
              </Button>
            </Tooltip>
          }
        >
          <div className="automatic-map-toolbar">
            {toolbarLeft ?? (
              <Text type="secondary">
                Tài xế: <strong>{driverName}</strong> · {(shift.stops ?? []).length} điểm dừng
              </Text>
            )}

            <Button
              type={isPlayingActive ? 'default' : 'primary'}
              icon={isPlayingActive ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
              loading={road.status === 'loading'}
              disabled={!canSimulate && !isPlayingActive}
              onClick={() => {
                if (isPlayingActive) {
                  stopSimulation();
                } else {
                  setFocusState(null);
                  setStepState({ shiftId: shift.id, step: 0 });
                  setSimState({ shiftId: shift.id, enabled: true });
                }
              }}
            >
              {isPlayingActive ? 'Dừng mô phỏng' : 'Mô phỏng xe'}
            </Button>
          </div>

          {road.status === 'failed' && activeWaypoints.length >= 2 && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 8 }}
              message="Không tải được đường bộ từ Valhalla. Bản đồ đang hiển thị đường nối theo thứ tự điểm dừng."
              action={
                onRetryRoad && (
                  <Button size="small" onClick={onRetryRoad}>
                    Thử lại
                  </Button>
                )
              }
            />
          )}

          <div className="automatic-map-legend" aria-label="Chú giải bản đồ">
            <span className="map-legend-item map-legend-depot">
              <BankOutlined /> Kho xuất phát
            </span>
            <ArrowRightOutlined aria-hidden="true" />
            <span className="map-legend-item map-legend-sequence">1 · 2 · 3 · … Điểm dừng</span>
            <span className="map-legend-item map-legend-pickup">Nhận hàng</span>
            <span className="map-legend-item map-legend-delivery">Giao hàng</span>
            {showSimulation && canSimulate && (
              <>
                <span className="map-legend-item map-legend-traveled">Đã đi</span>
                <span className="map-legend-item map-legend-next-leg">Chặng kế tiếp</span>
                <span className="map-legend-item map-legend-pending">Chưa đi</span>
              </>
            )}
          </div>

          <div className="automatic-route-focus">
            <div className="automatic-route-summary">
              <Space wrap size={[10, 4]}>
                <Tag color="processing">
                  Đang xem riêng: <b>{shift.vehicle_plate ?? shift.id}</b>
                </Tag>
                <Text>
                  Xuất bến: <b>{formatDayClock(shift.start_sec)}</b>
                </Text>
                <Text>
                  Tài xế: <b>{driverName}</b>
                </Text>
                {activeDistanceMeters !== undefined && (
                  <Text>
                    Quãng đường: <b>{(activeDistanceMeters / 1000).toFixed(1)} km</b>
                  </Text>
                )}
                <Text>
                  Thời lượng: <b>{formatDuration(shift.end_sec - shift.start_sec)}</b>
                </Text>
                {shift.cost_vnd !== undefined && (
                  <Text>
                    Chi phí: <b>{formatVnd(shift.cost_vnd)}</b>
                  </Text>
                )}
              </Space>
              {onViewAll && (
                <Button size="small" type="text" icon={<CloseOutlined />} onClick={onViewAll}>
                  Xem tất cả
                </Button>
              )}
            </div>

            {shift.stops?.map((stop, i) => stop.splitPart && stop.stop_type === 'DELIVERY' && (
              <div className="split-map-strip" key={i}>
                <strong>Đơn tách {orders.get(stop.order_id)?.code ?? stop.order_id}</strong>
                <button type="button" onClick={() => jumpToStep(i + 1)}>
                  Phần {stop.splitPart.index}/{stop.splitPart.total} · {stop.package_count} kiện
                </button>
                {stop.splitPart.otherVehicles.length > 0 && `Xe khác: ${stop.splitPart.otherVehicles.join(', ')}`}
              </div>
            ))}
            {(shift.stops?.length ?? 0) > 0 && (
              <div className="automatic-route-journey" aria-label="Thứ tự lộ trình">
                <Tooltip title={shortLocation(shift.depot_name ?? 'Kho xuất phát')}>
                  <button
                    type="button"
                    aria-current={activeStepIndex === 0 ? 'step' : undefined}
                    className={`journey-node journey-node-depot ${activeStepIndex === 0 ? 'journey-node-active' : ''}`}
                    onClick={() => jumpToStep(0)}
                  >
                    <BankOutlined />
                    <span>Xuất phát</span>
                  </button>
                </Tooltip>
                {(shift.stops ?? []).map((stop, index) => {
                  const sequence = index + 1;
                  const code = orders.get(stop.order_id)?.code ?? stop.order_id;
                  const label = stop.splitPart ? `T${stop.splitPart.index}/${stop.splitPart.total}` : selectedStopLabels[index] || String(sequence);
                  const tone =
                    stop.transfer_role === 'HANDOFF_OUT'
                      ? 'journey-node-transfer-out'
                      : stop.transfer_role === 'HANDOFF_IN'
                        ? 'journey-node-transfer-in'
                        : stop.stop_type === 'PICKUP'
                          ? 'journey-node-pickup'
                          : 'journey-node-delivery';
                  return (
                    <React.Fragment key={`${shift.id}-step-${sequence}-${stop.order_id}`}>
                      <ArrowRightOutlined className={journeyArrowClass(sequence)} aria-hidden="true" />
                      <Tooltip
                        title={`${stopActionLabel(stop)} ${code} · ${shortLocation(stop.location_name)} (${formatDayClock(stop.at_sec)})`}
                      >
                        <button
                          type="button"
                          aria-label={`${stopActionLabel(stop)} ${code} tại ${shortLocation(stop.location_name)}, điểm dừng ${sequence}`}
                          aria-current={activeStepIndex === sequence ? 'step' : undefined}
                          className={`journey-node ${stop.splitPart ? 'journey-split' : ''} ${tone} ${activeStepIndex === sequence ? 'journey-node-active' : ''}`}
                          onClick={() => jumpToStep(sequence)}
                        >
                          {label}
                        </button>
                      </Tooltip>
                    </React.Fragment>
                  );
                })}
                {(hasReturnLeg || hasSeparateEndLeg) && (
                  <>
                    <ArrowRightOutlined
                      className={journeyArrowClass(totalStopsCount + 1)}
                      aria-hidden="true"
                    />
                    <Tooltip
                      title={shortLocation(shift.end_location?.name ?? shift.depot_name ?? 'Về bến')}
                    >
                      <button
                        type="button"
                        aria-current={activeStepIndex > totalStopsCount ? 'step' : undefined}
                        className={`journey-node journey-node-return ${activeStepIndex > totalStopsCount ? 'journey-node-active' : ''}`}
                        onClick={() => jumpToStep(totalStopsCount + 1)}
                      >
                        <BankOutlined />
                        <span>{hasReturnLeg ? 'Về kho' : 'Kết thúc'}</span>
                      </button>
                    </Tooltip>
                  </>
                )}
              </div>
            )}
          </div>

          <MapboxMap
            height={mapLayoutMode === 'FULL' ? 580 : mapHeightHalf}
            markers={markers}
            routeGeometry={routeGeometry}
            loading={isRoadLoading}
            loadingMessage="Đang tải bản đồ và tuyến đường bộ thực tế…"
            enableSimulation={showSimulation}
            autoPlaySimulation={isSimulating}
            followSimulationVehicle
            showControls
            simulationFocus={simulationFocus}
            simulationMilestonesKm={stopMilestonesKm}
            vehiclePlate={shift.vehicle_plate}
            driverName={driverName}
            onSimulationProgress={syncSimulationStep}
            onSimulationStop={stopSimulation}
            simulationControlsRef={simulationControlsRef}
            onSimulationPlayingChange={setMapPlaying}
            onMarkerClick={handleMarkerClick}
            groupCoincidentStops
            completedStopSequence={showSimulation ? activeStepIndex : 0}
          />
        </Card>
      </div>

      <div
        className="automatic-dispatch-pair-col"
        style={{ display: mapLayoutMode === 'FULL' ? 'none' : 'flex' }}
      >
        {packing ? (
          <FloorPackingVisualizer
            route={activeRoute}
            allRoutes={allRoutes}
            onSelectRoute={onSelectRoute}
            vehicleDimensions={{
              lengthCm: packing.length_cm,
              widthCm: packing.width_cm,
              heightCm: packing.height_cm,
            }}
            stepStates={packing.steps}
            isValid
            maxTopLoadPercent={packing.max_top_load_percent ?? 30}
            selectedStepIndex={activeStepIndex}
            onStepChange={changePackingStep}
            isSimulating={mapPlaying && canSimulate}
            simulationPlayback={
              canSimulate ? { playing: mapPlaying, onToggle: toggleMapPlayback } : undefined
            }
            pairedWithMap={mapLayoutMode === 'HALF'}
            showPackageDetails={false}
          />
        ) : (
          <Card title="Sơ đồ xếp dỡ thùng xe" style={{ width: '100%' }}>
            <Empty description="Chuyến xe này chưa có dữ liệu xếp dỡ 3D chi tiết." />
          </Card>
        )}
      </div>
    </div>
  );
}

export default ShiftPlaybackPair;
