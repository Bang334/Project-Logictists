import { CurrentWork } from "../features/driver-v2/task-first";
import { operationalTask } from "../features/driver-v2/operational-task";
import { render, screen } from "@testing-library/react-native";
import { ShiftStatus } from "../features/driver-v2/shift-status";
jest.mock("expo-router", () => ({ useIsFocused: () => true }));
test("no warehouse controls during shift or on trip",async () => {
  const read = jest.fn().mockResolvedValueOnce({ status:"AVAILABLE",shift:{startsAt:"2026-12-12T00:00:00Z",endsAt:"2026-12-12T10:00:00Z"} })
    .mockResolvedValueOnce({status:"ON_TRIP",shift:null});
  const ui = render(<ShiftStatus read={read} refreshedAt="initial"/>);
  expect(await screen.findByText(/Trong ca/)).toBeTruthy();
  expect(screen.queryAllByRole("button")).toHaveLength(0);
  ui.rerender(<ShiftStatus read={read} refreshedAt="new"/>);
  expect(await screen.findByText(/Đang làm chuyến/)).toBeTruthy();
});
test("unknown shift cannot claim availability",async () => {
  render(<ShiftStatus refreshedAt="initial" read={jest.fn().mockRejectedValue(new Error("offline"))}/>);
  expect(await screen.findByText(/Chưa xác minh/)).toBeTruthy();
  expect(screen.queryByText(/rảnh/i)).toBeNull();
});

test("manual departure does not display a wait instruction without GPS readyAt", () => {
  const op = operationalTask({assignment:{status:"ACCEPTED"},trip:{status:"IN_PROGRESS",actualStartTime:"time",plannedStartTime:"time"},
    tracking:null,stops:[],readiness:{visit:null,action:"depart",canFinish:false,reason:""}});
  render(<CurrentWork op={op}/>);
  expect(screen.getByText(/Đã đủ điều kiện xác nhận xe rời kho/)).toBeTruthy();
  expect(screen.queryByText(/Giữ xe|Chờ kho/)).toBeNull();
});

test.each(["arrive","depart"] as const)("assignment recovery without a presence flag uses backend %s", action=>{
  const op = operationalTask({assignment:{status:"ACCEPTED"},trip:{status:"DISPATCHED",actualStartTime:null,plannedStartTime:"time"},
    tracking:null,stops:[],readiness:{visit:null,action,canFinish:false,reason:""}});
  render(<CurrentWork op={op}/>);
  expect(screen.getByText(action==="arrive"?/Chỉ xác nhận khi xe đã đến/:/Đã đủ điều kiện/)).toBeTruthy();
  expect(screen.queryByText(/Có mặt tại kho/)).toBeNull();
});
