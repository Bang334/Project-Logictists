import { createShopFixtureRepository } from "../features/shop/fixture-repository";
import { classifyOrder } from "../features/shop/read-model";
import { addressSamples, availablePairs, defaultHubCatalog, pairStillValid, recommendForDraft, selectHubPair } from "../features/shop/create-order/hub-fixture";
import { haversineMeters, recommendHubs, validCoordinates } from "../features/shop/create-order/hub-core";
import { blankLine, manifestTotals, normalizeLine, normalizeManifest, sampleLines, setDraftLine } from "../features/shop/create-order/draft";
import type { ShopDraft } from "../features/shop/create-order/draft";

const addresses = { sender: addressSamples.sender[0], buyer: addressSamples.buyer[0] };
const lines = sampleLines.map((line, i) => ({ ...line, id: "line-" + i }));
const initial = { draftId: "draft", shopId: "SHP-001", ...addresses, lines };
const selected = { sourceId: "HUB-CN", destinationId: "HUB-ST" };
const ready = (draft: ShopDraft) => ({ ...draft, ...addresses, lines, selection: selectHubPair(addresses, selected) });
const makeRepository = () => createShopFixtureRepository({ wait: () => Promise.resolve() });

test("S2 mm/gram normalization keeps precision, quantities and valid Vietnamese decimals", () => {
  const valid = normalizeManifest(lines)!;
  expect(valid[1]).toMatchObject({ quantity: 1, weightG: 12500, dimensionsMm: [500, 350, 300] });
  expect(manifestTotals(valid)).toEqual({ quantity: 3, weightKg: 48.5, volumeM3: 0.1785 });
  const double = normalizeManifest([{ ...lines[0], quantity: "2", weight: "18,005", length: "60,1" }])!;
  expect(manifestTotals(double)).toEqual({ quantity: 2, weightKg: 36.01, volumeM3: 0.19232 });
});

test("S2 numeric validation rejects empty, invalid, infinite, excess scale and fixture limits", () => {
  expect(normalizeLine(blankLine("a")).line).toBeUndefined();
  for (const input of [{ quantity: "1,5" }, { quantity: "21" }, { length: "0" }, { length: "300,1" },
    { length: "60,01" }, { height: "Infinity" }, { width: "-20" }, { weight: "abc" },
    { weight: "100,001" }, { weight: "12,1234" }, { weight: "1e2" }]) {
    expect(normalizeLine({ ...lines[0], ...input }).line).toBeUndefined();
  }
  expect(normalizeManifest([])).toBeUndefined();
  expect(normalizeManifest([lines[0], lines[0]])).toBeUndefined();
  expect(normalizeManifest(Array.from({ length: 11 }, (_, i) => ({ ...lines[0], id: "id" + i })))).toBeUndefined();
});

test("S2 draft lines remain identifiable after add, edit and delete", () => {
  const added = setDraftLine(lines, blankLine("added"));
  const changed = setDraftLine(added.filter(line => line.id !== lines[0].id), { ...lines[1], quantity: "2" });
  expect(changed.map(line => line.id)).toEqual([lines[1].id, lines[2].id, "added"]);
  expect(changed[0].quantity).toBe("2");
  expect(changed[2].name).toBe("");
});

test("S2 adapter ranks directed pairs, falls back for unverified addresses and reports no entries separately", () => {
  const result = recommendForDraft(initial);
  expect(result.status).toBe("RANKED");
  expect(availablePairs(result).map(({ sourceId, destinationId }) => [sourceId, destinationId])).toEqual([
    ["HUB-CN", "HUB-ST"], ["HUB-CG", "HUB-ST"],
  ]);
  expect(recommendForDraft({ ...initial, sender: { ...addresses.sender, address: "Tự nhập tại Hà Nội" } }).status)
    .toBe("RANKING_UNAVAILABLE");
  expect(recommendForDraft({ sender: addressSamples.sender[1], buyer: addressSamples.buyer[1] }).status)
    .toBe("NO_ELIGIBLE_PAIR");
  expect(recommendForDraft(initial, undefined, {
    ...defaultHubCatalog, allowlist: { ...defaultHubCatalog.allowlist, catalogVersion: "stale" },
  }).status).toBe("INVALID_CATALOG");
});

test("S2 hub core deduplicates and tie-breaks independent of ordering; rejects invalid source", () => {
  const coordinates = { latitude: 0, longitude: 0 };
  const hubs = [
    { id: "B", active: true, capabilities: ["R"], location: coordinates },
    { id: "C", active: true, capabilities: ["R"], location: coordinates },
    { id: "A", active: true, capabilities: ["S", "R"], location: coordinates },
  ];
  const pairs = [{ sourceId: "A", destinationId: "C" }, { sourceId: "A", destinationId: "B" },
    { sourceId: "A", destinationId: "A" }, { sourceId: "A", destinationId: "B" }];
  const input = { catalog: { version: "a", hubs }, allowlist: { catalogVersion: "a", pairs },
    sender: coordinates, buyer: coordinates, resolutionMeters: 1, sourceCapabilities: ["S"], destinationCapabilities: ["R"] };
  const result = recommendHubs(input);
  expect(result).toMatchObject({ status: "RANKED", recommended: { destinationId: "B" },
    alternatives: [{ destinationId: "C" }] });
  expect(recommendHubs({ ...input, catalog: { version: "a", hubs: [...hubs].reverse() },
    allowlist: { catalogVersion: "a", pairs: [...pairs].reverse() } })).toEqual(result);
  expect(recommendHubs({ ...input, catalog: { version: "a", hubs: [...hubs, { ...hubs[0], active: false }] } }))
    .toEqual({ status: "INVALID_SNAPSHOT", reason: "HUB" });
  expect(recommendHubs({ ...input, allowlist: { catalogVersion: "a", pairs: [{ ...pairs[0], destinationId: "x" }] } }))
    .toEqual({ status: "INVALID_SNAPSHOT", reason: "PAIR" });
  expect(validCoordinates({ ...coordinates, longitude: 181 })).toBe(false);
  expect(haversineMeters(coordinates, coordinates)).toBe(0);
});

test("S2 address changes or heavy fixtures invalidate a selected pair; selection remains explicit", () => {
  const draft = ready(initial);
  expect(pairStillValid(draft, normalizeManifest(lines))).toBe(true);
  expect(pairStillValid({ ...draft, buyer: { ...draft.buyer, address: "Địa chỉ tự nhập" } })).toBe(false);
  const heavy = normalizeManifest([{ ...lines[0], weight: "30,001" }]);
  expect(pairStillValid(draft, heavy)).toBe(false);
  expect(draft.selection.pair).toEqual(selected);
  expect(availablePairs(recommendForDraft(draft, heavy))).toMatchObject([{ sourceId: "HUB-CG" }]);
});

test("S2 repository persists once for concurrent retries and assigns identities only on valid receipt", async () => {
  const repository = makeRepository();
  const a = await repository.signIn("shop.qa", "fixture");
  const b = await repository.signIn("shop.b", "fixture");
  const draft = ready(repository.createDraft(a));
  expect(draft.lines).not.toContainEqual(expect.objectContaining({ packageId: expect.any(String) }));
  const [one, two] = await Promise.all([repository.submitDraft(a, "one", draft), repository.submitDraft(a, "one", draft)]);
  expect(one).toEqual(two);
  expect(new Set(one.order.packages.map(item => item.packageId)).size).toBe(3);
  expect(classifyOrder(one.order)).toBe("REVIEW");
  expect(one.order.allocations).toEqual([]);
  const projection = await repository.home(a);
  expect(projection.total).toBe(10);
  expect(projection.metrics.REVIEW).toBe(2);
  expect(projection.recent[0].id).toBe(one.order.id);
  expect((await repository.home(b)).recent.map(item => item.id)).toEqual(["REQ-B001"]);
  await expect(repository.submitDraft(b, "one", draft)).rejects.toMatchObject({ code: "REJECTED" });
  await expect(repository.submitDraft(a, "different", draft)).rejects.toMatchObject({ code: "REJECTED" });
  await expect(repository.submitDraft(a, "one", { ...draft, lines: [] })).rejects.toMatchObject({ code: "REJECTED" });
});

test("S2 lost response can recover a committed receipt with the same snapshot and no duplicate order", async () => {
  const repository = makeRepository();
  const session = await repository.signIn("shop.uncertain", "fixture");
  const draft = ready(repository.createDraft(session));
  await expect(repository.submitDraft(session, "same", draft)).rejects.toMatchObject({ code: "SENT_UNCERTAIN" });
  expect((await repository.home(session)).total).toBe(10);
  const receipt = await repository.submitDraft(session, "same", draft);
  expect(receipt.submissionId).toBe("same");
  expect((await repository.home(session)).total).toBe(10);
});

test("S2 submission validates manifest and latest Hub snapshot, and rejects a logged-out pending write", async () => {
  let catalog = defaultHubCatalog;
  let held = false;
  let resume = () => {};
  const repository = createShopFixtureRepository({ catalog: () => catalog,
    wait: () => held ? new Promise<void>(done => { resume = done; }) : Promise.resolve() });
  const a = await repository.signIn("shop.qa", "fixture");
  const draft = ready(repository.createDraft(a));
  await expect(repository.submitDraft(a, "bad", { ...draft, lines: [] })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  catalog = { ...catalog, catalog: { ...catalog.catalog, version: "new" }, allowlist: { ...catalog.allowlist, catalogVersion: "new" } };
  await expect(repository.submitDraft(a, "stale", draft)).rejects.toMatchObject({ code: "HUB_PAIR_STALE" });
  catalog = defaultHubCatalog;
  held = true;
  const pending = repository.submitDraft(a, "late", draft);
  repository.logout(a);
  resume();
  await expect(pending).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
  held = false;
  const newSession = await repository.signIn("shop.qa", "fixture");
  expect((await repository.home(newSession)).total).toBe(9);
  await expect(repository.submitDraft(newSession, "late", draft)).rejects.toMatchObject({ code: "REJECTED" });
});
