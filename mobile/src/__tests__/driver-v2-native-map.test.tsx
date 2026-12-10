import { fireEvent, render, screen } from "@testing-library/react-native";
import NativeDriverMap from "../features/driver-v2/map/native-map";
import { readDriverMap } from "../features/driver-v2/map/read-map";
import { createDriverV2Repository } from "../features/driver-v2/repository";

const mockFit = jest.fn();
jest.mock("@maplibre/maplibre-react-native", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    Map: (props: React.ComponentProps<typeof View>) => <View {...props} testID="native-map" />,
    Camera: React.forwardRef(function Camera(_props, ref) {
      React.useImperativeHandle(ref, () => ({ fitBounds: mockFit }));
      return null;
    }),
    GeoJSONSource: ({ id, data, children }: React.PropsWithChildren<{ id: string; data: unknown }>) =>
      <View testID={id} accessibilityLabel={JSON.stringify(data)}>{children}</View>,
    Layer: ({ id, layout }: { id: string; layout?: unknown }) => <View testID={id} accessibilityLabel={JSON.stringify(layout)} />,
  };
});

test("native style failure offers retry; a fully rendered map fits the published route", async () => {
  const repository = createDriverV2Repository();
  const session = repository.signIn("dv1.qa");
  const projection = await readDriverMap(repository, session, "dv1-asgn-plan-dv3", () => true, async () => []);
  render(<NativeDriverMap projection={projection} selectStop={jest.fn()} />);
  expect(screen.getByTestId("dv6-published")).toBeTruthy();
  const stops = JSON.parse(screen.getByTestId("dv6-stops").props.accessibilityLabel).features;
  expect(stops.map((stop: { properties: { sequence: string } }) => stop.properties.sequence)).toEqual(["1", "2+"]);
  expect(screen.getByTestId("dv6-stop-sequence").props.accessibilityLabel).toContain('"text-font":["Noto Sans Regular"]');
  expect(screen.getByRole("button", { name: "Vừa tuyến" })).toBeDisabled();
  fireEvent(screen.getByTestId("native-map"), "didFailLoadingMap");
  expect(screen.getByRole("alert")).toHaveTextContent(/Không tải được bản đồ nền/);
  fireEvent.press(screen.getByRole("button", { name: "Thử lại bản đồ" }));
  fireEvent(screen.getByTestId("native-map"), "didFinishRenderingMapFully");
  expect(mockFit).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Về vị trí GPS" })).toBeDisabled();
});
