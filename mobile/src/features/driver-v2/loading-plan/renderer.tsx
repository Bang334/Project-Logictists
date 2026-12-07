import { memo, useMemo } from "react";
import { Image, StyleSheet, View } from "react-native";
import { orderByDepth, projectPoint, visibleFaces, type Camera, type Vector } from "./geometry";
import { createRaster } from "./raster";

type Scene = NonNullable<ReturnType<typeof import("./geometry").resolveStep>>;
const shades = [[82, 188, 230], [71, 203, 157], [251, 180, 87], [149, 156, 239]] as const;
const width = 480;
const height = 330;

export function paintScene(scene: Scene, camera: Camera, zoom: number, selected?: string) {
  const [l, w, h] = scene.vehicleCm;
  const corners: Vector[] = [[0, 0, 0], [l, 0, 0], [l, w, 0], [0, w, 0],
    [0, 0, h], [l, 0, h], [l, w, h], [0, w, h]];
  const projected = corners.map(point => projectPoint(point, camera));
  const xs = projected.map(point => point.x);
  const ys = projected.map(point => point.y);
  const midX = (Math.min(...xs) + Math.max(...xs)) / 2;
  const midY = (Math.min(...ys) + Math.max(...ys)) / 2;
  const scale = Math.min((width - 34) / (Math.max(...xs) - Math.min(...xs)),
    (height - 34) / (Math.max(...ys) - Math.min(...ys))) * zoom;
  const screenPoint = (point: { x: number; y: number }) =>
    ({ x: width / 2 + (point.x - midX) * scale, y: height / 2 + (point.y - midY) * scale });
  const points = projected.map(screenPoint);
  const raster = createRaster(width, height, [15, 23, 42]);
  for (const [a, b] of [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]) {
    raster.line(points[a], points[b], [112, 137, 172]);
  }
  for (const box of orderByDepth(scene, camera)) {
    const hash = [...box.packageId].reduce((value, char) => value + char.charCodeAt(0), 0);
    const highlighted = box.packageId === selected;
    const [r, g, b] = highlighted ? [254, 240, 138] : shades[hash % shades.length];
    for (const face of visibleFaces(box, camera)) {
      const polygon = face.points.map(screenPoint);
      const shade = face.face === "side" ? 0.76 : face.face === "rear" ? 0.59 : 1;
      raster.fill(polygon, [r * shade, g * shade, b * shade]);
      for (let i = 0; i < polygon.length; i++) {
        raster.line(polygon[i], polygon[(i + 1) % polygon.length],
          highlighted ? [255, 255, 230] : [22, 44, 68]);
      }
    }
  }
  return raster.png();
}

export const LoadingPlanRenderer = memo(function LoadingPlanRenderer({ scene, camera, zoom, selected }: {
  scene: Scene; camera: Camera; zoom: number; selected?: string;
}) {
  const uri = useMemo(() => paintScene(scene, camera, zoom, selected), [scene, camera, zoom, selected]);
  return <View style={styles.viewport}>
    <Image testID="loading-plan-canvas" accessibilityLabel="Hình chiếu thùng xe và các kiện hàng"
      source={{ uri }} style={styles.image} resizeMode="contain" fadeDuration={0} />
  </View>;
});

const styles = StyleSheet.create({
  viewport: { backgroundColor: "#0f172a", borderRadius: 12, overflow: "hidden", alignSelf: "stretch",
    aspectRatio: width / height },
  image: { width: "100%", height: "100%" },
});
