export type Position = [longitude: number, latitude: number];
export type RouteGeometry =
  | { type: "LineString"; coordinates: Position[] }
  | { type: "MultiLineString"; coordinates: Position[][] };

export function isPosition(value: unknown): value is Position {
  return Array.isArray(value) && value.length === 2 &&
    typeof value[0] === "number" && Number.isFinite(value[0]) && Math.abs(value[0]) <= 180 &&
    typeof value[1] === "number" && Number.isFinite(value[1]) && Math.abs(value[1]) <= 90;
}

function line(value: unknown): value is Position[] {
  return Array.isArray(value) && value.length >= 2 && value.every(isPosition);
}

export function normalizeGeometry(value: unknown): RouteGeometry | undefined {
  if (!value || typeof value !== "object" || !("type" in value) || !("coordinates" in value)) return;
  const { type, coordinates } = value;
  if (type === "LineString" && line(coordinates)) return { type, coordinates };
  if (type === "MultiLineString" && Array.isArray(coordinates) && coordinates.length > 0 &&
    coordinates.every(line)) return { type, coordinates };
}
