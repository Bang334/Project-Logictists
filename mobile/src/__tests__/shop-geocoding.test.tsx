import { publicLandmark } from "../features/shop/create-order/public-landmark";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { HubHttpError } from "../features/hub-live/transport";
import { HubStep } from "../features/shop/create-order/wizard-steps";
import { addressesKey, defaultHubCatalog, recommendForDraft, selectHubPair } from "../features/shop/create-order/hub-fixture";
import { haversineMeters } from "../features/shop/create-order/hub-core";
import { readPlaces, type Lookup } from "../features/shop/create-order/place-picker";

const catalog = { ...defaultHubCatalog, source: "LIVE" as const };
const contact = { address: "Cho Ben Thanh", contact: "Test", phone: "0000000000" };
const draft = { draftId: "local", shopId: "test", lines: [], sender: contact, buyer: { ...contact, address: "Chợ Đà Lạt" } };
const sender = { latitude: 21.051, longitude: 105.792, placeName: "Vị trí A" };
const buyer = { latitude: 10.9, longitude: 106.75, placeName: "Vị trí B" };
const verified = { sender, buyer, addressesKey: addressesKey(draft) };
const select = jest.fn();
const props = { catalog, draft, usable: false, loading: false, onSelect: select, onEdit: jest.fn(), onRetry: jest.fn() };
const press = async (label: string) => act(async () => { fireEvent.press(screen.getByText(label)); });
beforeEach(() => jest.clearAllMocks());

it("ranks by the two access legs only, excludes a closer unserved hub and rejects stale coordinates", () => {
  const extra = { ...catalog.catalog.hubs[0], id: "no-route", location: sender };
  const source = { ...catalog, catalog: { ...catalog.catalog, hubs: [...catalog.catalog.hubs, extra] } };
  const result = recommendForDraft(draft, undefined, source, verified);
  const first = haversineMeters(sender, source.catalog.hubs[0].location!);
  const last = haversineMeters(buyer, source.catalog.hubs[2].location!);
  expect(result).toMatchObject({ status: "RANKED", recommended: { sourceId: "HUB-CN", destinationId: "HUB-ST",
    accessMeters: Math.round(first + last), sourceMeters: Math.round(first), destinationMeters: Math.round(last) },
    alternatives: [{ sourceId: "HUB-CG" }] });
  expect(recommendForDraft(draft, undefined, source).status).toBe("RANKING_UNAVAILABLE");
  expect(recommendForDraft({ ...draft, buyer: contact }, undefined, source, verified).status).toBe("RANKING_UNAVAILABLE");
});

it("requires explicit lookup, disambiguation, then route selection", async () => {
  const lookup = jest.fn().mockResolvedValueOnce([sender, { ...sender, latitude: 22, placeName: "Vị trí khác" }])
    .mockResolvedValueOnce([buyer]);
  render(<HubStep {...props} lookup={lookup} />);
  expect(lookup).not.toHaveBeenCalled();
  await press("Tìm vị trí người gửi");
  expect(screen.getByText("Vị trí khác")).toBeTruthy();
  await press("Vị trí A");
  await press("Tìm vị trí người nhận");
  expect(screen.queryByText("Đề xuất")).toBeNull();
  await press("Vị trí B");
  expect(screen.getAllByText("Đề xuất")).toHaveLength(1);
  expect(screen.getAllByText(/Tổng khoảng cách địa lý/)).toHaveLength(2);
  expect(select).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole("button", { name: "Chọn Hub Cổ Nhuế → Hub Sóng Thần" }));
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ sourceId: "HUB-CN" }));
  expect(lookup.mock.calls).toEqual([[contact.address], [draft.buyer.address]]);
});

it.each([0, 403, 408, 429, 503])("allows manual selection after lookup error %s", async status => {
  render(<HubStep {...props} lookup={async () => { throw new HubHttpError(status, "ERROR"); }} />);
  await press("Tìm vị trí người gửi");
  expect(screen.queryByText("Đề xuất")).toBeNull();
  fireEvent.press(screen.getAllByText("Chọn tuyến")[0]);
  expect(select).toHaveBeenCalledTimes(1);
});

it("does not guess when no valid coordinates are returned", async () => {
  expect(readPlaces([null, {}, { ...sender, latitude: 300 }, { ...buyer, longitude: null }])).toEqual([]);
  render(<HubStep {...props} lookup={async () => []} />);
  await press("Tìm vị trí người gửi");
  expect(screen.getByText("Không tìm thấy vị trí phù hợp.")).toBeTruthy();
  expect(screen.getAllByText("Chọn tuyến")).toHaveLength(2);
});

it("discards an outstanding request when the address changes", async () => {
  let finish!: (value: unknown) => void;
  const lookup: Lookup = () => new Promise(resolve => { finish = resolve; });
  const view = render(<HubStep {...props} lookup={lookup} />);
  await press("Tìm vị trí người gửi");
  view.rerender(<HubStep {...props} draft={{ ...draft, sender: draft.buyer }} lookup={lookup} />);
  await act(async () => finish([sender]));
  expect(screen.queryByText(sender.placeName)).toBeNull();
  expect(screen.getByText("Tìm vị trí người gửi")).toBeTruthy();
});

it("never geocodes canonical stop addresses or replaces a selected edit route", () => {
  const selection = selectHubPair(draft, catalog.allowlist.pairs[1], catalog);
  const editing = { id: "o", version: 2, number: "order" };
  render(<HubStep {...props} usable draft={{ ...draft, editing, selection }} lookup={jest.fn()} />);
  expect(screen.queryByText("Tìm vị trí người gửi")).toBeNull();
  expect(screen.getAllByText("Đã chọn")).toHaveLength(1);
  expect(select).not.toHaveBeenCalled();
});

it("matches public landmarks exactly and never sends an unsupported address", () => {
  expect(publicLandmark("  Chợ Bến Thành ")).toBe("ben-thanh");
  expect(publicLandmark("Cho Da Lat")).toBe("da-lat");
  expect(publicLandmark("Chợ Bến Thành, 0900000000")).toBeUndefined();
  const lookup = jest.fn();
  render(<HubStep {...props} draft={{ ...draft, sender: { ...contact, address: "Địa chỉ riêng" } }} lookup={lookup} />);
  expect(screen.queryByText("Tìm vị trí người gửi")).toBeNull();
  expect(screen.getAllByText("Chọn tuyến")).toHaveLength(2);
  expect(lookup).not.toHaveBeenCalled();
});
