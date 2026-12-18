import React, { useEffect, useRef, useState, useMemo, useCallback, useLayoutEffect, useImperativeHandle } from 'react';
import { Alert, Spin } from 'antd';
import * as maplibregl from 'maplibre-gl';
import { OPERATIONS_MAP_STYLE } from '../utils/operationsMap';
import {
  buildRouteProfile,
  computeZoomAwareProgressIncrement,
  getStepIndexForDistance,
  interpolateAlongRoute,
  RouteProfile,
} from '../utils/geoSimulation';
import { MapSimulationOverlay } from './MapSimulationOverlay';
import type { LoadRestrictionZone } from '../types';

const EMPTY_RESTRICTED_ZONES: LoadRestrictionZone[] = [];

export interface MapMarker {
  id: string;
  latitude: number;
  longitude: number;
  title: string;
  type: 'DEPOT' | 'WAREHOUSE' | 'PICKUP_POINT' | 'STORE' | 'PICKUP' | 'DELIVERY' | 'VEHICLE';
  subtitle?: string;
  sequence?: number;
  stopLabel?: string;
  routeIndex?: number;
  color?: string;
  plateNumber?: string;
  driverName?: string;
}

export const MAP_ROUTE_COLORS = [
  '#2563eb', // Tuyến 1: Xanh dương hoàng gia
  '#059669', // Tuyến 2: Xanh ngọc lục bảo
  '#d97706', // Tuyến 3: Hổ phách
  '#7c3aed', // Tuyến 4: Tím thạch anh
  '#e11d48', // Tuyến 5: Đỏ hồng
  '#0891b2', // Tuyến 6: Xanh lơ cyan
];

export type SimulationPositionSource = 'animation' | 'interaction';
export type MapSimulationControls = { togglePlayback: () => void };

interface MapboxMapProps {
  markers?: MapMarker[];
  routeGeometry?: any; // GeoJSON LineString or FeatureCollection
  connectMarkers?: boolean; // Chỉ tự động vẽ line nối các markers khi được bật tường minh (mặc định false)
  loading?: boolean;
  loadingMessage?: string;
  height?: string | number;
  interactive?: boolean;
  emptyCenter?: [number, number];
  onMarkerClick?: (marker: MapMarker) => void;
  groupCoincidentStops?: boolean;
  completedStopSequence?: number;

  // Realtime Simulation Props
  enableSimulation?: boolean;
  preserveViewport?: boolean;
  gpsTrail?: [number, number][][];
  followGps?: boolean;
  overviewRequest?: number;
  onManualPan?: () => void;
  autoPlaySimulation?: boolean;
  followSimulationVehicle?: boolean;
  showControls?: boolean;
  simulationFocus?: { coordinate: [number, number]; progress: number };
  simulationMilestonesKm?: readonly number[];
  vehiclePlate?: string;
  driverName?: string;
  onSimulationProgress?: (
    progress: number,
    currentCoord: [number, number],
    speedKmh: number,
    traveledKm: number,
    source: SimulationPositionSource,
  ) => void;
  onSimulationStop?: () => void;
  simulationControlsRef?: React.Ref<MapSimulationControls>;
  onSimulationPlayingChange?: (playing: boolean) => void;
  restrictedZones?: LoadRestrictionZone[];
}

const TRUCK_SVG_HTML = `
  <div class="truck-sim-marker-container">
    <div class="truck-sim-radar"></div>
    <div class="truck-sim-badge">
      <span class="plate-text">29H-842.15</span>
      <span class="speed-pill">0 km/h</span>
    </div>
    <div class="truck-sim-rotator">
      <div class="truck-headlight-beam"></div>
      <svg class="truck-sim-svg" viewBox="0 0 36 68" fill="none" xmlns="http://www.w3.org/2000/svg">
        <!-- Bánh xe 4 góc -->
        <rect x="1" y="8" width="4" height="12" rx="2" fill="#0f172a"/>
        <rect x="31" y="8" width="4" height="12" rx="2" fill="#0f172a"/>
        <rect x="1" y="46" width="4" height="12" rx="2" fill="#0f172a"/>
        <rect x="31" y="46" width="4" height="12" rx="2" fill="#0f172a"/>

        <!-- Thân xe thùng tải màu cam nổi bật -->
        <rect x="4" y="20" width="28" height="44" rx="4" fill="#f59e0b" stroke="#d97706" stroke-width="2"/>
        <!-- Rãnh gân thùng xe -->
        <line x1="9" y1="28" x2="27" y2="28" stroke="#fef3c7" stroke-width="1.5" stroke-linecap="round"/>
        <line x1="9" y1="36" x2="27" y2="36" stroke="#fef3c7" stroke-width="1.5" stroke-linecap="round"/>
        <line x1="9" y1="44" x2="27" y2="44" stroke="#fef3c7" stroke-width="1.5" stroke-linecap="round"/>
        <line x1="9" y1="52" x2="27" y2="52" stroke="#fef3c7" stroke-width="1.5" stroke-linecap="round"/>

        <!-- Cabin đầu xe -->
        <path d="M5 20V9C5 6.24 7.24 4 10 4H26C28.76 4 31 6.24 31 9V20H5Z" fill="#1e3a8a"/>
        <!-- Kính chắn gió cong -->
        <path d="M7 15V10C7 7.79 8.79 6 11 6H25C27.21 6 29 7.79 29 10V15H7Z" fill="#67e8f9"/>
        <!-- Gương chiếu hậu -->
        <rect x="0" y="11" width="3" height="5" rx="1" fill="#0f172a"/>
        <rect x="33" y="11" width="3" height="5" rx="1" fill="#0f172a"/>
        <!-- Đèn pha trước công nghệ LED siêu sáng -->
        <circle cx="8" cy="5" r="2" fill="#fef08a"/>
        <circle cx="28" cy="5" r="2" fill="#fef08a"/>
      </svg>
    </div>
  </div>
`;

const DEPOT_SVG_HTML = `
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="m2.5 8.5 9.5-6 9.5 6H2.5ZM4 9.5h16v2H4v-2ZM5.5 18.5h13v2h-13v-2Z" fill="currentColor"/>
    <path d="M7 11.5v7M11 11.5v7M15 11.5v7M19 11.5v7" fill="none" stroke="currentColor" stroke-width="2"/>
  </svg>
`;

const WAREHOUSE_SVG_HTML = `
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M3 9.5 12 4l9 5.5V21H3V9.5Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
    <path d="M7 21v-7h10v7M7 11h2M11 11h2M15 11h2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
  </svg>
`;

const PICKUP_POINT_SVG_HTML = `
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M12 21s6-5.2 6-11a6 6 0 1 0-12 0c0 5.8 6 11 6 11Z" fill="none" stroke="currentColor" stroke-width="2"/>
    <path d="M9 9h6v5H9zM10 7h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
  </svg>
`;

const STORE_SVG_HTML = `
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M4 10v10h16V10M3 10l2-6h14l2 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
    <path d="M8 20v-6h5v6M3 10c0 1.4 1 2.5 2.3 2.5S7.7 11.4 7.7 10c0 1.4 1 2.5 2.3 2.5s2.3-1.1 2.3-2.5c0 1.4 1 2.5 2.4 2.5S17 11.4 17 10c0 1.4 1 2.5 2.3 2.5S21.7 11.4 21.7 10" fill="none" stroke="currentColor" stroke-width="1.5"/>
  </svg>
`;

const ROUTE_COLOR_EXPRESSION = [
  'match',
  ['get', 'routeIndex'],
  ...MAP_ROUTE_COLORS.flatMap((color, index) => [index, color]),
  MAP_ROUTE_COLORS[0],
];

const EMPTY_ROUTE: [number, number][] = [];
const EMPTY_MAP_MARKERS: MapMarker[] = [];
const EMPTY_MILESTONES: readonly number[] = [];
function updateSharedStopPin(pin: HTMLElement, visits: MapMarker[], completed: number) {
  const next = visits.find(visit => (visit.sequence ?? 0) > completed);
  const visit = next ?? visits[visits.length - 1];
  pin.textContent = visit.stopLabel ?? String(visit.sequence);
  pin.classList.toggle('marker-wide-stop-label', (visit.stopLabel?.length ?? 0) > 2);
  pin.dataset.stopType = visit.type;
  pin.dataset.complete = String(!next);
}
const STOP_FOCUS_ZOOM = 13;
const SIMULATION_BASE_ZOOM = 14;

const MapboxMap: React.FC<MapboxMapProps> = ({
  markers = EMPTY_MAP_MARKERS,
  routeGeometry,
  connectMarkers = false,
  loading = false,
  loadingMessage = 'Đang tải bản đồ và tuyến đường bộ…',
  height = '100%',
  interactive = true,
  emptyCenter,
  onMarkerClick,
  groupCoincidentStops = false,
  completedStopSequence = 0,
  enableSimulation = false,
  preserveViewport = false,
  gpsTrail, followGps = false, overviewRequest = 0, onManualPan,
  autoPlaySimulation = false,
  followSimulationVehicle = false,
  showControls = true,
  simulationFocus,
  simulationMilestonesKm = EMPTY_MILESTONES,
  vehiclePlate = 'Xe mô phỏng',
  driverName = 'Tài xế',
  onSimulationProgress,
  onSimulationStop,
  simulationControlsRef,
  onSimulationPlayingChange,
  restrictedZones = EMPTY_RESTRICTED_ZONES,
}) => {
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const initialEmptyCenterRef = useRef(emptyCenter);
  const mapContainer = useRef<HTMLDivElement>(null);
  const [mapLoadError, setMapLoadError] = useState(false);
  const [isMapReady, setIsMapReady] = useState(false);
  const lastOverview = useRef(overviewRequest);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const zonePopupRef = useRef<maplibregl.Popup | null>(null);
  const sharedStopsRef = useRef<{ pin: HTMLElement; visits: MapMarker[] }[]>([]);
  const completedStopRef = useRef(completedStopSequence);
  useLayoutEffect(() => {
    completedStopRef.current = completedStopSequence;
    sharedStopsRef.current.forEach(({ pin, visits }) => updateSharedStopPin(pin, visits, completedStopSequence));
  }, [completedStopSequence]);
  const truckMarkerRef = useRef<maplibregl.Marker | null>(null);
  const truckElementRef = useRef<HTMLDivElement | null>(null);
  const simulationFocusRef = useRef(simulationFocus);
  const initialMarkersRef = useRef(markers);

  // Simulation State
  const [isPlaying, setIsPlaying] = useState<boolean>(autoPlaySimulation && !prefersReducedMotion);
  const [progress, setProgress] = useState<number>(0);
  const [speedMultiplier, setSpeedMultiplier] = useState<number>(1);
  const [isFollowingVehicle, setIsFollowingVehicle] = useState<boolean>(followSimulationVehicle);

  useEffect(() => {
    setIsFollowingVehicle(followSimulationVehicle);
  }, [followSimulationVehicle]);

  const progressRef = useRef<number>(0);
  const isPlayingRef = useRef<boolean>(autoPlaySimulation && !prefersReducedMotion);
  const speedMultiplierRef = useRef<number>(1);
  const animationFrameRef = useRef<number | null>(null);
  const lastTimestampRef = useRef<number | null>(null);
  const lastProgressUpdateRef = useRef<number>(0);
  const hasFramedRouteRef = useRef(false);
  const hasManualZoomRef = useRef(false);
  const simulationIdentity = `${vehiclePlate}:${driverName}`;
  const previousSimulationIdentityRef = useRef(simulationIdentity);

  useEffect(() => {
    speedMultiplierRef.current = speedMultiplier;
  }, [speedMultiplier]);

  useEffect(() => {
    simulationFocusRef.current = simulationFocus;
  }, [simulationFocus]);

  useEffect(() => {
    initialMarkersRef.current = markers;
  }, [markers]);

  // Extract flat coordinates array for route profile
  const routeCoordinates = useMemo<[number, number][]>(() => {
    if (routeGeometry) {
      if (routeGeometry.type === 'LineString' && Array.isArray(routeGeometry.coordinates) && routeGeometry.coordinates.length > 1) {
        return routeGeometry.coordinates;
      }

      if (routeGeometry.type === 'Feature' && routeGeometry.geometry?.type === 'LineString' && Array.isArray(routeGeometry.geometry.coordinates) && routeGeometry.geometry.coordinates.length > 1) {
        return routeGeometry.geometry.coordinates;
      }

      if (routeGeometry.type === 'FeatureCollection' && Array.isArray(routeGeometry.features)) {
        // Ưu tiên Feature LineString có coordinates hợp lệ
        const lineFeature = routeGeometry.features.find(
          (f: any) =>
            f.geometry?.type === 'LineString' &&
            Array.isArray(f.geometry.coordinates) &&
            f.geometry.coordinates.length > 1,
        );
        if (lineFeature) {
          return lineFeature.geometry.coordinates;
        }
      }
    }

    if (connectMarkers && markers && markers.length >= 2) {
      return markers.map((m) => [m.longitude, m.latitude] as [number, number]);
    }

    return EMPTY_ROUTE;
  }, [routeGeometry, markers, connectMarkers]);

  const allRouteCoordinates = useMemo<[number, number][]>(() => {
    if (routeGeometry?.type === 'FeatureCollection' && Array.isArray(routeGeometry.features)) {
      return routeGeometry.features.flatMap((feature: any) =>
        feature.geometry?.type === 'LineString' && Array.isArray(feature.geometry.coordinates)
          ? feature.geometry.coordinates
          : [],
      );
    }
    return routeCoordinates;
  }, [routeGeometry, routeCoordinates]);

  const routeProfile = useMemo<RouteProfile>(() => {
    return buildRouteProfile(routeCoordinates);
  }, [routeCoordinates]);

  // Khởi tạo bản đồ ở góc nhìn phẳng (pitch = 0, bearing = 0).
  useEffect(() => {
    if (loading || !mapContainer.current) return;

    setMapLoadError(false);
    setIsMapReady(false);

    const initialMarkers = initialMarkersRef.current;
    const initialCenter: [number, number] =
      routeCoordinates.length > 0
        ? [routeCoordinates[0][0], routeCoordinates[0][1]]
        : initialMarkers.length > 0
          ? [initialMarkers[0].longitude, initialMarkers[0].latitude]
          : initialEmptyCenterRef.current ?? [105.854, 21.0283];

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: mapContainer.current,
        style: OPERATIONS_MAP_STYLE,
        center: initialCenter,
        zoom: 11,
        pitch: 0,
        bearing: 0,
        interactive,
      });
    } catch {
      setMapLoadError(true);
      return;
    }

    if (interactive) {
      map.addControl(new maplibregl.NavigationControl(), 'top-right');
      map.addControl(new maplibregl.FullscreenControl(), 'top-right');
    }

    mapRef.current = map;
    hasFramedRouteRef.current = false;
    hasManualZoomRef.current = false;
    const rememberManualZoom = (event: maplibregl.MapEventType['zoomstart']) => {
      if ('originalEvent' in event && event.originalEvent) hasManualZoomRef.current = true;
    };
    const handleZoneEnter = () => {
      const canvas = map.getCanvas?.();
      if (canvas) canvas.style.cursor = 'pointer';
    };
    const handleZoneLeave = () => {
      const canvas = map.getCanvas?.();
      if (canvas) canvas.style.cursor = '';
    };
    const handleZoneClick = (event: maplibregl.MapLayerMouseEvent) => {
      const props = event.features?.[0]?.properties;
      if (!props) return;
      zonePopupRef.current?.remove();

      const popupEl = document.createElement('div');
      popupEl.className = 'map-zone-popup';
      popupEl.style.padding = '4px 6px';
      popupEl.style.fontSize = '12px';

      const nameEl = document.createElement('div');
      nameEl.style.fontWeight = '600';
      nameEl.style.color = '#b91c1c';
      nameEl.textContent = String(props.name || 'Vùng cấm tải');
      popupEl.appendChild(nameEl);

      const limitEl = document.createElement('div');
      limitEl.style.color = '#334155';
      limitEl.style.marginTop = '2px';
      const maxKg = Number(props.maxPayloadKg);
      limitEl.textContent = Number.isFinite(maxKg)
        ? `Hạn chế xe > ${maxKg.toLocaleString('vi-VN')} kg`
        : 'Hạn chế xe tải theo giờ';
      popupEl.appendChild(limitEl);

      if (props.curfewSummary) {
        const windowEl = document.createElement('div');
        windowEl.style.color = '#64748b';
        windowEl.style.marginTop = '2px';
        windowEl.textContent = `Khung giờ cấm: ${String(props.curfewSummary)}`;
        popupEl.appendChild(windowEl);
      }

      zonePopupRef.current = new maplibregl.Popup({ offset: 8 })
        .setLngLat(event.lngLat)
        .setDOMContent(popupEl)
        .addTo(map);
    };
    const handleMapError = () => {
      setMapLoadError(true);
      setIsMapReady(true);
    };
    const handleMapLoad = () => {
      setMapLoadError(false);
      setIsMapReady(true);
    };
    map.on('error', handleMapError);
    map.on('style.load', handleMapLoad);
    map.on('load', handleMapLoad);
    if (map.isStyleLoaded()) {
      handleMapLoad();
    }
    map.on('zoomstart', rememberManualZoom);
    map.on('mouseenter', 'restricted-zones-fill', handleZoneEnter);
    map.on('mouseleave', 'restricted-zones-fill', handleZoneLeave);
    map.on('click', 'restricted-zones-fill', handleZoneClick);

    const resizeObserver = new ResizeObserver(() => {
      map.resize();
    });
    if (mapContainer.current) {
      resizeObserver.observe(mapContainer.current);
    }

    return () => {
      map.off('error', handleMapError);
      map.off('style.load', handleMapLoad);
      map.off('load', handleMapLoad);
      map.off('zoomstart', rememberManualZoom);
      map.off('mouseenter', 'restricted-zones-fill', handleZoneEnter);
      map.off('mouseleave', 'restricted-zones-fill', handleZoneLeave);
      map.off('click', 'restricted-zones-fill', handleZoneClick);
      zonePopupRef.current?.remove();
      zonePopupRef.current = null;
      resizeObserver.disconnect();
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
      markersRef.current.forEach((marker) => marker.remove());
      markersRef.current = [];
      truckMarkerRef.current?.remove();
      truckMarkerRef.current = null;
      truckElementRef.current = null;
      lastTimestampRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, [interactive, routeCoordinates, loading]);

  // Reset tiến độ xe khi đổi tuyến / xe
  useEffect(() => {
    setProgress(0);
    progressRef.current = 0;
    lastTimestampRef.current = null;
    const shouldPlay = enableSimulation && autoPlaySimulation && !prefersReducedMotion;
    setIsPlaying(shouldPlay);
    isPlayingRef.current = shouldPlay;
  }, [routeCoordinates, enableSimulation, autoPlaySimulation, prefersReducedMotion]);

  // Một phiên mô phỏng chỉ thuộc về đúng một cặp xe - tài xế.
  useEffect(() => {
    const identityChanged = previousSimulationIdentityRef.current !== simulationIdentity;
    previousSimulationIdentityRef.current = simulationIdentity;

    if (!identityChanged || !enableSimulation) return;

    setIsPlaying(false);
    isPlayingRef.current = false;
    lastTimestampRef.current = null;
    onSimulationStop?.();
  }, [enableSimulation, onSimulationStop, simulationIdentity]);

  // Vẽ Tuyến đường và Markers
  useEffect(() => {
    const map = mapRef.current;
    if (loading || !map) return;

    // Xóa markers cũ
    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];

    const bounds = new maplibregl.LngLatBounds();

    sharedStopsRef.current = [];
    const markerGroups = new Map<string, MapMarker[]>();
    markers.forEach((marker, index) => {
      const canGroup = groupCoincidentStops && (marker.type === 'PICKUP' || marker.type === 'DELIVERY')
        && marker.sequence !== undefined;
      const key = canGroup
        ? `stop:${marker.longitude.toFixed(6)},${marker.latitude.toFixed(6)}`
        : `marker:${index}`;
      const group = markerGroups.get(key);
      if (group) group.push(marker);
      else markerGroups.set(key, [marker]);
    });

    // Thêm markers mới
    markerGroups.forEach((visits) => {
      visits.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
      const marker = visits[0];
      const sharedStop = visits.length > 1;
      const title = sharedStop
        ? `Các điểm dừng ${visits.map(visit => visit.sequence).join(', ')}`
        : marker.title;
      // Wrapper gốc cho MapLibre GL JS quản lý vị trí pixel tuyệt đối
      const el = document.createElement('div');
      el.className = 'tms-map-marker-container';

      // Pin nội dung trực quan bên trong (độc lập với transform định vị của MapLibre)
      const pin = document.createElement('div');
      pin.className = `custom-marker-pin ${sharedStop ? 'marker-shared-stop' : `marker-${marker.type.toLowerCase()}`}`;
      pin.setAttribute('role', 'button');
      pin.setAttribute('aria-label', sharedStop ? title : [title, marker.subtitle].filter(Boolean).join('. '));
      if (!sharedStop) pin.title = title;
      pin.tabIndex = 0;

      const routeColor =
        marker.color ||
        (marker.routeIndex !== undefined
          ? MAP_ROUTE_COLORS[marker.routeIndex % MAP_ROUTE_COLORS.length]
          : '#2563eb');
      const isNetworkPoint = ['DEPOT', 'WAREHOUSE', 'PICKUP_POINT', 'STORE'].includes(marker.type);
      pin.style.borderColor = isNetworkPoint ? '#ffffff' : routeColor;
      pin.style.borderWidth = '3px';
      pin.style.boxShadow = `0 3px 8px rgba(0, 0, 0, 0.35), 0 0 0 1px rgba(255,255,255,0.85)`;

      if (sharedStop) {
        updateSharedStopPin(pin, visits, completedStopRef.current);
        sharedStopsRef.current.push({ pin, visits });
      } else if (marker.type === 'DEPOT') {
        pin.innerHTML = DEPOT_SVG_HTML;
      } else if (marker.type === 'VEHICLE' && preserveViewport) {
        pin.style.background = routeColor;
        pin.style.borderColor = 'white';
        pin.innerHTML = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 17V5h12v12H8m7-8h4l3 4v4h-2m-5 0h1"/><circle cx="6" cy="17" r="2"/><circle cx="18" cy="17" r="2"/></svg>';
      } else if (marker.type === 'WAREHOUSE') {
        pin.innerHTML = WAREHOUSE_SVG_HTML;
      } else if (marker.type === 'PICKUP_POINT') {
        pin.innerHTML = PICKUP_POINT_SVG_HTML;
      } else if (marker.type === 'STORE') {
        pin.innerHTML = STORE_SVG_HTML;
      } else {
        pin.classList.toggle('marker-wide-stop-label', (marker.stopLabel?.length ?? 0) > 2);
        pin.textContent = marker.stopLabel ?? (marker.sequence
          ? String(marker.sequence)
          : marker.type === 'PICKUP' ? 'N' : 'G');
      }

      el.appendChild(pin);

      if (sharedStop) {
        el.classList.add('map-shared-stop');
        const stopList = document.createElement('div');
        stopList.className = 'map-shared-stop-list';
        const setOpen = (open: boolean) => {
          stopList.hidden = !open;
          pin.setAttribute('aria-expanded', String(open));
        };
        setOpen(false);
        visits.forEach(visit => {
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.stopType = visit.type;
          button.textContent = visit.stopLabel ?? String(visit.sequence);
          button.title = visit.stopLabel === undefined
            ? `${visit.type === 'PICKUP' ? 'Nhận hàng' : 'Giao hàng'}${visit.subtitle ? ` · ${visit.subtitle}` : ''}`
            : [visit.title, visit.subtitle].filter(Boolean).join(' · ');
          button.setAttribute('aria-label', `Điểm ${visit.sequence} · ${button.title}`);
          button.addEventListener('click', event => {
            event.stopPropagation();
            setOpen(false);
            onMarkerClick?.(visit);
          });
          stopList.appendChild(button);
        });
        el.appendChild(stopList);
        el.addEventListener('mouseenter', () => setOpen(true));
        el.addEventListener('mouseleave', () => {
          if (!stopList.contains(document.activeElement)) setOpen(false);
        });
        el.addEventListener('focusout', event => {
          if (!(event.relatedTarget instanceof Node) || !el.contains(event.relatedTarget)) setOpen(false);
        });
        pin.addEventListener('click', event => {
          event.stopPropagation();
          setOpen(true);
        });
        el.addEventListener('keydown', event => {
          if (event.key === 'Escape') {
            if (stopList.hidden) return;
            event.stopPropagation();
            pin.focus();
            setOpen(false);
          } else if (event.target === pin && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            setOpen(true);
            stopList.querySelector('button')?.focus();
          }
        });
        markersRef.current.push(new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([marker.longitude, marker.latitude]).addTo(map));
        bounds.extend([marker.longitude, marker.latitude]);
        return;
      }

      const popupContent = document.createElement('div');
      popupContent.className = 'map-popup';
      popupContent.style.padding = '4px';

      if (marker.plateNumber) {
        const vehicleBadge = document.createElement('div');
        vehicleBadge.style.display = 'inline-block';
        vehicleBadge.style.padding = '2px 6px';
        vehicleBadge.style.borderRadius = '4px';
        vehicleBadge.style.fontSize = '10px';
        vehicleBadge.style.fontWeight = 'bold';
        vehicleBadge.style.color = '#ffffff';
        vehicleBadge.style.backgroundColor = routeColor;
        vehicleBadge.style.marginBottom = '4px';
        vehicleBadge.textContent = `${marker.plateNumber} · ${marker.driverName || 'Tài xế'}`;
        popupContent.appendChild(vehicleBadge);
      }

      const popupTitle = document.createElement('div');
      popupTitle.style.fontWeight = 'bold';
      popupTitle.style.fontSize = '12px';
      popupTitle.textContent = title;
      popupContent.appendChild(popupTitle);

      if (marker.subtitle) {
        const subtitle = document.createElement('div');
        subtitle.style.fontSize = '11px';
        subtitle.style.color = '#475569';
        subtitle.style.marginTop = '2px';
        subtitle.textContent = marker.subtitle;
        popupContent.appendChild(subtitle);
      }

      const popup = new maplibregl.Popup({ offset: 25 }).setDOMContent(popupContent);

      const m = new maplibregl.Marker({
        element: el,
        anchor: 'center',
      })
        .setLngLat([marker.longitude, marker.latitude])
        .setPopup(popup)
        .addTo(map);

      el.addEventListener('click', () => onMarkerClick?.(marker));
      el.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        m.togglePopup();
        onMarkerClick?.(marker);
      });
      markersRef.current.push(m);
      bounds.extend([marker.longitude, marker.latitude]);
    });

    // Cài đặt các layer đường
    function setupRouteLayers() {
      if (!map) return;

      const showAllRoutes = !enableSimulation && routeGeometry?.type === 'FeatureCollection';
      const geojsonData = showAllRoutes
        ? routeGeometry
        : routeCoordinates.length > 1
          ? {
              type: 'Feature',
              properties: { routeIndex: 0 },
              geometry: {
                type: 'LineString',
                coordinates: routeCoordinates,
              },
            }
          : { type: 'FeatureCollection', features: [] };

      // 0. Lớp vùng cấm tải theo giờ (hiển thị dưới các tuyến đường)
      const activeZones = (restrictedZones || []).filter((z) => z.active && Array.isArray(z.polygon));
      if (activeZones.length === 0) {
        zonePopupRef.current?.remove();
        zonePopupRef.current = null;
      }
      const zoneGeoJson = {
        type: 'FeatureCollection',
        features: activeZones.map((zone) => ({
          type: 'Feature',
          properties: {
            id: zone.id,
            name: zone.name,
            maxPayloadKg: zone.maxPayloadKg,
            curfewSummary: (zone.curfewWindows || [])
              .map((w) => `${w.startTime}–${w.endTime}`)
              .join(', '),
          },
          geometry: { type: 'Polygon', coordinates: zone.polygon },
        })),
      };
      if (map.getSource('restricted-zones')) {
        (map.getSource('restricted-zones') as maplibregl.GeoJSONSource).setData(zoneGeoJson as any);
      } else if (activeZones.length > 0) {
        map.addSource('restricted-zones', {
          type: 'geojson',
          data: zoneGeoJson as any,
        });
        const beforeRouteLayer = map.getLayer('route-line-bg') ? 'route-line-bg' : undefined;
        map.addLayer(
          {
            id: 'restricted-zones-fill',
            type: 'fill',
            source: 'restricted-zones',
            paint: {
              'fill-color': '#ef4444',
              'fill-opacity': 0.12,
            },
          },
          beforeRouteLayer,
        );
        map.addLayer(
          {
            id: 'restricted-zones-outline',
            type: 'line',
            source: 'restricted-zones',
            paint: {
              'line-color': '#dc2626',
              'line-width': 2,
              'line-dasharray': [4, 3],
            },
          },
          beforeRouteLayer,
        );
      }

      // 1. Tuyến đường nền (Đoạn chưa chạy tới: màu xám nhạt nếu đang mô phỏng, hoặc màu xanh nếu tĩnh)
      if (map.getSource('route')) {
        (map.getSource('route') as maplibregl.GeoJSONSource).setData(geojsonData as any);
      } else if (routeCoordinates.length > 1) {
        map.addSource('route', {
          type: 'geojson',
          data: geojsonData as any,
        });

        map.addLayer({
          id: 'route-line-bg',
          type: 'line',
          source: 'route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#ffffff',
            'line-width': 8,
            'line-opacity': 0.9,
          },
        });

        map.addLayer({
          id: 'route-line',
          type: 'line',
          source: 'route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': enableSimulation
              ? '#94a3b8'
              : showAllRoutes
                ? (ROUTE_COLOR_EXPRESSION as any)
                : MAP_ROUTE_COLORS[0],
            'line-width': 5,
            'line-opacity': enableSimulation ? 0.65 : 0.85,
          },
        });
      }

      // Cập nhật màu route-line nếu source đã có sẵn
      if (map.getLayer('route-line')) {
        map.setPaintProperty(
          'route-line',
          'line-color',
          enableSimulation
            ? '#94a3b8'
            : showAllRoutes
              ? (ROUTE_COLOR_EXPRESSION as any)
              : MAP_ROUTE_COLORS[0],
        );
        map.setPaintProperty(
          'route-line',
          'line-opacity',
          enableSimulation ? 0.65 : 0.85,
        );
      }

      // 2. Tuyến đường đã đi qua (CHẠY TỚI ĐÂU ĐỔI MÀU TỚI ĐÓ)
      const emptyLine = { type: 'FeatureCollection' as const, features: [] };

      if (!map.getSource('next-route') && routeCoordinates.length > 1) {
        map.addSource('next-route', { type: 'geojson', data: emptyLine });
      } else if (!enableSimulation) {
        map.getSource<maplibregl.GeoJSONSource>('next-route')?.setData(emptyLine);
      }

      if (map.getSource('traveled-route')) {
        if (!enableSimulation) map.getSource<maplibregl.GeoJSONSource>('traveled-route')?.setData(emptyLine);
      } else if (routeCoordinates.length > 1 || gpsTrail) {
        map.addSource('traveled-route', {
          type: 'geojson',
          data: emptyLine,
        });

        // Vệt phát sáng neon bên dưới
        map.addLayer({
          id: 'traveled-route-glow',
          type: 'line',
          source: 'traveled-route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#34d399',
            'line-width': 12,
            'line-opacity': 0.45,
            'line-blur': 3,
          },
        });

        // Đường đã chạy qua đổi thành màu xanh ngọc lục bảo rực rỡ
        map.addLayer({
          id: 'traveled-route-line',
          type: 'line',
          source: 'traveled-route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#059669', // Xanh ngọc lục bảo rực rỡ
            'line-width': 6.5,
            'line-opacity': 1.0,
          },
        });
      }

      if (map.getSource('next-route') && !map.getLayer('next-route-line')) {
        map.addLayer({
          id: 'next-route-line',
          type: 'line',
          source: 'next-route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': '#b45309', 'line-width': 6.5, 'line-dasharray': [2, 1.2] },
        });
      }

      if (gpsTrail && !enableSimulation) {
        map.getSource<maplibregl.GeoJSONSource>('traveled-route')?.setData({
          type: 'MultiLineString', coordinates: gpsTrail,
        });
        gpsTrail.forEach(line => line.forEach(p => bounds.extend(p)));
      }
      allRouteCoordinates.forEach((coordinate) => bounds.extend(coordinate));
      if (overviewRequest !== lastOverview.current) {
        lastOverview.current = overviewRequest;
        hasFramedRouteRef.current = false;
      }

      if (!simulationFocusRef.current && ((!enableSimulation && !preserveViewport) || !hasFramedRouteRef.current) && !bounds.isEmpty()) {
        hasFramedRouteRef.current = true;
        map.fitBounds(bounds, { padding: 50, maxZoom: 14.5, duration: 1000 });
      }
      setIsMapReady(true);
    }

    if (map.getSource('route') || map.isStyleLoaded()) {
      setupRouteLayers();
    } else {
      let settled = false;
      const onStyleOrLoad = () => {
        if (settled) return;
        settled = true;
        map.off('style.load', onStyleOrLoad);
        map.off('load', onStyleOrLoad);
        setupRouteLayers();
      };
      map.once('style.load', onStyleOrLoad);
      map.once('load', onStyleOrLoad);
      return () => {
        settled = true;
        map.off('style.load', onStyleOrLoad);
        map.off('load', onStyleOrLoad);
      };
    }
  }, [
    loading,
    markers,
    routeGeometry,
    routeCoordinates,
    allRouteCoordinates,
    onMarkerClick,
    groupCoincidentStops,
    enableSimulation,
    preserveViewport,
    gpsTrail, overviewRequest,
    restrictedZones,
  ]);

  const vehicle = followGps ? markers.find(m => m.type === 'VEHICLE') : undefined;
  const vehicleLng = vehicle?.longitude, vehicleLat = vehicle?.latitude;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !isMapReady || vehicleLng == null || vehicleLat == null) return;
    map.easeTo({ center: [vehicleLng, vehicleLat], zoom: Math.max(14, map.getZoom()), duration: 650 });
  }, [isMapReady, vehicleLng, vehicleLat, routeCoordinates]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !followGps || !onManualPan) return;
    map.on('dragstart', onManualPan);
    return () => { map.off('dragstart', onManualPan); };
  }, [followGps, onManualPan, routeCoordinates, loading]);

  // Cập nhật vị trí xe và các đoạn đường theo tiến độ mô phỏng.
  const updateTruckPosition = useCallback(
    (currentProg: number, refreshTrail = true, source: SimulationPositionSource | null = 'interaction') => {
      const map = mapRef.current;
      const truck = truckMarkerRef.current;
      const truckEl = truckElementRef.current;
      if (!map || !truck || !truckEl || routeProfile.totalDistanceKm === 0) return;

      const { coord, bearing, traveledKm, segmentIndex } = interpolateAlongRoute(
        routeProfile,
        currentProg,
      );

      // Cập nhật vị trí chiếc xe
      truck.setLngLat(coord);

      // Xoay đầu xe theo góc cua của con đường (bearing)
      const rotator = truckEl.querySelector('.truck-sim-rotator') as HTMLElement;
      if (rotator) {
        rotator.style.transform = `rotate(${bearing}deg)`;
      }

      // Giả lập tốc độ xe dao động tự nhiên quanh 45-55 km/h
      const simulatedSpeed = isPlayingRef.current
        ? Math.round(45 + Math.sin(currentProg * 50) * 8 + Math.random() * 3)
        : 0;
      const speedPill = truckEl.querySelector('.speed-pill');
      if (speedPill) {
        speedPill.textContent = `${simulatedSpeed} km/h`;
      }

      // ĐỔI MÀU ĐƯỜNG: Vệt đường đã đi qua (traveled-route) dài ra đến đúng vị trí của chiếc xe
      const traveledSource = refreshTrail
        ? map.getSource<maplibregl.GeoJSONSource>('traveled-route')
        : undefined;
      if (traveledSource) {
        const traveledCoordinates = routeProfile.coordinates.slice(0, segmentIndex + 1);
        traveledCoordinates.push(coord);
        traveledSource.setData({
          type: 'Feature',
          properties: null,
          geometry: {
            type: 'LineString',
            coordinates: traveledCoordinates,
          },
        });
      }

      if (refreshTrail) {
        const nextSource = map.getSource<maplibregl.GeoJSONSource>('next-route');
        if (nextSource) {
          const nextIndex = getStepIndexForDistance(simulationMilestonesKm, traveledKm);
          const nextKm = simulationMilestonesKm[nextIndex] ?? routeProfile.totalDistanceKm;
          if (simulationMilestonesKm.length === 0 || nextKm <= traveledKm + 1e-9) {
            nextSource.setData({ type: 'FeatureCollection', features: [] });
          } else {
            const next = interpolateAlongRoute(routeProfile, nextKm / routeProfile.totalDistanceKm);
            const firstVertex = routeProfile.cumulativeDistances[segmentIndex + 1] <= traveledKm + 1e-9
              ? segmentIndex + 2
              : segmentIndex + 1;
            nextSource.setData({
              type: 'Feature',
              properties: null,
              geometry: {
                type: 'LineString',
                coordinates: [coord, ...routeProfile.coordinates.slice(firstVertex, next.segmentIndex + 1), next.coord],
              },
            });
          }
        }
      }

      if (source) onSimulationProgress?.(currentProg, coord, simulatedSpeed, traveledKm, source);
      return coord;
    },
    [routeProfile, onSimulationProgress, simulationMilestonesKm],
  );

  // Tạo và quản lý Truck Marker (Xe luôn luôn hiện diện trên tuyến đường)
  useEffect(() => {
    const map = mapRef.current;
    const start = simulationFocus?.coordinate ?? routeCoordinates[0];
    if (!map || !start || (!simulationFocus && (!enableSimulation || routeCoordinates.length < 2))) {
      if (truckMarkerRef.current) {
        truckMarkerRef.current.remove();
        truckMarkerRef.current = null;
      }
      return;
    }

    if (!truckMarkerRef.current) {
      const containerEl = document.createElement('div');
      containerEl.innerHTML = TRUCK_SVG_HTML;
      const truckElement = containerEl.firstElementChild as HTMLDivElement;
      truckElementRef.current = truckElement;

      // Gán biển số
      const plateTextEl = truckElement.querySelector('.plate-text');
      if (plateTextEl) {
        plateTextEl.textContent = vehiclePlate;
      }

      const marker = new maplibregl.Marker({
        element: truckElement,
        rotationAlignment: 'viewport',
        pitchAlignment: 'viewport',
      })
        .setLngLat(start)
        .addTo(map);

      truckMarkerRef.current = marker;
    } else {
      // Cập nhật lại biển số nếu đổi xe
      const plateTextEl = truckElementRef.current?.querySelector('.plate-text');
      if (plateTextEl) {
        plateTextEl.textContent = vehiclePlate;
      }
    }

    if (!simulationFocus) updateTruckPosition(progressRef.current);

    const refreshAfterLoad = () => updateTruckPosition(progressRef.current, true, null);
    if (!map.getSource('route') && !map.isStyleLoaded()) {
      map.once('load', refreshAfterLoad);
      return () => { map.off('load', refreshAfterLoad); };
    }
  }, [enableSimulation, routeCoordinates, vehiclePlate, updateTruckPosition, simulationFocus]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !simulationFocus) return;

    isPlayingRef.current = false;
    setIsPlaying(false);
    lastTimestampRef.current = null;
    progressRef.current = simulationFocus.progress;
    setProgress(simulationFocus.progress);
    updateTruckPosition(simulationFocus.progress, true, null);
    const center = routeProfile.totalDistanceKm > 0
      ? interpolateAlongRoute(routeProfile, simulationFocus.progress).coord
      : simulationFocus.coordinate;
    markersRef.current.forEach((marker) => marker.getPopup()?.remove());
    truckMarkerRef.current?.setLngLat(center);
    map.easeTo({
      center,
      ...(hasManualZoomRef.current ? {} : { zoom: STOP_FOCUS_ZOOM }),
      duration: prefersReducedMotion ? 0 : 450,
    });
  }, [simulationFocus, routeProfile, interactive, prefersReducedMotion, updateTruckPosition]);

  // Animation Loop chạy mô phỏng 60 FPS
  useEffect(() => {
    if (!enableSimulation || routeProfile.totalDistanceKm === 0) return;

    const animate = (timestamp: number) => {
      // A slow frame or a background tab should not make the truck leap ahead.
      const deltaSeconds = Math.min(timestamp - (lastTimestampRef.current ?? timestamp), 50) / 1000;
      lastTimestampRef.current = timestamp;

      if (isPlayingRef.current && routeProfile.totalDistanceKm > 0) {
        const map = mapRef.current;
        const cameraZoom = map?.getZoom() ?? SIMULATION_BASE_ZOOM;
        const progressIncrement = computeZoomAwareProgressIncrement({
          routeProfile,
          cameraZoom,
          deltaSeconds,
          speedMultiplier: speedMultiplierRef.current,
        });

        let nextProgress = progressRef.current + progressIncrement;
        if (nextProgress >= 1) {
          nextProgress = 1;
          isPlayingRef.current = false;
          setIsPlaying(false);
        }

        const refreshTrail = timestamp - lastProgressUpdateRef.current >= 100 || nextProgress === 1;
        if (refreshTrail) {
          setProgress(nextProgress);
          lastProgressUpdateRef.current = timestamp;
        }
        progressRef.current = nextProgress;
        const center = updateTruckPosition(nextProgress, refreshTrail, 'animation');
        // jumpTo would interrupt MapLibre's zoom animation, including the +/− controls.
        if (isFollowingVehicle && center && map && !map.isZooming()) {
          map.jumpTo({ center });
        }
      }

      animationFrameRef.current = requestAnimationFrame(animate);
    };

    animationFrameRef.current = requestAnimationFrame(animate);

    return () => {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
    };
  }, [enableSimulation, isFollowingVehicle, routeProfile, updateTruckPosition]);

  // Handlers
  const handleSeek = (val: number) => {
    setProgress(val);
    progressRef.current = val;
    updateTruckPosition(val);
  };

  const handleReset = () => {
    isPlayingRef.current = true;
    setIsPlaying(true);
    setProgress(0);
    progressRef.current = 0;
    updateTruckPosition(0);
  };

  const handleTogglePlay = () => {
    if (!isPlayingRef.current && progressRef.current >= 1) {
      handleReset();
      return;
    }
    isPlayingRef.current = !isPlayingRef.current;
    setIsPlaying(isPlayingRef.current);
    updateTruckPosition(progressRef.current);
  };

  useImperativeHandle(simulationControlsRef, () => ({ togglePlayback: handleTogglePlay }));
  useEffect(() => {
    onSimulationPlayingChange?.(isPlaying);
  }, [isPlaying, onSimulationPlayingChange]);

  const containerHeight = typeof height === 'number' ? `${height}px` : height;

  return (
    <div
      className="tms-map-shell"
      style={{
        height: containerHeight,
      }}
    >
      {loading ? (
        <div className="tms-map-loading-box" role="status" aria-live="polite">
          <Spin size="large" />
          <span>{loadingMessage}</span>
        </div>
      ) : (
        <>
          <div
            ref={mapContainer}
            style={{
              width: '100%',
              height: '100%',
              position: 'relative',
              opacity: isMapReady ? 1 : 0,
              transition: 'opacity 180ms ease',
            }}
          />
          {!isMapReady && !mapLoadError && (
            <div className="tms-map-loading-overlay" role="status" aria-live="polite">
              <Spin size="large" />
              <span>{loadingMessage}</span>
            </div>
          )}
        </>
      )}

      {!loading && mapLoadError && (
        <Alert
          type="error"
          showIcon
          message="Không tải được bản đồ nền. Kiểm tra kết nối rồi thử lại."
          style={{ position: 'absolute', top: 12, left: 12, right: 56 }}
        />
      )}
      {!loading && !mapLoadError && enableSimulation && showControls && routeProfile.totalDistanceKm > 0 && (
        <MapSimulationOverlay
          isPlaying={isPlaying}
          progress={progress}
          speedMultiplier={speedMultiplier}
          followVehicle={isFollowingVehicle}
          traveledDistanceKm={progress * routeProfile.totalDistanceKm}
          totalDistanceKm={routeProfile.totalDistanceKm}
          vehiclePlate={vehiclePlate}
          driverName={driverName}
          onTogglePlay={handleTogglePlay}
          onSeek={handleSeek}
          onReset={handleReset}
          onChangeSpeed={setSpeedMultiplier}
          onToggleFollow={() => setIsFollowingVehicle(prev => !prev)}
        />
      )}
    </div>
  );
};

export default React.memo(MapboxMap);
