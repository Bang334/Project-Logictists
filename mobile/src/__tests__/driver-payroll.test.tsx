import { View } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { createDriverHubAdapter } from "../features/hub-live/driver-adapter";
import type { HubSession, HubTransport } from "../features/hub-live/transport";
import { incomeView, formatVnd, payrollMonth, PayrollCard, type IncomeView } from "../features/driver-v2/payroll";

it("uses Vietnam month at UTC day boundary and exact decimal digits", () => {
  expect(payrollMonth(new Date("2026-12-31T17:00:00Z"))).toBe("2027-01");
  expect(formatVnd("0")).toBe("0 ₫");
  expect(formatVnd("-9007199254740993123")).toBe("-9.007.199.254.740.993.123 ₫");
  expect(formatVnd(null)).toBe("Chưa có số liệu");
  expect(() => formatVnd("1e8")).toThrow();
});
it("drops a late response after switching month and does not label final amounts paid", async () => {
  let finish!: (v: IncomeView) => void;
  const read = jest.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(null).mockResolvedValueOnce({ estimate:false, total:"0 ₫", lines:[] });
  render(<PayrollCard read={read} />);
  fireEvent.press(screen.getByText("Thu nhập của tôi"));
  fireEvent.press(screen.getByLabelText("Tháng trước"));
  expect(await screen.findByText("Chưa có bảng lương tháng này")).toBeTruthy();
  expect(read.mock.calls[0][1].aborted).toBe(true);
  await act(async () => finish({ estimate:true, total:"1 ₫", lines:[] }));
  expect(screen.queryByText("1 ₫")).toBeNull();
  fireEvent.press(screen.getByText(/Tháng .*▾/));
  fireEvent.press(screen.getByText("Năm sau"));
  fireEvent.press(screen.getByText("Tháng 1"));
  expect(await screen.findAllByText("0 ₫")).toHaveLength(2);
  expect(screen.queryByText(/đã thanh toán/i)).toBeNull();
});
it("retries and clears financial data on owner remount", async () => {
  const read = jest.fn().mockRejectedValueOnce(new Error()).mockResolvedValue({ estimate:true, total:"1 ₫", lines:[] });
  const ui = render(<View><PayrollCard key="one" read={read} /></View>);
  fireEvent.press(screen.getByText("Thu nhập của tôi"));
  fireEvent.press(await screen.findByText("Thử lại"));
  expect(await screen.findByText("Tạm tính")).toBeTruthy();
  ui.rerender(<View><PayrollCard key="two" read={read} /></View>);
  expect(screen.queryByText("1 ₫")).toBeNull();
});

it("uses the authenticated driver and sends only month", async () => {
  const get = jest.fn().mockResolvedValue({ month:"2026-12", payroll:null });
  const api = createDriverHubAdapter({ get } as unknown as HubTransport);
  const session = { user: {role:"DRIVER"} } as HubSession;
  const data = await api.payrollSummary(session,"2026-12");
  expect(get).toHaveBeenCalledWith(session,"/hub/driver/payroll/summary?month=2026-12",undefined);
  expect(incomeView(data,"2026-12")).toBeNull();
  await expect(api.payrollSummary(session,"2026-13")).rejects.toThrow();
  await expect(api.payrollSummary({ user:{role:"CUSTOMER"} } as HubSession,"2026-12")).rejects.toThrow();
  expect(get).toHaveBeenCalledTimes(1);
});
it("renders the supplied net without deriving it from other components", () => {
  const payroll = { isEstimate:true, currency:"VND", reviewIssueCount:2, amounts:{
    base:null, trip:"0", meals:"50000", overtime:"120.01", gross:"200", deductions:"-5", net:"9007199254740993" } };
  const result = incomeView({ month:"2026-12", payroll },"2026-12");
  expect(result?.total).toBe("9.007.199.254.740.993 ₫");
  expect(result?.lines.map(l=>l.value)).toEqual(["Chưa có số liệu","0 ₫","50.000 ₫","120,01 ₫","200 ₫","-5 ₫","2"]);
  expect(() => incomeView({month:"2026-11",payroll},"2026-12")).toThrow();
});

it("shows verified payment status and a review count without inventing a reason", async () => {
  render(<PayrollCard read={async () => ({status:"PAID", estimate:false, total:"5 ₫",lines:[{label:"Cần đối soát",value:"2"}]})} />);
  fireEvent.press(screen.getByText("Thu nhập của tôi"));
  expect(await screen.findByText("Đã thanh toán")).toBeTruthy();
  expect(screen.getByText("Có 2 mục cần đối soát.")).toBeTruthy();
  expect(screen.queryByText("Tạm tính")).toBeNull();
});
