import { Map as MapView } from "@maplibre/maplibre-react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { getCurrentPositionAsync, requestForegroundPermissionsAsync } from "expo-location";
import { AddressStep, HubStep, foldHubName } from "../features/shop/create-order/wizard-steps";
import LocationPickerMap from "../features/shop/create-order/location-picker-map";
import { destinationGap, locateSender } from "../features/shop/create-order/shop-location";
import { type HubCatalog } from "../features/shop/create-order/hub-fixture";

jest.mock("expo-location", () => ({
  Accuracy: { High: 4 },
  requestForegroundPermissionsAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
}));
jest.mock("react-native-safe-area-context", () => ({ SafeAreaView: jest.requireActual("react-native").View }));
jest.mock("@maplibre/maplibre-react-native", () => {
  const { View } = jest.requireActual("react-native");
  return { Map: "TestMap", Camera: View, Layer: View, GeoJSONSource: View };
});

const sender = { label: "GPS", latitude: 10.8924, longitude: 106.7582 };
const buyer = { label: "Ghim", latitude: 13.0254, longitude: 109.3212 };
const catalog: HubCatalog = {
  source: "LIVE",
  catalog: { version: "v", hubs: [
    { id: "SGN", name: "Sóng Thần", location: sender, zone: "S", active: true, capabilities: ["SEND"] },
    { id: "WH-PYE-01", name: "Hòa Hiệp", location: buyer, zone: "P", active: true, capabilities: [] },
    { id: "NTR", name: "Khánh Hòa", location: { latitude: 12.2485, longitude: 109.1834 },
      zone: "K", active: true, capabilities: ["RECEIVE"] },
    { id: "DLA", name: "Hòa Phú", location: { latitude: 12.5785, longitude: 107.9685 },
      zone: "D", active: true, capabilities: ["RECEIVE"] },
  ] },
  allowlist: { catalogVersion: "v", pairs: ["DLA", "NTR"].map(destinationId => ({ sourceId: "SGN", destinationId })) },
};
const contact = { address: "Khu vực A", contact: "Test", phone: "0000000000" };
const draft = { draftId: "d", shopId: "s", lines: [], sender: contact, buyer: { ...contact, address: "Phú Yên" } };
const onPin = jest.fn();
const props = { live: true, draft, showErrors: false, onChange: jest.fn(), onPin };
const hub = { draft, catalog, loading: false, usable: false, onSelect: jest.fn(), onEdit: jest.fn(), onRetry: jest.fn() };
const permission = requestForegroundPermissionsAsync as jest.Mock;
const gps = getCurrentPositionAsync as jest.Mock;
const press = async (label: string) => act(async () => { fireEvent.press(screen.getByText(label)); });

beforeEach(() => {
  jest.clearAllMocks();
  permission.mockResolvedValue({ granted: true });
});
afterEach(() => { jest.useRealTimers(); });

it.each([8, 950])("requires explicit permission action and confirmation even with accuracy %i m", async accuracy => {
  gps.mockResolvedValue({ coords: { ...sender, accuracy, altitude: 10 } });
  render(<AddressStep {...props} />);
  expect(permission).not.toHaveBeenCalled();
  await press("Sử dụng vị trí hiện tại");
  expect(onPin).not.toHaveBeenCalled();
  expect(screen.getByText(/Chỉ xác nhận/)).toBeTruthy();
  await press("Xác nhận vị trí GPS");
  expect(onPin).toHaveBeenCalledWith("sender", { ...sender, label: "GPS ±" + accuracy + " m" });
  expect(props.onChange).not.toHaveBeenCalled();
});

it("keeps map and manual flow on permission denial", async () => {
  permission.mockResolvedValue({ granted: false });
  render(<AddressStep {...props} />);
  await press("Sử dụng vị trí hiện tại");
  expect(screen.getByText(/Chưa cấp quyền/)).toBeTruthy();
  expect(screen.getAllByText("Chọn trên bản đồ")).toHaveLength(2);
  expect(gps).not.toHaveBeenCalled();
});

it("bounds the wait for a fix", async () => {
  jest.useFakeTimers();
  gps.mockReturnValue(new Promise(() => {}));
  const result = expect(locateSender()).rejects.toThrow("timeout");
  await jest.advanceTimersByTimeAsync(16000);
  await result;
});

it("ignores a pending fix on address or draft replacement", async () => {
  let resolve!: (value: unknown) => void;
  gps.mockReturnValue(new Promise(done => { resolve = done; }));
  const { rerender } = render(<AddressStep {...props} />);
  await press("Sử dụng vị trí hiện tại");
  rerender(<AddressStep {...props} draft={{ ...draft, sender: { ...contact, address: "B" } }} />);
  await act(async () => resolve({ coords: sender }));
  expect(screen.queryByText("Xác nhận vị trí GPS")).toBeNull();
  expect(onPin).not.toHaveBeenCalled();
});

it("does not turn the initial viewport into a pin, and confirms the latest tap in lng/lat order", () => {
  const confirm = jest.fn();
  render(<LocationPickerMap address="Phú Yên" confirm={confirm} close={jest.fn()} />);
  const map = screen.UNSAFE_getByType(MapView);
  fireEvent(map, "didFinishLoadingMap");
  fireEvent.press(screen.getByText("Xác nhận vị trí"));
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.press(map, { nativeEvent: { lngLat: [109, 13] } });
  fireEvent.press(map, { nativeEvent: { lngLat: [buyer.longitude, buyer.latitude] } });
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText("Xác nhận vị trí"));
  expect(confirm).toHaveBeenCalledWith({ ...buyer, label: "Ghim bản đồ" });
});

it("offers a retry and a way out when the map fails", () => {
  const close = jest.fn();
  render(<LocationPickerMap address="A" close={close} confirm={jest.fn()} />);
  fireEvent(screen.UNSAFE_getByType(MapView), "didFailLoadingMap");
  expect(screen.getByText("Tải lại bản đồ")).toBeTruthy();
  fireEvent.press(screen.getByText("Quay lại"));
  expect(close).toHaveBeenCalled();
});

it("explains an unreachable WH-PYE-01 without adding a route or auto-selecting one", () => {
  expect(destinationGap(catalog, catalog.allowlist.pairs, { sender, buyer })?.destination.id).toBe("WH-PYE-01");
  render(<HubStep {...hub} pins={{ sender, buyer }} />);
  expect(screen.getByText(/Hòa Hiệp.*Chưa có tuyến/)).toBeTruthy();
  expect(screen.getAllByText(/Tổng khoảng cách địa lý/)).toHaveLength(1);
  expect(screen.getAllByText(/Tổng khoảng cách địa lý/)[0].props.children.join("")).toMatch(/87,/);
  expect(hub.onSelect).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText("Xác nhận cặp kho và tiếp tục"));
  expect(hub.onSelect).toHaveBeenCalledWith(expect.objectContaining({ sourceId: "SGN", destinationId: "NTR" }));
});

it("offers unranked routes without a second point and no invented pair for an empty network", () => {
  const { rerender } = render(<HubStep {...hub} pins={{ sender }} />);
  expect(screen.queryByText("Phương án được đề xuất")).toBeNull();
  expect(screen.getByLabelText("Tìm tuyến theo tên kho")).toBeTruthy();
  rerender(<HubStep {...hub} pins={{ sender, buyer }} catalog={{ ...catalog, allowlist: { catalogVersion: "v", pairs: [] } }} />);
  expect(screen.getByText("Chưa tìm thấy cặp kho phù hợp")).toBeTruthy();
  expect(screen.queryByText("Xác nhận cặp kho và tiếp tục")).toBeNull();
});

it("invalidates an already returned but unconfirmed pin on changes including A-B-A",async () => {
  gps.mockResolvedValue({coords:{...sender,accuracy:8}});
  const ui = render(<AddressStep {...props}/>);
  await press("Sử dụng vị trí hiện tại");
  expect(screen.getByText("Xác nhận vị trí GPS")).toBeTruthy();
  ui.rerender(<AddressStep {...props} draft={{ ...draft,sender:{ ...contact,address:"B" } }}/>);
  ui.rerender(<AddressStep {...props}/>);
  expect(screen.queryByText("Xác nhận vị trí GPS")).toBeNull();
});
it("keeps second GPS request live while removing the previous suggestion",async () => {
  gps.mockResolvedValueOnce({coords:{...sender,accuracy:10}}).mockResolvedValueOnce({coords:{...sender,accuracy:21}});
  render(<AddressStep {...props}/>);
  await press("Sử dụng vị trí hiện tại");
  await press("Sử dụng vị trí hiện tại");
  await press("Xác nhận vị trí GPS");
  expect(onPin).toHaveBeenCalledWith("sender",expect.objectContaining({label:"GPS ±21 m"}));
});
it("matches Vietnamese warehouse names without changing the direction",()=>{
  expect(foldHubName("  SÓNG   Thần > ĐỨC Trọng ")).toBe("song than > duc trong");
});
