import { memo, useMemo } from "react";
import { Image, StyleSheet, View } from "react-native";
import { orderByDepth, projectPoint, visibleFaces, type Camera, type Vector } from "./geometry";
import { createRaster } from "./raster";
import type { PublishedPath } from "./published-spatial";

type Scene = NonNullable<ReturnType<typeof import("./geometry").resolveStep>>;
const shades = [[82, 188, 230], [71, 203, 157], [251, 180, 87], [149, 156, 239]] as const;
const width = 480;
const defaultHeight = 330;

export function paintScene(scene: Scene, camera: Camera, zoom: number, selected?: string, grid = false, path?: PublishedPath, focus = false, height = defaultHeight) {
  const vertical = height > width && camera !== "rear";
  const [l, w, h] = scene.vehicleCm;
  const corners: Vector[] = [[0, 0, 0], [l, 0, 0], [l, w, 0], [0, w, 0],
    [0, 0, h], [l, 0, h], [l, w, h], [0, w, h]];
  const projected = corners.map(point => projectPoint(point, camera));
  const xs = projected.map(point => point.x);
  const ys = projected.map(point => point.y);
  const midX = (Math.min(...xs) + Math.max(...xs)) / 2;
  const midY = (Math.min(...ys) + Math.max(...ys)) / 2;
  const scale = Math.min(((vertical ? height : width) - 24) / (Math.max(...xs) - Math.min(...xs)),
    ((vertical ? width : height) - 24) / (Math.max(...ys) - Math.min(...ys))) * zoom;
  const screenPoint = (point: { x: number; y: number }) =>
    vertical ? { x: width / 2 - (point.y-midY)*scale, y: height / 2 + (point.x-midX)*scale } :
    ({ x: width / 2 + (point.x - midX) * scale, y: height / 2 + (point.y - midY) * scale });
  const points = projected.map(screenPoint);
  const raster = createRaster(width, height, [15, 23, 42]);
  if (grid) {
    const draw = (from: Vector, to: Vector) =>
      raster.line(screenPoint(projectPoint(from, camera)), screenPoint(projectPoint(to, camera)), [44, 65, 96]);
    const divide = (length: number) => Math.min(14, Math.ceil(length / 25));
    const plane = (first: number, second: number, vector: (a: number, b: number) => Vector) => {
      for (let i = 0; i <= divide(first); i++) {
        const distance = i * first / divide(first);
        draw(vector(distance, 0), vector(distance, second));
      }
      for (let i = 0; i <= divide(second); i++) {
        const distance = i * second / divide(second);
        draw(vector(0, distance), vector(first, distance));
      }
    };
    if (camera === "rear") plane(w, h, (y, z) => [l, y, z]);
    else if (camera === "side") plane(l, h, (x, z) => [x, 0, z]);
    else plane(l, w, (x, y) => [x, y, 0]);
  }
  for (const [a, b] of [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]) {
    raster.line(points[a], points[b], [112, 137, 172]);
  }
  const blockers = new Set(path?.blockerPackageIds);
  for (const box of orderByDepth(scene, camera)) {
    const hash = [...box.packageId].reduce((value, char) => value + char.charCodeAt(0), 0);
    const highlighted = box.packageId === selected;
    const blocked = blockers.has(box.packageId);
    const [r, g, b] = highlighted ? [254, 240, 138] : blocked ? [255, 154, 88] : focus && selected ? [66, 84, 110] : shades[hash % shades.length];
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
  if (path?.pointsMm.length) {
    const trail = path.pointsMm.map(([x, y, z]) => screenPoint(projectPoint([x / 10, y / 10, z / 10], camera)));
    const color = path.isClear ? [104, 255, 223] as const : [255, 154, 88] as const;
    for (let i = 1; i < trail.length; i++) raster.line(trail[i - 1], trail[i], color);
    for (const { x, y } of [trail[0], trail[trail.length - 1]]) {
      raster.line({ x: x - 3, y }, { x: x + 3, y }, color);
      raster.line({ x, y: y - 3 }, { x, y: y + 3 }, color);
    }
  }
  return raster.png();
}

export const LoadingPlanRenderer = memo(function LoadingPlanRenderer({ scene, camera, zoom, selected, grid = false, path, focus, height = defaultHeight }: {
  scene: Scene; camera: Camera; zoom: number; selected?: string;
  grid?: boolean; focus?: boolean; height?: number;
  path?: PublishedPath;
}) {
  const uri = useMemo(() => paintScene(scene, camera, zoom, selected, grid, path, focus, height), [scene, camera, zoom, selected, grid, path, focus, height]);
  return <View style={[styles.viewport,{aspectRatio:width/height}]}>
    <Image testID="loading-plan-canvas" accessibilityLabel="Hình chiếu thùng xe và các kiện hàng"
      source={{ uri }} style={styles.image} resizeMode="contain" fadeDuration={0} />
  </View>;
});

const styles = StyleSheet.create({
  viewport: { backgroundColor: "#0f172a", borderRadius: 12, overflow: "hidden", alignSelf: "stretch",
    aspectRatio: width / defaultHeight },
  image: { width: "100%", height: "100%" },
});
