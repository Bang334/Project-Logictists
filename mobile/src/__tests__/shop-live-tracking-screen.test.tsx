import { fireEvent, render, screen } from "@testing-library/react-native";
import { useOrderRead } from "../features/shop/order-management/use-order-read";
import { ShopShipmentScreen } from "../features/shop/shipment/shipment-screen";
import type { Shipment } from "../features/shop/shipment/shipment-model";
import ShopVehicleMap from "../features/shop/shipment/shop-vehicle-map";
import { readEtaRestMetadata } from "../features/hub-live/shop";

jest.mock("expo-router", () => ({
  useFocusEffect: jest.fn(),
  useLocalSearchParams: () => ({ orderId: "order-a", view: "eta", tripId: "trip-a", packageId: "package-a" }),
  useRouter: () => ({ canGoBack: () => false }),
}));
jest.mock("../features/shop/shop-session", () => ({
  useShopFixture: () => ({ repository: { live: true } }),
  useOptionalShopRepository: () => ({ live: true }),
}));
jest.mock("../features/shop/order-management/use-order-read", () => ({ useOrderRead: jest.fn() }));
const mockPoint = jest.fn<void, [unknown]>();
jest.mock("@maplibre/maplibre-react-native", () => ({
  Camera: () => null,
  Map: ({ children }: import("react").PropsWithChildren) => children,
  GeoJSONSource: (props: import("react").PropsWithChildren<{ data: unknown }>) => { mockPoint(props.data); return props.children; },
  Layer: () => null,
}));

const asOf = "2026-12-09T10:00:00.000Z";
const tracking = {
  tripId: "trip-a", packageIds: ["package-a"], asOf, freshness: "FRESH",
  position: { longitude: 106.8, latitude: 10.8, measuredAt: asOf },
  arrivals: [{ stopId: "stop-a", sequence: 3, packageIds: ["package-a"], milestone: "ARRIVAL",
    plannedAt: "2026-12-09T11:00:00.000Z", predictedAt: "2026-12-09T10:30:00.000Z",
    actualAt: null, deadlineAt: null, predictionSource: "VALHALLA_PUBLISHED_PLAN", risk: "UNKNOWN" }],
} satisfies NonNullable<Shipment["trips"][number]["liveTracking"]>;

function read(liveTracking?: Shipment["trips"][number]["liveTracking"]) {
  const shipment = {
    id: "order-a", source: { name: "Kho nguồn" }, destination: { name: "Kho đích" },
    totals: { quantity: 1, weightKg: 1, volumeM3: 0.01 }, live: true, packages: [],
    trips: [{ tripId: "trip-a", number: "TRIP-A", status: "IN_PROGRESS", liveTracking, destinationArrivals: [] }],
  };
  jest.mocked(useOrderRead).mockReturnValue({ loading: false, outcome: { data: shipment }, reload: jest.fn() });
}

it("renders distinct Valhalla, planned and commitment states, then clears the projection", () => {
  read(tracking);
  const { rerender } = render(<ShopShipmentScreen />);
  expect(screen.getByText(/^Kế hoạch tại điểm · /)).toBeTruthy();
  expect(screen.getByText(/^Dự báo tại điểm · /)).toBeTruthy();
  expect(screen.getByText("Chưa ghi nhận xe đến kho")).toBeTruthy();
  expect(screen.getByText("Chưa có thời hạn cam kết để đánh giá nguy cơ trễ.")).toBeTruthy();
  expect(useOrderRead).toHaveBeenCalledWith(JSON.stringify(["order-a", "eta", "trip-a", "package-a"]), expect.any(Function), 15_000, false, undefined, expect.any(Function));
  const settled = jest.mocked(useOrderRead).mock.calls.at(-1)?.[5];
  expect(settled?.({completed:true,packages:[]})).toBe(false);
  expect(settled?.({completed:true,packages:[{acceptedAt:asOf},{}]})).toBe(false);
  expect(settled?.({completed:false,packages:[{acceptedAt:asOf}]})).toBe(false);
  expect(settled?.({completed:true,packages:[{acceptedAt:asOf}]})).toBe(true);

  read({ ...tracking, freshness: "STALE", arrivals: tracking.arrivals.map(row =>
    ({ ...row, predictedAt: null, predictionSource: null })) });
  rerender(<ShopShipmentScreen />);
  expect(screen.getByText("GPS đã cũ")).toBeTruthy();
  expect(screen.getByText("Vị trí đã cũ. Chờ GPS mới để dự báo.")).toBeTruthy();

  read();
  rerender(<ShopShipmentScreen />);
  expect(screen.queryByText("GPS đã cũ")).toBeNull();
  expect(screen.getByText("Chưa có GPS")).toBeTruthy();
});

it("updates the vehicle marker with longitude followed by latitude", () => {
  const { rerender } = render(<ShopVehicleMap position={{ longitude: 106.8, latitude: 10.8 }} stale={false} />);
  expect(mockPoint).toHaveBeenLastCalledWith({ type: "Point", coordinates: [106.8, 10.8] });
  rerender(<ShopVehicleMap position={{ longitude: 106.9, latitude: 10.9 }} stale />);
  expect(mockPoint).toHaveBeenLastCalledWith({ type: "Point", coordinates: [106.9, 10.9] });
});

it("withholds predictions and risk when the response marks GPS stale", () => {
  read({ ...tracking, freshness: "STALE", arrivals: tracking.arrivals.map(row =>
    ({ ...row, risk: "AT_RISK" })) });
  render(<ShopShipmentScreen />);
  expect(screen.getByText("GPS đã cũ")).toBeTruthy();
  expect(screen.getByText("Vị trí đã cũ. Chờ GPS mới để dự báo.")).toBeTruthy();
  expect(screen.getByText("Chưa có thời hạn cam kết để đánh giá nguy cơ trễ.")).toBeTruthy();
  expect(screen.queryByText(/^Dự báo theo tuyến Valhalla/)).toBeNull();
});

it("withholds predictions from stale measurements even if the GPS label is fresh", () => {
  const boundary = { ...tracking, position: { ...tracking.position, measuredAt: "2026-12-09T09:58:00.000Z" } };
  read(boundary);
  const { rerender } = render(<ShopShipmentScreen />);
  expect(screen.getByText("GPS còn mới")).toBeTruthy();
  read({ ...boundary, position: { ...tracking.position, measuredAt: "2026-12-09T09:57:59.999Z" } });
  rerender(<ShopShipmentScreen />);
  expect(screen.getByText("GPS đã cũ")).toBeTruthy();
  expect(screen.getByText("Vị trí đã cũ. Chờ GPS mới để dự báo.")).toBeTruthy();
});

it("changes package and trip without displaying the previous GPS or another package arrival", () => {
  const packages = [
    { packageId: "package-a", code: "PA" },
    { packageId: "package-b", code: "PB" },
    { packageId: "package-c", code: "PC" },
  ];
  const shipment = {
    id: "order-a", source: { name: "Kho nguồn" }, destination: { name: "Kho đích" },
    totals: { quantity: 3, weightKg: 3, volumeM3: 0.03 }, live: true, packages,
    trips: [
      { tripId: "trip-a", number: "TRIP-A", status: "IN_PROGRESS", liveTracking: tracking,
        packageIds: ["package-a", "package-b"], destinationArrivals: [{ stopId: "stop-b", sequence: 9 }] },
      { tripId: "trip-b", number: "TRIP-B", status: "DISPATCHED", packageIds: ["package-c"], destinationArrivals: [] },
    ],
  };
  jest.mocked(useOrderRead).mockReturnValue({ loading: false, outcome: { data: shipment }, reload: jest.fn() });
  render(<ShopShipmentScreen />);
  expect(screen.getByText("GPS còn mới")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("PB"));
  expect(screen.getByText("Chưa có GPS")).toBeTruthy();
  expect(screen.queryByText(/^Điểm (3|9) ·/)).toBeNull();
  fireEvent.press(screen.getByLabelText("TRIP-B"));
  expect(screen.getByText("Chưa có GPS")).toBeTruthy();
  expect(screen.queryByLabelText("PA")).toBeNull();
});

it("labels rest included by the server without shifting the ETA, then removes it on stale GPS or lost custody", () => {
  read(tracking);
  const { rerender } = render(<ShopShipmentScreen />);
  const eta = screen.getByText(/^Dự báo tại điểm · /).props.children;
  const withRest = { ...tracking, arrivals: tracking.arrivals.map(row => ({
    ...row, ...readEtaRestMetadata("DRIVER_REPORTED", 1800),
  })) };
  read(withRest);
  rerender(<ShopShipmentScreen />);
  expect(screen.getByText(/^Dự báo tại điểm · /).props.children).toEqual(eta);
  expect(screen.getByText("Ước tính nghỉ còn lại theo ghi nhận tài xế · 30 phút")).toBeTruthy();
  read({ ...withRest, freshness: "STALE" });
  rerender(<ShopShipmentScreen />);
  expect(screen.queryByText(/^Ước tính nghỉ còn lại/)).toBeNull();
  read();
  rerender(<ShopShipmentScreen />);
  expect(screen.queryByText(/^Ước tính nghỉ còn lại/)).toBeNull();
  expect(readEtaRestMetadata("PLANNED_TIMELINE", 0)).toEqual({ restBasis: "PLANNED_TIMELINE", includedRestSec: 0 });
  expect(readEtaRestMetadata("UNKNOWN", 60)).toEqual({});
  expect(readEtaRestMetadata("DRIVER_REPORTED", -1)).toEqual({});
});

it("keeps visit, handling and actual separate and drops both estimates on stale GPS", () => {
  const visit = { ...tracking, arrivals: [{ ...tracking.arrivals[0],
    plannedWarehouseArrivalAt: "2026-12-09T08:00:00Z", predictedWarehouseArrivalAt: "2026-12-09T10:15:00Z",
    predictedHandlingAt: "2026-12-09T10:40:00Z", predictionCalculatedAt: asOf }] };
  read(visit);
  const { rerender } = render(<ShopShipmentScreen />);
  expect(screen.getByText(/^Dự kiến xe đến kho .*17:15/)).toBeTruthy();
  expect(screen.getByText(/^Dự kiến đến lượt xử lý hàng .*17:40/)).toBeTruthy();
  expect(screen.getByText(/Dự kiến đến muộn · 2 giờ 15 phút/)).toBeTruthy();
  expect(screen.queryByText(/^Dự báo tại điểm/)).toBeNull();
  read({ ...visit, freshness: "STALE" });
  rerender(<ShopShipmentScreen />);
  expect(screen.queryByText(/^Dự kiến/)).toBeNull();
  expect(screen.getByText(/Đã quá giờ đến kho theo kế hoạch · 2 giờ$/)).toBeTruthy();
  read({ ...visit, freshness: "MISSING", position: null, arrivals: [{ ...visit.arrivals[0], actualWarehouseArrivalAt: asOf }] });
  rerender(<ShopShipmentScreen />);
  expect(screen.getByText(/^Xe đã đến kho/)).toBeTruthy();
  expect(screen.queryByText(/^Dự kiến/)).toBeNull();
  expect(screen.queryByText(/Chưa ghi nhận xe đến kho/)).toBeNull();
});

it("explains a routing error only for a fresh sample and explicit server reason", () => {
  const failed = { ...tracking, arrivals: [{ ...tracking.arrivals[0], predictedAt: null,
    predictionSource: null, predictionUnavailableReason: "NO_SUITABLE_EDGE" }] };
  read(failed);
  const { rerender } = render(<ShopShipmentScreen />);
  expect(screen.getByText(/Chưa tính được tuyến đường/)).toBeTruthy();
  read({ ...failed, freshness: "MISSING", position: null });
  rerender(<ShopShipmentScreen />);
  expect(screen.queryByText(/Chưa tính được tuyến đường/)).toBeNull();
  expect(screen.getByText(/Chưa có vị trí hợp lệ/)).toBeTruthy();
});

it("only shows a receipt for the current trip and separates a real deadline from the plan", () => {
  const shipment = {
    id: "order-a", source: { name: "Kho nguồn" }, destination: { name: "Kho đích" },
    totals: { quantity: 1, weightKg: 1, volumeM3: 0.01 }, live: true,
    packages: [{ packageId: "package-a", acceptedAt: asOf, acceptanceTripId: "trip-b" }],
    trips: [{ tripId: "trip-a", number: "TRIP-A", status: "IN_PROGRESS", packageIds: ["package-a"],
      liveTracking: { ...tracking, arrivals: [{ ...tracking.arrivals[0], deadlineAt: asOf, risk: "AT_RISK" }] },
      destinationArrivals: [] },
      { tripId: "trip-b", number: "TRIP-B", packageIds: ["package-a"], status: "COMPLETED", destinationArrivals: [] }],
  };
  jest.mocked(useOrderRead).mockReturnValue({ loading: false, outcome: { data: shipment }, reload: jest.fn() });
  render(<ShopShipmentScreen />);
  expect(screen.getByText(/trên chuyến này · 0\/1 kiện/)).toBeTruthy();
  expect(screen.getByText("Có nguy cơ giao trễ")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("TRIP-B"));
  expect(screen.getByText(/trên chuyến này · 1\/1 kiện/)).toBeTruthy();
  expect(screen.getByText("Đã kết thúc theo dõi kiện")).toBeTruthy();
  expect(screen.queryByText(/Chưa có dự báo và đánh giá nguy cơ/)).toBeNull();
  expect(screen.queryByText("Có nguy cơ giao trễ")).toBeNull();
});

it.each([
  [undefined, "trip-a", "GPS còn mới"],
  ["package-a", "trip-a", "Đã kết thúc theo dõi kiện"],
  ["package-a", "trip-other", "Chưa có GPS"],
  ["package-a", undefined, "Chưa có GPS"],
  ["package-b", "trip-a", "GPS còn mới"],
])("labels partial receipt only within scope %s / %s", (requestedPackageId, acceptanceTripId, label) => {
  const shipment = {
    id: "order-a", source: { name: "Kho nguồn" }, destination: { name: "Kho đích" },
    totals: { quantity: 2, weightKg: 2, volumeM3: 0.02 }, live: true, requestedPackageId,
    packages: [{ packageId: "package-a", acceptanceTripId, acceptedAt: acceptanceTripId ? asOf : undefined },
      { packageId: "package-b" }],
    trips: [{ tripId: "trip-a", status: "IN_PROGRESS", packageIds: ["package-a", "package-b"],
      liveTracking: { ...tracking, packageIds: ["package-b"], arrivals: [] }, destinationArrivals: [] }],
  };
  jest.mocked(useOrderRead).mockReturnValue({ loading: false, outcome: { data: shipment }, reload: jest.fn() });
  render(<ShopShipmentScreen />);
  expect(screen.getByText(label as string)).toBeTruthy();
});

it("makes partial warehouse receipt and unresolved package visible before the trip status", () => {
  const shipment = { id:"order-a",source:{name:"Kho gửi"},destination:{name:"Kho nhận"},
    totals:{quantity:2,weightKg:2,volumeM3:1},live:true,
    packages:[{packageId:"p1",acceptedAt:asOf,acceptanceTripId:"trip-a"},{packageId:"p2",code:"BOX-2"}],
    trips:[{tripId:"trip-a",number:"TRIP-A",packageIds:["p1","p2"],status:"COMPLETED",destinationArrivals:[]}] };
  jest.mocked(useOrderRead).mockReturnValue({loading:false,outcome:{data:shipment},reload:jest.fn()});
  render(<ShopShipmentScreen/>);
  expect(screen.getByText("Kho đích đã nhận 1/2 kiện")).toBeTruthy();
  expect(screen.getByText(/Còn chờ kho nhận · BOX-2/)).toBeTruthy();
  expect(screen.queryByText("Đã kết thúc theo dõi kiện")).toBeNull();
});
