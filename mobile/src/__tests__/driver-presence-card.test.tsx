import type { EffectCallback } from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { DriverPresenceCard } from "../features/driver-v2/presence-card";

jest.mock("expo-router", () => ({
  useFocusEffect: (effect: EffectCallback) => jest.requireActual<typeof import("react")>("react").useEffect(effect, [effect]),
}));
jest.mock("expo-crypto", () => ({ randomUUID: () => "presence-qa-request-1" }));

const warehouse = { id: "warehouse-a", code: "WH-SGN-01", name: "Kho Sóng Thần" };
const shift = { id: "shift-a", startsAt: "2026-12-12T00:00:00.000Z", endsAt: "2026-12-12T10:00:00.000Z" };
const confirmation = { id: "presence-a", warehouse, confirmedAt: "2026-12-12T01:00:00.000Z" };

test("an available driver selects a warehouse and retries the same request after a connection failure", async () => {
  const read = jest.fn().mockResolvedValue({ status: "AVAILABLE", shift, warehouses: [warehouse], confirmation: null });
  const confirm = jest.fn().mockRejectedValueOnce(new Error("connection lost")).mockResolvedValueOnce(confirmation);
  const { unmount } = render(<DriverPresenceCard read={read} confirm={confirm} />);
  await screen.findByText("Đang rảnh trong ca");
  const button = () => screen.getByRole("button", { name: "Xác nhận có mặt tại kho" });
  expect(button()).toBeDisabled();
  fireEvent.press(screen.getByRole("button", { name: "WH-SGN-01 · Kho Sóng Thần" }));
  fireEvent.press(button());
  expect(await screen.findByRole("alert")).toHaveTextContent("Chưa xác nhận được có mặt tại kho. Vui lòng thử lại.");
  fireEvent.press(button());
  expect(await screen.findByText(/Đã xác nhận tại Kho Sóng Thần/)).toBeTruthy();
  expect(confirm.mock.calls).toEqual([[shift.id, warehouse.id, "presence-qa-request-1"], [shift.id, warehouse.id, "presence-qa-request-1"]]);
  unmount();

  read.mockResolvedValue({ status: "AVAILABLE", shift, warehouses: [warehouse], confirmation });
  render(<DriverPresenceCard read={read} confirm={confirm} />);
  expect(await screen.findByText(/Đã xác nhận tại Kho Sóng Thần/)).toBeTruthy();
});

test("a driver on a trip has no warehouse confirmation action", async () => {
  const read = jest.fn().mockResolvedValue({ status: "ON_TRIP", shift, warehouses: [], confirmation });
  render(<DriverPresenceCard read={read} confirm={jest.fn()} />);
  expect(await screen.findByText("Đang làm chuyến")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Xác nhận có mặt tại kho" })).toBeNull();
});
