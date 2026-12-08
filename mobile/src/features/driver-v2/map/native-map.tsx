import { Camera, GeoJSONSource, Layer, Map as MapView, type CameraRef } from "@maplibre/maplibre-react-native";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Action, styles as ui } from "../../../driver-readonly/ui";
import { driverTheme } from "../../../shared/theme/driver-theme";
import { cameraMode, fitBounds, type CameraMode } from "./camera";
import type { readDriverMap } from "./read-map";
import type { Position } from "./route-geometry";

type Projection = Awaited<ReturnType<typeof readDriverMap>>;
const basemap = "https://tiles.openfreemap.org/styles/liberty";
const { colors } = driverTheme;
const publishedRouteStyle: ComponentProps<typeof MapView>["mapStyle"] = {
  version: 8,
  sources: {},
  layers: [{ id: "published-route-background", type: "background", paint: { "background-color": "#E9F0F6" } }],
};

export default function NativeDriverMap({ projection, selectedId, selectStop, allowRouteFallback = false }: {
  projection: Projection;
  selectedId?: string;
  selectStop: (id: string) => void;
  allowRouteFallback?: boolean;
}) {
  const camera = useRef<CameraRef>(null);
  const [mode, setMode] = useState<CameraMode>("FIT");
  const [attempt, retry] = useState(0);
  const [publishedOnly, setPublishedOnly] = useState(false);
  const [state, setState] = useState<"LOADING" | "READY" | "ERROR">("LOADING");
  const { route, gps, stops } = projection;
  const geometry = route.state === "READY" ? route.geometry : undefined;
  const gpsPosition = "position" in gps ? gps.position : undefined;
  const gpsLongitude = gpsPosition?.[0], gpsLatitude = gpsPosition?.[1];
  const markers = useMemo(() => {
    const groups = new Map<string, typeof stops>();
    for (const stop of stops) {
      if (!stop.position) continue;
      const key = stop.position.join(",");
      const group = groups.get(key);
      if (group) group.push(stop);
      else groups.set(key, [stop]);
    }
    return [...groups.values()].flatMap(group => {
      const stop = group.find(item => item.id === selectedId) ?? group.find(item => item.status === "CURRENT") ?? group[0];
      if (!stop.position) return [];
      return [{
        type: "Feature" as const, id: stop.id, geometry: { type: "Point" as const, coordinates: stop.position },
        properties: { id: stop.id, sequence: group.length === 1 ? String(stop.sequence) : `${stop.sequence}+`,
          color: stop.id === selectedId ? colors.focus : stop.status === "COMPLETED" ? colors.success :
            stop.status === "CURRENT" ? colors.primary : colors.textMuted },
      }];
    });
  }, [stops, selectedId]);
  const points = geometry ? geometry.type === "LineString" ? geometry.coordinates : geometry.coordinates.flat() :
    markers.map(marker => marker.geometry.coordinates);
  const bounds = fitBounds(points);
  const { west, east, south, north } = bounds ?? {};
  const fit = useCallback(() => {
    if (west === undefined || east === undefined || south === undefined || north === undefined) return;
    if (west === east && south === north) camera.current?.easeTo({ center: [west, south], zoom: 13 });
    else camera.current?.fitBounds([west, south, east, north], {
      padding: { top: 32, bottom: 58, left: 30, right: 30 }, duration: 250,
    });
  }, [west, south, east, north]);

  useEffect(() => {
    if (state === "READY" && mode === "FIT") fit();
  }, [fit, mode, state]);
  useEffect(() => {
    if (state === "READY" && mode === "FOLLOW" && gpsLongitude !== undefined && gpsLatitude !== undefined) {
      camera.current?.easeTo({ center: [gpsLongitude, gpsLatitude], duration: 250 });
    }
  }, [gpsLatitude, gpsLongitude, mode, state]);
  const handleMapFailure = useCallback(() => {
    if (allowRouteFallback && !publishedOnly && (geometry || markers.length > 0 || gpsPosition)) {
      setState("LOADING");
      setPublishedOnly(true);
    } else setState("ERROR");
  }, [allowRouteFallback, geometry, gpsPosition, markers.length, publishedOnly]);
  const onMapFailure = useRef(handleMapFailure);
  useEffect(() => { onMapFailure.current = handleMapFailure; }, [handleMapFailure]);
  useEffect(() => {
    if (state !== "LOADING") return;
    const timeout = setTimeout(() => onMapFailure.current(), allowRouteFallback ? 10_000 : 20_000);
    return () => clearTimeout(timeout);
  }, [allowRouteFallback, attempt, publishedOnly, state]);

  function retryBasemap() {
    setPublishedOnly(false);
    setState("LOADING");
    retry(value => value + 1);
  }

  if (state === "ERROR") return <View style={styles.feedback}>
    <Text accessibilityRole="alert" style={ui.body}>Không tải được bản đồ nền. Bạn vẫn có thể xem danh sách điểm dừng.</Text>
    <Action label="Thử lại bản đồ" onPress={retryBasemap} />
  </View>;

  return <>
    <MapView key={attempt + ":" + publishedOnly} style={styles.map} mapStyle={publishedOnly ? publishedRouteStyle : basemap}
      androidView="texture" attribution={!publishedOnly}
      onDidFinishRenderingMapFully={() => setState(current => current === "LOADING" ? "READY" : current)}
      onDidFinishLoadingStyle={publishedOnly ? () => setState(current => current === "LOADING" ? "READY" : current) : undefined}
      onDidFailLoadingMap={handleMapFailure}
      onRegionWillChange={event => {
        if (event.nativeEvent.userInteraction) setMode(current => cameraMode(current, "PAN", Boolean(gpsPosition)));
      }}>
      <Camera ref={camera} initialViewState={points[0] ? { center: points[0], zoom: 6 } :
        gpsPosition ? { center: gpsPosition, zoom: 12 } : undefined} />
      {geometry && <GeoJSONSource id="dv6-published" data={geometry}>
        <Layer id="dv6-route" type="line" paint={{ "line-color": colors.primary, "line-width": 5 }} />
      </GeoJSONSource>}
      <GeoJSONSource id="dv6-stops" data={{ type: "FeatureCollection", features: markers }}
        onPress={event => {
          const id = event.nativeEvent.features[0]?.properties?.id;
          if (typeof id === "string") selectStop(id);
        }}>
        <Layer id="dv6-stop-circle" type="circle" paint={{
          "circle-color": ["get", "color"], "circle-radius": 11, "circle-stroke-color": "#fff", "circle-stroke-width": 2,
        }} />
        {!publishedOnly && <Layer id="dv6-stop-sequence" type="symbol" layout={{
          "text-field": ["get", "sequence"], "text-font": ["Noto Sans Regular"], "text-size": 12, "text-allow-overlap": true,
        }} paint={{ "text-color": "#fff" }} />}
      </GeoJSONSource>
      {gpsPosition && <GeoJSONSource id="dv6-gps" data={{ type: "Point", coordinates: gpsPosition }}>
        <Layer id="dv6-gps-point" type="circle" paint={{
          "circle-color": gps.state === "FRESH" ? colors.focus : colors.warning, "circle-radius": 8,
          "circle-stroke-color": "#fff", "circle-stroke-width": 3,
        }} />
      </GeoJSONSource>}
    </MapView>
    {state === "LOADING" && <Text accessibilityLiveRegion="polite" style={ui.meta}>Đang tải bản đồ…</Text>}
    {publishedOnly && state === "READY" && <Text accessibilityLiveRegion="polite" style={ui.meta}>
      Không có bản đồ nền · Hiển thị dữ liệu chuyến.
    </Text>}
    <View style={styles.actions}>
      <Action label="Vừa tuyến" segment={allowRouteFallback} disabled={!bounds || state !== "READY"} onPress={() => { setMode("FIT"); fit(); }} />
      <Action label="Về vị trí GPS" displayLabel={allowRouteFallback ? "Vị trí GPS" : undefined}
        segment={allowRouteFallback} disabled={!gpsPosition || state !== "READY"} onPress={() => {
        setMode("EXPLORE");
        if (gpsPosition) camera.current?.easeTo({ center: gpsPosition satisfies Position, zoom: 13 });
      }} />
      <Action label="Theo dõi GPS" displayLabel={allowRouteFallback ? "Theo GPS" : undefined}
        segment={allowRouteFallback} selected={mode === "FOLLOW"} disabled={!gpsPosition || state !== "READY"}
        onPress={() => setMode(current => current === "FOLLOW" ? "EXPLORE" : cameraMode(current, "FOLLOW", Boolean(gpsPosition)))} />
      {publishedOnly && state === "READY" && <Action label="Tải lại bản đồ nền" displayLabel="Tải nền"
        segment={allowRouteFallback} onPress={retryBasemap} />}
    </View>
  </>;
}

const styles = StyleSheet.create({
  map: { flex: 1, backgroundColor: colors.neutralSurface },
  feedback: { flex: 1, justifyContent: "center", gap: 8, padding: 12 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingVertical: 4 },
});
