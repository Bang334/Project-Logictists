// Ported from the TV3 isolated prototype hub-recommendation-core/recommend.ts (2026-12-01).
// Catalog ownership, capability policy and geocoding remain outside this core.
export interface Coordinates {
  readonly latitude: number;
  readonly longitude: number;
}
export interface Hub {
  readonly id: string;
  readonly active: boolean;
  readonly capabilities?: readonly string[];
  readonly location?: Coordinates;
}
export interface Pair {
  readonly sourceId: string;
  readonly destinationId: string;
}
export interface RankedPair extends Pair {
  readonly accessMeters: number;
  readonly sourceMeters: number;
  readonly destinationMeters: number;
}
export interface Input {
  readonly catalog: { readonly version: string; readonly hubs: readonly Hub[] };
  readonly allowlist: { readonly catalogVersion: string; readonly pairs: readonly Pair[] };
  readonly sender?: Coordinates;
  readonly buyer?: Coordinates;
  readonly sourceCapabilities: readonly string[];
  readonly destinationCapabilities: readonly string[];
  readonly resolutionMeters: number;
}
type Result =
  | { status: "INVALID_SNAPSHOT"; reason: "VERSION" | "HUB" | "PAIR" | "PARAMETERS" }
  | { status: "NO_ELIGIBLE_PAIR" }
  | { status: "RANKING_UNAVAILABLE"; reason: "MISSING_GEOCODE" | "INVALID_GEOCODE"; eligible: Pair[] }
  | { status: "RANKED"; recommended: RankedPair; alternatives: RankedPair[] };

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const pairOrder = (a: Pair, b: Pair) => compare(a.sourceId, b.sourceId) || compare(a.destinationId, b.destinationId);
export const validCoordinates = (point: Coordinates) => Number.isFinite(point.latitude)
  && Math.abs(point.latitude) <= 90 && Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180;

export function haversineMeters(a: Coordinates, b: Coordinates): number {
  if (!validCoordinates(a) || !validCoordinates(b)) throw new Error("INVALID_COORDINATES");
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const halfLat = radians(b.latitude - a.latitude) / 2;
  const halfLon = radians(b.longitude - a.longitude) / 2;
  const square = Math.sin(halfLat) ** 2
    + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(halfLon) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, square))));
}

const hasCapability = (hub: Hub, required: readonly string[]) =>
  hub.active && Boolean(hub.capabilities?.length && required.every(item => hub.capabilities?.includes(item)));
const signature = (hub: Hub) => JSON.stringify([
  hub.active, [...new Set(hub.capabilities)].sort(), hub.location?.latitude, hub.location?.longitude,
]);

export function recommendHubs(input: Input): Result {
  if (!input.catalog.version.trim() || input.catalog.version !== input.allowlist.catalogVersion) {
    return { status: "INVALID_SNAPSHOT", reason: "VERSION" };
  }
  if (!Number.isSafeInteger(input.resolutionMeters) || input.resolutionMeters <= 0
      || !input.sourceCapabilities.length || !input.destinationCapabilities.length
      || [...input.sourceCapabilities, ...input.destinationCapabilities].some(value => !value.trim())) {
    return { status: "INVALID_SNAPSHOT", reason: "PARAMETERS" };
  }

  const hubs = new Map<string, Hub>();
  for (const hub of input.catalog.hubs) {
    const previous = hubs.get(hub.id);
    if (!hub.id.trim() || (hub.location && !validCoordinates(hub.location))
        || (previous && signature(previous) !== signature(hub))) {
      return { status: "INVALID_SNAPSHOT", reason: "HUB" };
    }
    hubs.set(hub.id, hub);
  }

  const pairs = new Map<string, Pair>();
  for (const { sourceId, destinationId } of input.allowlist.pairs) {
    const source = hubs.get(sourceId);
    const destination = hubs.get(destinationId);
    if (!source || !destination) return { status: "INVALID_SNAPSHOT", reason: "PAIR" };
    if (sourceId !== destinationId && hasCapability(source, input.sourceCapabilities)
        && hasCapability(destination, input.destinationCapabilities)) {
      pairs.set(JSON.stringify([sourceId, destinationId]), { sourceId, destinationId });
    }
  }

  const eligible = [...pairs.values()].sort(pairOrder);
  if (!eligible.length) return { status: "NO_ELIGIBLE_PAIR" };
  const { sender, buyer } = input;
  if ((sender && !validCoordinates(sender)) || (buyer && !validCoordinates(buyer))) {
    return { status: "RANKING_UNAVAILABLE", reason: "INVALID_GEOCODE", eligible };
  }
  if (!sender || !buyer) return { status: "RANKING_UNAVAILABLE", reason: "MISSING_GEOCODE", eligible };

  const rounded = (value: number) => Math.round(value / input.resolutionMeters) * input.resolutionMeters;
  const ranked: RankedPair[] = [];
  for (const pair of eligible) {
    const source = hubs.get(pair.sourceId)?.location;
    const destination = hubs.get(pair.destinationId)?.location;
    if (!source || !destination) {
      return { status: "RANKING_UNAVAILABLE", reason: "MISSING_GEOCODE", eligible };
    }
    const sourceMeters = haversineMeters(sender, source);
    const destinationMeters = haversineMeters(buyer, destination);
    ranked.push({
      ...pair,
      accessMeters: rounded(sourceMeters + destinationMeters),
      destinationMeters: rounded(destinationMeters),
      sourceMeters: rounded(sourceMeters),
    });
  }
  ranked.sort((a, b) => a.accessMeters - b.accessMeters || a.sourceMeters - b.sourceMeters || pairOrder(a, b));
  const [recommended, ...alternatives] = ranked;
  return { status: "RANKED", recommended, alternatives };
}
