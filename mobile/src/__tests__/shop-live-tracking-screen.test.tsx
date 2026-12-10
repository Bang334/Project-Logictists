import { render, screen } from "@testing-library/react-native";
import { useOrderRead } from "../features/shop/order-management/use-order-read";
import { ShopShipmentScreen } from "../features/shop/shipment/shipment-screen";
import type { Shipment } from "../features/shop/shipment/shipment-model";
import ShopVehicleMap from "../features/shop/shipment/shop-vehicle-map";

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
  expect(screen.getByText(/^Theo kế hoạch · /)).toBeTruthy();
  expect(screen.getByText(/^Dự báo · /)).toBeTruthy();
  expect(screen.getByText("Hạn cam kết · Chưa có")).toBeTruthy();
  expect(screen.getByText("Chưa đủ dữ liệu đánh giá nguy cơ")).toBeTruthy();
  expect(useOrderRead).toHaveBeenCalledWith(JSON.stringify(["order-a", "eta", "trip-a", "package-a"]), expect.any(Function), 15_000);

  read({ ...tracking, freshness: "STALE", arrivals: tracking.arrivals.map(row =>
    ({ ...row, predictedAt: null, predictionSource: null })) });
  rerender(<ShopShipmentScreen />);
  expect(screen.getByText("GPS đã cũ")).toBeTruthy();
  expect(screen.getByText("Dự báo · Chưa có")).toBeTruthy();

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
