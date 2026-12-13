import { fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { createDriverHubAdapter } from "../features/hub-live/driver-adapter";
import { projectPublishedPlan } from "../features/driver-v2/loading-plan/product-plan";
import { loadStep, packageSteps, sequenceFor, unloadPreview } from "../features/driver-v2/loading-plan/model";
import { paintScene } from "../features/driver-v2/loading-plan/renderer";
import { LoadingPlanViewer } from "../features/driver-v2/loading-plan/screens";

type Detail = Awaited<ReturnType<ReturnType<typeof createDriverHubAdapter>["detail"]>>;
const metrics = { frame: { x: 0, y: 0, width: 360, height: 760 }, insets: { top: 24, bottom: 24, left: 0, right: 0 } };
const packages = ["base", "top"].map(id => ({ id, code: id.toUpperCase(), lengthMm: 400, widthMm: 300, heightMm: 200, weightG: "1000" }));
const detail = { trip: { id: "trip", version: 5 }, assignment: { id: "a", driverId: "d", version: 2, status: "ACCEPTED" },
  stops: (["LOAD", "UNLOAD"] as const).map((action, index) => ({ id: "stop-" + index, sequence: index + 1, address: "Kho",
    tasks: packages.map(pkg => ({ id: action + pkg.id, action, order: { id: "order" }, package: pkg })) })) } as unknown as Detail;
const path = (packageId: string, zMm: number, lift = 0) => ({ packageId, isClear: true,
  points: [{ xMm: 120, yMm: 70, zMm }, { xMm: 120, yMm: 70, zMm: zMm + lift }, { xMm: 2600, yMm: 70, zMm: zMm + lift }],
  blockerPackageIds: [] });
const top = path("top", 200, 40), base = path("base", 0);
const draft = (unloadPaths = [top, base], deliveryStep = 2) => ({ tripId: "trip", plan: { id: "plan", revision: 2, sourceTripVersion: 3,
  cargoBay: { doorPosition: "REAR", lengthMm: 3000, widthMm: 2000, heightMm: 2000 },
  steps: [{
    stepNumber: 1, taskIds: ["LOADbase", "LOADtop"], placements: packages.map((pkg, index) => ({
      packageId: pkg.id, xMm: 120, yMm: 70, zMm: index * 200, effectiveLengthMm: 400, effectiveWidthMm: 300,
      effectiveHeightMm: 200, orientation: "ALIGNED_0", supportPackageId: index ? "base" : null,
    })),
    accessPaths: [{ packageId: "base", isClear: false, points: [], blockerPackageIds: ["top"] }, top,
      { ...base, packageId: "another-step" }],
    weightBalance: { status: "MODERATE", totalWeightKg: 2, cgXMm: null, cgYMm: 220, lateralImbalancePercent: 15, longitudinalImbalancePercent: 30 },
  }, { stepNumber: deliveryStep, taskIds: ["UNLOADbase", "UNLOADtop"], placements: [], unloadPaths, weightBalance: null }],
} });

test("reads step-scoped paths and previews each unload on the previous layout", () => {
  const plan = projectPublishedPlan(draft(), detail)!;
  const loaded = loadStep(plan, "1");
  expect(loaded.step.accessPaths).toMatchObject([{ packageId: "base", isClear: false, blockerPackageIds: ["top"] }, { packageId: "top" }]);
  expect(loaded.step.weightBalance).toMatchObject({ status: "MODERATE", totalWeightKg: 2, cgXMm: null });
  expect(plan.steps[1].weightBalance).toBeNull();
  expect(packageSteps(plan, "base")).toMatchObject([
    { index: 0, task: { action: "LOAD" } },
    { index: 1, position: 1, task: { action: "UNLOAD" } },
  ]);
  const guide = sequenceFor(plan, "UNLOAD")[0].tasks.map(t => t.packageId);
  expect(guide).toEqual(["top", "base"]);
  expect(guide).toEqual(guide.map((_, i) => unloadPreview(plan, 1, i)?.current?.packageId));
  const before = unloadPreview(plan, 1, 0)!;
  expect(before.current?.packageId).toBe("top");
  expect(before.current?.pointsMm[1][2]).toBe(240);
  expect(unloadPreview(plan, 1, 1)).toMatchObject({ current: { packageId: "base" }, scene: { boxes: [{ packageId: "base" }] } });
  expect(unloadPreview(plan, 1, 2)?.scene.boxes).toEqual([]);
  expect(loaded.scene.boxes).toHaveLength(2);
  expect(paintScene(before.scene, "side", 1, "top", false, before.current))
    .not.toBe(paintScene(before.scene, "side", 1, "top"));
});

test("withholds order that unloads a support first, paths for a missing previous step and empty paths", () => {
  for (const response of [draft([base, top]), draft([top, base], 3), draft([])]) {
    const plan = projectPublishedPlan(response, detail)!;
    expect(plan.steps[1].unloadPaths).toEqual([]);
    expect(unloadPreview(plan, 1, 0)).toBeNull();
    expect(sequenceFor(plan, "UNLOAD")[0].tasks).toEqual([]);
  }
});

test("shows blockers and supports previous, next and reset without changing the plan", () => {
  const plan = projectPublishedPlan(draft(), detail)!;
  const { unmount } = render(<SafeAreaProvider initialMetrics={metrics}>
    <LoadingPlanViewer plan={plan} live back={jest.fn()} />
  </SafeAreaProvider>);
  fireEvent.press(screen.getByLabelText("Trình tự dỡ"));
  expect(screen.getByText("Kiện cần dỡ · TOP, BASE")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("Mô hình"));
  fireEvent.press(screen.getByLabelText("Chọn kiện BASE"));
  expect(screen.getByText("Đường lấy kiện bị cản theo kế hoạch")).toBeTruthy();
  expect(screen.getByText("Kiện cản · TOP")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("Cân bằng và kích thước thùng"));
  expect(screen.getByText("Trọng tâm X")).toBeTruthy();
  expect(screen.getAllByText("Chưa có dữ liệu").length).toBeGreaterThan(0);
  fireEvent.press(screen.getByLabelText("Bước sau"));
  fireEvent.press(screen.getByLabelText("Xem từng kiện dỡ"));
  expect(screen.getByText("Kiện TOP")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("Kiện tiếp theo"));
  expect(screen.getByText("Kiện BASE")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("Kiện trước"));
  expect(screen.getByText("Kiện TOP")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("Kiện tiếp theo"));
  fireEvent.press(screen.getByLabelText("Về bố trí ban đầu"));
  expect(screen.getByText("Đã xem 0/2 kiện · Còn 2 kiện trên hình")).toBeTruthy();
  expect(plan.steps[0].placements).toHaveLength(2);
  unmount();
});
