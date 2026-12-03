import { useEffect, useState } from 'react';
import { mapboxApi } from '../api/client';
import type { OptimizedRouteUI } from '../types';
import MapboxMap, { type MapMarker } from './MapboxMap';

type Coordinate = [number, number];

export function getScheduledLeg(route: OptimizedRouteUI, legIndex: number) {
  const pointAt = (index: number) => {
    if (index === 0) return { name: route.depot?.name ?? 'Kho xuất phát', coordinate: coordinateOf(route.depot) };
    const stop = route.stops[index - 1];
    if (stop) return { name: stop.location_name, coordinate: coordinateOf(stop) };
    const end = route.end_location ?? (route.return_travel_time_sec ? route.depot : null);
    return { name: end?.name ?? 'Điểm kết thúc tuyến', coordinate: coordinateOf(end) };
  };
  const from = pointAt(legIndex);
  const to = pointAt(legIndex + 1);
  const geometry = route.route_geometry;
  const start = geometry?.waypoint_indices?.[legIndex];
  const end = geometry?.waypoint_indices?.[legIndex + 1];
  // Use waypoint order so repeated visits to the same warehouse stay distinct.
  const coordinates = geometry && start !== undefined && end !== undefined
    && Number.isInteger(start) && Number.isInteger(end) && start >= 0
    && end > start && end < geometry.coordinates.length
    ? geometry.coordinates.slice(start, end + 1)
    : undefined;
  return { from, to, coordinates };
}

function coordinateOf(point?: { longitude: number; latitude: number } | null): Coordinate | undefined {
  if (!point || !Number.isFinite(point.longitude) || !Number.isFinite(point.latitude)) return undefined;
  return [point.longitude, point.latitude];
}

export function DriverScheduleLegMap({ leg }: { leg: ReturnType<typeof getScheduledLeg> }) {
  const [road, setRoad] = useState<Coordinate[] | null>();
  const { from, to, coordinates } = leg;
  const geometryEnd = coordinates?.[coordinates.length - 1];
  const points = [from.coordinate ?? coordinates?.[0], to.coordinate ?? geometryEnd];
  const samePoint = points[0] && points[1] && points[0][0] === points[1][0] && points[0][1] === points[1][1];

  useEffect(() => {
    if (coordinates || samePoint || !from.coordinate || !to.coordinate) return;
    const controller = new AbortController();
    void mapboxApi.getDrivingRouteThrough([from.coordinate, to.coordinate], controller.signal).then(result => {
      if (!controller.signal.aborted) setRoad(result?.coordinates ?? null);
    });
    return () => controller.abort();
  }, [coordinates, from.coordinate, samePoint, to.coordinate]);

  const markers: MapMarker[] = points.flatMap((point, index) => {
    if (!point || (samePoint && index === 1)) return [];
    const place = index === 0 ? from : to;
    return [{
      id: index === 0 ? 'leg-from' : 'leg-to',
      longitude: point[0],
      latitude: point[1],
      title: samePoint ? place.name : `${index === 0 ? 'Đi' : 'Đến'} · ${place.name}`,
      type: index === 0 ? 'PICKUP' : 'DELIVERY',
    }];
  });
  const path = coordinates ?? road;
  return (
    <>
      {markers.length > 0 && (
        <div className="driver-overview-leg-map" role="region" aria-label="Bản đồ chặng đường">
          <MapboxMap markers={markers} routeGeometry={path ? { type: 'LineString', coordinates: path } : undefined}
            height={190} interactive={false} showControls={false} />
        </div>
      )}
      {markers.length < 2 && !samePoint
        ? <small>Chưa có tọa độ cho một hoặc cả hai đầu chặng.</small>
        : !coordinates && !samePoint && <small role="status">
          {road === undefined ? 'Đang tải đường bộ…' : road === null ? 'Chưa tải được đường bộ. Bản đồ hiển thị các điểm đã biết.' : 'Đường bộ được tra theo hai điểm dừng.'}
        </small>}
    </>
  );
}
