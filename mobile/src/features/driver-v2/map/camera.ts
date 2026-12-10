import type { Position } from "./route-geometry";

export type CameraMode = "FIT" | "EXPLORE" | "FOLLOW";

export function cameraMode(current: CameraMode, event: "FIT" | "PAN" | "FOLLOW", hasGps: boolean): CameraMode {
  if (event === "PAN") return "EXPLORE";
  if (event === "FIT") return "FIT";
  return hasGps ? "FOLLOW" : current;
}

export function fitBounds(positions: readonly Position[]) {
  const first = positions[0];
  if (!first) return;
  let [west, south] = first;
  let [east, north] = first;
  for (const [longitude, latitude] of positions) {
    west = Math.min(west, longitude);
    east = Math.max(east, longitude);
    south = Math.min(south, latitude);
    north = Math.max(north, latitude);
  }
  return { west, south, east, north };
}
