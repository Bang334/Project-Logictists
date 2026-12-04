import { useEffect, useMemo, useState } from 'react';
import { mapboxApi } from '../api/client';
import type { OrderJourneyLeg } from '../utils/orderDeliverySchedule';
import MapboxMap, { type MapMarker } from './MapboxMap';

type Coordinate = [number, number];

interface Props {
  legs: readonly OrderJourneyLeg[];
  height?: number;
  interactive?: boolean;
  showControls?: boolean;
}

function sameCoordinate(a?: Coordinate, b?: Coordinate) {
  return Boolean(a && b && a[0] === b[0] && a[1] === b[1]);
}

function dedupeWaypoints(waypoints: readonly Coordinate[]): Coordinate[] {
  const result: Coordinate[] = [];
  for (const point of waypoints) {
    if (!sameCoordinate(result[result.length - 1], point)) {
      result.push(point);
    }
  }
  return result;
}

export function OrderScheduleRouteMap({
  legs,
  height = 240,
  interactive = true,
  showControls = true,
}: Props) {
  const [fetchedRoads, setFetchedRoads] = useState<Record<string, Coordinate[] | null>>({});

  const legsNeedingFetch = useMemo(
    () =>
      legs.filter(leg => {
        if (leg.coordinates && leg.coordinates.length >= 2) return false;
        const pts = dedupeWaypoints(leg.waypoints);
        return pts.length >= 2;
      }),
    [legs],
  );

  useEffect(() => {
    if (legsNeedingFetch.length === 0) return;
    const controller = new AbortController();
    void Promise.all(
      legsNeedingFetch.map(async leg => {
        const pts = dedupeWaypoints(leg.waypoints);
        const route = await mapboxApi.getDrivingRouteThrough(pts, controller.signal);
        return [leg.key, route?.coordinates ?? null] as const;
      }),
    ).then(entries => {
      if (controller.signal.aborted) return;
      setFetchedRoads(prev => {
        const next = { ...prev };
        for (const [key, coords] of entries) {
          next[key] = coords;
        }
        return next;
      });
    });
    return () => controller.abort();
  }, [legsNeedingFetch]);

  const { markers, featureCollection, loadingRoad, failedRoad, hasPrecomputedRoad } = useMemo(() => {
    const markerList: MapMarker[] = [];
    const seenMarkers = new Set<string>();
    const features: Array<{
      type: 'Feature';
      properties: { routeIndex: number };
      geometry: { type: 'LineString'; coordinates: Coordinate[] };
    }> = [];

    let loading = false;
    let failed = false;
    let precomputedCount = 0;

    legs.forEach((leg, idx) => {
      const coords = leg.coordinates && leg.coordinates.length >= 2 ? leg.coordinates : fetchedRoads[leg.key];
      if (leg.coordinates && leg.coordinates.length >= 2) {
        precomputedCount += 1;
      } else if (dedupeWaypoints(leg.waypoints).length >= 2) {
        if (fetchedRoads[leg.key] === undefined) loading = true;
        else if (fetchedRoads[leg.key] === null) failed = true;
      }

      if (coords && coords.length >= 2) {
        features.push({
          type: 'Feature',
          properties: { routeIndex: leg.routeIndex },
          geometry: { type: 'LineString', coordinates: coords },
        });
      }

      const endpoints = [
        { point: leg.from, role: 'from' as const, fallbackCoord: coords?.[0] },
        { point: leg.to, role: 'to' as const, fallbackCoord: coords?.[coords.length - 1] },
      ];
      endpoints.forEach(({ point, role, fallbackCoord }) => {
        const coord = point.coordinate ?? fallbackCoord;
        if (!coord) return;
        const dedupeKey = `${point.kind}:${coord[0].toFixed(5)},${coord[1].toFixed(5)}:${point.name}`;
        if (seenMarkers.has(dedupeKey)) return;
        seenMarkers.add(dedupeKey);

        const type: MapMarker['type'] =
          point.kind === 'TRANSFER' ? 'WAREHOUSE' : point.kind === 'PICKUP' ? 'PICKUP' : 'DELIVERY';
        const prefix =
          point.kind === 'TRANSFER'
            ? 'Trung chuyển'
            : point.kind === 'PICKUP'
              ? 'Lấy hàng'
              : 'Giao hàng';

        markerList.push({
          id: `order-leg-${idx}-${role}-${markerList.length}`,
          longitude: coord[0],
          latitude: coord[1],
          title: `${prefix} · ${point.name}`,
          subtitle: leg.plateNumber
            ? `${leg.plateNumber}${leg.driverName ? ` · ${leg.driverName}` : ''}`
            : undefined,
          type,
          routeIndex: leg.routeIndex,
        });
      });
    });

    return {
      markers: markerList,
      featureCollection: features.length > 0 ? { type: 'FeatureCollection' as const, features } : undefined,
      loadingRoad: loading,
      failedRoad: failed,
      hasPrecomputedRoad: precomputedCount === legs.length && legs.length > 0,
    };
  }, [legs, fetchedRoads]);

  if (markers.length === 0) {
    return (
      <div className="order-schedule-map-empty">
        Chưa có tọa độ điểm lấy/giao để hiển thị bản đồ lộ trình thực tế cho đơn này.
      </div>
    );
  }

  return (
    <div className="order-schedule-map-wrap">
      <div className="order-schedule-map-box" role="region" aria-label="Bản đồ lộ trình thực tế của đơn hàng">
        <MapboxMap
          markers={markers}
          routeGeometry={featureCollection}
          height={height}
          interactive={interactive}
          showControls={showControls}
        />
      </div>
      <div className="order-schedule-map-caption" role="status">
        {hasPrecomputedRoad
          ? 'Hiển thị đúng đoạn đường bộ thực tế của phương án tối ưu.'
          : loadingRoad
            ? 'Đang tải tuyến đường bộ thực tế…'
            : failedRoad
              ? 'Chưa tải được đường bộ thực tế. Bản đồ đang hiển thị vị trí các điểm đã biết.'
              : 'Tuyến đường bộ thực tế được tra theo các điểm dừng của đơn.'}
      </div>
    </div>
  );
}
