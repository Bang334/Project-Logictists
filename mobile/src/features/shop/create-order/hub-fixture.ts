import { recommendHubs } from "./hub-core";
import type { Coordinates, Hub, Input, Pair } from "./hub-core";
import type { AddressInput, HubSelection, NormalizedLine, ShopDraft } from "./draft";
import { normalizeManifest, validAddress } from "./draft";

const heavy = "HEAVY_FIXTURE";
type NamedHub = Hub & { readonly receivingFull?: boolean | null; readonly name: string; readonly zone: string };
interface Sample extends AddressInput {
  readonly sampleId: string;
  readonly location: Coordinates;
  readonly zone: string;
}

export const addressSamples: { readonly sender: readonly Sample[]; readonly buyer: readonly Sample[] } = {
  sender: [
    { sampleId: "HANOI", address: "48 Cầu Giấy, Hà Nội", contact: "Người gửi mẫu", phone: "0900000101",
      location: { latitude: 21.036, longitude: 105.798 }, zone: "QA-HN" },
    { sampleId: "SOUTH-SENDER", address: "12 Thủ Đức, TP.HCM", contact: "Người gửi mẫu", phone: "0900000102",
      location: { latitude: 10.852, longitude: 106.758 }, zone: "QA-SOUTH" },
  ],
  buyer: [
    { sampleId: "BINH-DUONG", address: "20 Dĩ An, Bình Dương", contact: "Người mua mẫu", phone: "0900000103",
      location: { latitude: 10.905, longitude: 106.755 }, zone: "QA-SOUTH" },
    { sampleId: "NORTH-BUYER", address: "32 Cầu Giấy, Hà Nội", contact: "Người mua mẫu", phone: "0900000104",
      location: { latitude: 21.042, longitude: 105.8 }, zone: "QA-HN" },
  ],
};

const hubs: readonly NamedHub[] = [
  { id: "HUB-CN", name: "Hub Cổ Nhuế", zone: "QA-HN", active: true, capabilities: ["SEND"],
    location: { latitude: 21.05, longitude: 105.79 } },
  { id: "HUB-CG", name: "Hub Cầu Giấy", zone: "QA-HN", active: true, capabilities: ["SEND", heavy],
    location: { latitude: 21.067, longitude: 105.802 } },
  { id: "HUB-ST", name: "Hub Sóng Thần", zone: "QA-SOUTH", active: true, capabilities: ["RECEIVE", heavy],
    location: { latitude: 10.903, longitude: 106.75 } },
  { id: "HUB-TB", name: "Hub Tân Bình", zone: "QA-SOUTH", active: false, capabilities: ["RECEIVE", heavy],
    location: { latitude: 10.804, longitude: 106.658 } },
  { id: "HUB-UNKNOWN", name: "Hub mẫu chưa khai năng lực", zone: "QA-SOUTH", active: true,
    location: { latitude: 10.875, longitude: 106.7 } },
];
export const defaultHubCatalog: HubCatalog = {
  catalog: { version: "shop-s2-fixture-1", hubs },
  allowlist: { catalogVersion: "shop-s2-fixture-1", pairs: [
    { sourceId: "HUB-CN", destinationId: "HUB-ST" },
    { sourceId: "HUB-CG", destinationId: "HUB-ST" },
    { sourceId: "HUB-CN", destinationId: "HUB-TB" },
    { sourceId: "HUB-CN", destinationId: "HUB-UNKNOWN" },
  ] },
};
export type HubCatalog = { source?: "LIVE"; catalog: { version: string; hubs: readonly NamedHub[] }; allowlist: Input["allowlist"] };
type Addresses = Pick<ShopDraft, "sender" | "buyer">;
const samePair = (a: Pair, b: Pair) => a.sourceId === b.sourceId && a.destinationId === b.destinationId;

const sampleFor = (value: AddressInput, kind: "sender" | "buyer") =>
  addressSamples[kind].find(item => item.sampleId === value.sampleId && item.address === value.address.trim());

export function addressesKey(input: Addresses) {
  return JSON.stringify([input.sender.address.trim(), sampleFor(input.sender, "sender")?.sampleId,
    input.buyer.address.trim(), sampleFor(input.buyer, "buyer")?.sampleId]);
}

export function recommendForDraft(draft: Addresses, manifest?: readonly NormalizedLine[], source = defaultHubCatalog,
  resolved?: { addressesKey: string; sender: Coordinates; buyer: Coordinates }) {
  const verified = source.source === "LIVE" && resolved?.addressesKey === addressesKey(draft) ? resolved : undefined;
  const sender = source.source === "LIVE" ? undefined : sampleFor(draft.sender, "sender");
  const buyer = source.source === "LIVE" ? undefined : sampleFor(draft.buyer, "buyer");
  const sourceCapabilities = ["SEND"], destinationCapabilities = ["RECEIVE"];
  if (source.source !== "LIVE" && manifest?.some(line => line.weightG > 30_000)) {
    sourceCapabilities.push(heavy);
    destinationCapabilities.push(heavy);
  }
  const zones = new Map(source.catalog.hubs.map(hub => [hub.id, hub.zone]));
  const full = new Set(source.catalog.hubs.filter(h => h.receivingFull).map(h => h.id));
  const pairs = source.allowlist.pairs.filter(pair =>
    !full.has(pair.sourceId) && !full.has(pair.destinationId) &&
    (!sender || !zones.has(pair.sourceId) || zones.get(pair.sourceId) === sender.zone) &&
    (!buyer || !zones.has(pair.destinationId) || zones.get(pair.destinationId) === buyer.zone));
  // Validate the full snapshot first. A filtered-out bad reference must not mask corrupt fixture data.
  const valid = recommendHubs({ ...source, sourceCapabilities, destinationCapabilities, resolutionMeters: 1 });
  if (valid.status === "INVALID_SNAPSHOT") return { status: "INVALID_CATALOG" } as const;
  const ranked = recommendHubs({ ...source, allowlist: { ...source.allowlist, pairs },
    sourceCapabilities, destinationCapabilities, resolutionMeters: 1,
    sender: verified?.sender ?? sender?.location, buyer: verified?.buyer ?? buyer?.location });
  return ranked.status === "INVALID_SNAPSHOT" ? { status: "INVALID_CATALOG" } as const : ranked;
}

export function availablePairs(result: ReturnType<typeof recommendForDraft>) {
  if (result.status === "RANKED") return [result.recommended, ...result.alternatives];
  return result.status === "RANKING_UNAVAILABLE" ? result.eligible : [];
}

export function editCatalog(source: HubCatalog, edit?: ShopDraft["editing"]): HubCatalog {
  if (!edit) return source;
  const routes = source.allowlist.pairs;
  const origins = new Set(source.catalog.hubs.filter(hub => !edit.branchId || hub.zone === edit.branchId).map(hub => hub.id));
  const pairs = routes.filter(p => origins.has(p.sourceId)).flatMap(p => edit.relay
    ? p.destinationId === edit.relay ? routes.filter(q => q.sourceId === edit.relay && q.destinationId !== p.sourceId)
      .map(q => ({ sourceId: p.sourceId, destinationId: q.destinationId })) : []
    : [p]);
  return { ...source, allowlist: { ...source.allowlist, pairs } };
}

export function selectHubPair(draft: Addresses, pair: Pair, source = defaultHubCatalog): HubSelection {
  return { pair: { sourceId: pair.sourceId, destinationId: pair.destinationId },
    version: source.catalog.version, addressesKey: addressesKey(draft) };
}

export function pairStillValid(draft: ShopDraft, manifest?: readonly NormalizedLine[], source = defaultHubCatalog) {
  const selection = draft.selection;
  return Boolean(selection && selection.version === source.catalog.version
    && selection.addressesKey === addressesKey(draft)
    && availablePairs(recommendForDraft(draft, manifest, source)).some(pair => samePair(pair, selection.pair)));
}

export function validateDraft(draft: ShopDraft, source = defaultHubCatalog):
  { readonly error: "VALIDATION_ERROR" | "HUB_PAIR_STALE" }
  | { readonly manifest: readonly NormalizedLine[]; readonly from: NamedHub; readonly to: NamedHub } {
  if (!validAddress(draft.sender) || !validAddress(draft.buyer)) return { error: "VALIDATION_ERROR" } as const;
  const manifest = normalizeManifest(draft.lines);
  if (!manifest) return { error: "VALIDATION_ERROR" } as const;
  if (!pairStillValid(draft, manifest, source)) return { error: "HUB_PAIR_STALE" } as const;
  const from = source.catalog.hubs.find(hub => hub.id === draft.selection?.pair.sourceId);
  const to = source.catalog.hubs.find(hub => hub.id === draft.selection?.pair.destinationId);
  return from && to ? { manifest, from, to } : { error: "HUB_PAIR_STALE" } as const;
}

export function hubName(id: string, catalog = defaultHubCatalog) {
  return catalog.catalog.hubs.find(hub => hub.id === id)?.name ?? (catalog.source === "LIVE" ? "Kho chưa có thông tin" : id);
}
