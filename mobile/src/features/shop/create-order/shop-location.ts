import { haversineMeters, validCoordinates, type Coordinates, type Pair } from "./hub-core";
import type { HubCatalog } from "./hub-fixture";
import type { Place } from "./place-picker";

export type Side = "sender" | "buyer";
export type Pins = Partial<Record<Side, Place>>;
export type PinProps = {
  pins?: Pins;
  onPin?: (side: Side, point?: Place) => void;
};

export async function locateSender() {
  // Resolve only on explicit GPS request. Map-only and web users need no location module.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const location: typeof import("expo-location") = require("expo-location");
  const permission = await location.requestForegroundPermissionsAsync();
  if (!permission.granted) throw new Error("permission");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { coords } = await Promise.race([
      location.getCurrentPositionAsync({ accuracy: location.Accuracy.High }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), 15000); }),
    ]);
    if (!validCoordinates(coords)) throw new Error("invalid");
    const accuracy = coords.accuracy;
    return { latitude: coords.latitude, longitude: coords.longitude,
      label: accuracy != null && Number.isFinite(accuracy) && accuracy >= 0
        ? "GPS ±" + Math.ceil(accuracy) + " m" : "GPS · chưa rõ độ chính xác" };
  } finally {
    clearTimeout(timer);
  }
}

function closest(point: Coordinates, source: HubCatalog) {
  let nearest: { id: string; name: string; meters: number } | undefined;
  for (const hub of source.catalog.hubs) {
    if (!hub.active || !hub.location || !validCoordinates(hub.location)) continue;
    const meters = haversineMeters(point, hub.location);
    if (!nearest || meters < nearest.meters) nearest = { id: hub.id, name: hub.name, meters };
  }
  return nearest;
}

// Include active warehouses without any inbound route in this explanation only.
export function destinationGap(source: HubCatalog, pairs: readonly Pair[], pins: Pins) {
  if (!pins.buyer) return;
  const destination = closest(pins.buyer, source);
  if (!destination) return;
  const origin = pins.sender && closest(pins.sender, source);
  const inbound = pairs.filter(pair => pair.destinationId === destination.id);
  if (!inbound.length) return { destination };
  if (origin && !inbound.some(pair => pair.sourceId === origin.id)) return { destination, origin };
}
