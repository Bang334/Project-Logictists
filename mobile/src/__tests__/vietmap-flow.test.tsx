import { useState } from "react";
import { TextInput } from "react-native";
import { act,fireEvent,render,screen } from "@testing-library/react-native";
import { AddressLocation } from "../features/shop/create-order/address-location";
import { vietmapProvider } from "../features/shop/create-order/address-provider";
import { FreightSummary } from "../features/shop/order-management/freight-summary";
import type { Place } from "../features/shop/create-order/place-picker";
const point={latitude:10.772,longitude:106.698,label:"Chợ Bến Thành"};
jest.mock("../features/shop/create-order/shop-location",()=>({
  locateSender:async()=>({latitude:10.772,longitude:106.698,label:"GPS ±8 m"})
}));
jest.mock("react",()=>({...jest.requireActual("react"),
  lazy:()=>jest.requireMock("../features/shop/create-order/location-picker-map").default
}));
jest.mock("../features/shop/create-order/location-picker-map",()=>({
  __esModule:true,default:({confirm}:{confirm:(p:Place)=>void})=>{
    const Text=jest.requireActual("react-native").Text;
    return <Text onPress={()=>confirm({...point,label:"Ghim"})}>Đặt thử</Text>;
  }
}));
const send=jest.fn();
const provider=vietmapProvider(send);
function Form({buyer=false}:{buyer?:boolean}){
  const [address,set]=useState("Chợ Bến");
  const [pin,change]=useState<Place>();
  return <><TextInput accessibilityLabel={buyer?"Nhận":"Gửi"} value={address} onChangeText={set}/>
    <AddressLocation side={buyer?"buyer":"sender"} point={pin} provider={provider} address={address} onChange={change} onText={set}/></>;
}
const press=async(name:string)=>act(async()=>{fireEvent.press(screen.getAllByText(name)[0]);});
const tick=async()=>act(async()=>{await jest.advanceTimersByTimeAsync(420);});
const opt="Cho phép tra cứu địa chỉ và ghim";
beforeEach(()=>{send.mockReset();jest.useFakeTimers();});
afterEach(()=>{jest.useRealTimers();});
it.each(["GPS","pin"])("resolves %s without confirming or transmitting extras",async kind=>{
  send.mockResolvedValue([point]);
  render(<Form/>);
  await tick();
  expect(send).not.toHaveBeenCalled();
  await press(opt);
  if(kind==="GPS") await press("Sử dụng vị trí hiện tại");
  else { await press("Chọn trên bản đồ");await press("Đặt thử"); }
  await tick();
  expect(send).toHaveBeenCalledWith({action:"reverse",consent:true,latitude:point.latitude,longitude:point.longitude},expect.anything());
  expect(screen.getByLabelText("Gửi").props.value).toBe(point.label);
  expect(screen.queryByText(/Đã xác nhận/)).toBeNull();
  fireEvent.changeText(screen.getByLabelText("Bổ sung địa chỉ"),"Cổng A");
  await press(kind==="GPS"?"Xác nhận vị trí GPS":"Xác nhận ghim khớp địa chỉ");
  expect(screen.getByLabelText("Gửi").props.value).toBe("Cổng A, "+point.label);
  expect(send).toHaveBeenCalledTimes(1);
});
test("suggest then place, isolated sender and buyer",async()=>{
  send.mockResolvedValueOnce([{handle:"vm",label:"Chợ Bến Thành"}]).mockResolvedValueOnce([point]);
  render(<><Form/><Form buyer/></>);
  await press(opt);await tick();await press(point.label);await tick();
  expect(send.mock.calls[1][0]).toEqual({action:"place",consent:true,handle:"vm"});
  expect(screen.getByLabelText("Nhận").props.value).toBe("Chợ Bến");
  expect(screen.getByLabelText("Gửi").props.value).toBe(point.label);
  await press("Xác nhận ghim khớp địa chỉ");
  expect(screen.getByText(/Đã xác nhận/)).toBeTruthy();
});
test("late reverse cannot overwrite typed address",async()=>{
  let done!:(a:Place[])=>void;
  send.mockImplementation(()=>new Promise(resolve=>{done=resolve;}));
  render(<Form/>);
  await press(opt);await press("Sử dụng vị trí hiện tại");await tick();
  fireEvent.changeText(screen.getByLabelText("Gửi"),"Hồ Gươm");
  await act(async()=>done([point]));
  expect(screen.getByLabelText("Gửi").props.value).toBe("Hồ Gươm");
});
test("show increase without creating payment or consent",()=>{
  render(<FreightSummary data={{hubEstimatedAmountVnd:100000,hubFinalAmountVnd:120000,hubPaidAt:null,
    hubPaidAmountVnd:null,hubAutomaticFreight:true}}/>);
  expect(screen.getByText(/Tăng 20.000 ₫ so với dự kiến/)).toBeTruthy();
  expect(screen.getByText("Chưa thanh toán")).toBeTruthy();
});

test("offline reverse leaves manual confirmation available without carrying old text",async()=>{
  send.mockRejectedValueOnce(Error("offline"));
  render(<Form/>);
  await press(opt);await press("Sử dụng vị trí hiện tại");await tick();
  expect(screen.getByLabelText("Gửi").props.value).toBe("");
  fireEvent.changeText(screen.getByLabelText("Địa chỉ cho ghim"),"Chợ Bến Thành");
  await press("Xác nhận vị trí GPS");
  expect(screen.getByLabelText("Gửi").props.value).toBe("Chợ Bến Thành");
  expect(screen.getByText(/Đã xác nhận/)).toBeTruthy();
});

test("revoking lookup cancels suggestions, including late responses",async()=>{
  let finish!:(rows:unknown[])=>void;
  send.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
  render(<Form/>);
  await press(opt);await tick();
  await press("Dừng tra cứu");
  await act(async()=>finish([{handle:"late",label:"Không được hiện"}]));
  expect(screen.queryByText("Không được hiện")).toBeNull();
  fireEvent.changeText(screen.getByLabelText("Gửi"),"Địa chỉ thủ công");
  await tick();
  expect(send).toHaveBeenCalledTimes(1);
});
test("confirmed summary hides actions until edit and does not renew consent",async()=>{
  send.mockResolvedValueOnce([{handle:"vm",label:point.label}]).mockResolvedValueOnce([point]);
  render(<Form/>);
  await press(opt);await tick();await press(point.label);await tick();
  await press("Xác nhận ghim khớp địa chỉ");
  expect(screen.queryByText("Chọn trên bản đồ")).toBeNull();
  expect(screen.queryByText(opt)).toBeNull();
  await press("Chỉnh sửa");await tick();
  expect(screen.getByText(opt)).toBeTruthy();
  expect(screen.queryByText("Đã xác nhận")).toBeNull();
  expect(send).toHaveBeenCalledTimes(2);
});
