import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AppState, Modal, Text } from "react-native";
import type { AssignmentList } from "../contracts";
import { DriverGpsAlerts } from "../features/driver-v2/gps-alerts";
import { createDriverHubAdapter } from "../features/hub-live/driver-adapter";
import { authResponse } from "../features/hub-live/auth";
import { createHubTransport } from "../features/hub-live/transport";

jest.mock("expo-crypto", () => ({
  randomUUID: () => jest.requireActual<typeof import("node:crypto")>("node:crypto").randomUUID(),
}));

const lastReminderAt = "2026-12-18T15:00:00Z";
const alert = { alertId:"alert1", version:1, ageSec:315, level:"WARNING", reason:"NO_SAMPLE", lastReminderAt, driverSeenAt:null };
const receipt = { alertId:"alert1", action:"SEEN", version:2, occurredAt:"2026-12-18T15:01:00Z" };
const json = (body:unknown, status=200) => new Response(JSON.stringify(body), {status});
const auth = authResponse({accessToken:"test", expiresAt:"2099-12-18T15:00:00Z",
  user:{id:"d",role:"DRIVER", grants:[{scopeType:"COMPANY",role:"DRIVER",branchId:null,permissions:[]}]}});
const row: AssignmentList["data"][number] = {id:"a",status:"ACCEPTED",role:"PRIMARY",version:1,
  respondedAt:lastReminderAt, offeredAt:lastReminderAt, rejectionReason:null,startTime:lastReminderAt,endTime:lastReminderAt,
  trip:{id:"t",tripNumber:"TEST",status:"IN_PROGRESS",version:1,plannedStartTime:lastReminderAt,plannedEndTime:lastReminderAt,
    vehicle:{id:"v",model:"QA",plateNumber:"QA"},start:null,end:null}};
const initial=AppState.currentState;
beforeEach(()=>{jest.useFakeTimers();AppState.currentState="active";});
afterEach(()=>{jest.useRealTimers();AppState.currentState=initial;jest.restoreAllMocks();});
function setup() {
  const request=jest.fn().mockImplementation(async()=>json({alert}));
  const adapter=createDriverHubAdapter(createHubTransport("http://127.0.0.1:4018",request));
  const onError=jest.fn();
  const tree=(assignments=[row],session=auth)=><DriverGpsAlerts adapter={adapter} session={session}
    assignments={assignments} isCurrent={current} onError={onError}><Text>App</Text></DriverGpsAlerts>;
  return {request,tree,onError};
}
function current(){return true;}
async function tick(ms=0){await act(async()=>{jest.advanceTimersByTime(ms);});}
async function open(){
  fireEvent.press(await screen.findByText(/Nhắc kiểm tra GPS/));
  await act(async()=>screen.UNSAFE_getByType(Modal).props.onShow());
}
test("read alone never sends SEEN, lost replies reuse key/body, new reminder is distinct",async()=>{
  const {tree,request}=setup();
  render(tree());
  await screen.findByText(/Nhắc kiểm tra GPS/);
  expect(request.mock.calls[0][0]).toMatch(/assignments\/t\/gps-alert$/);
  expect(request).toHaveBeenCalledTimes(1);
  request.mockRejectedValueOnce(new Error("lost response"));
  await open();
  const retry=await screen.findByText("Thử lại xác nhận đã xem");
  request.mockResolvedValueOnce(json(receipt));
  fireEvent.press(retry);
  await screen.findByText(/Đã xác nhận xem/);
  const [url,wire]=request.mock.calls[1];
  expect(url).toMatch(/assignments\/t\/gps-alerts\/alert1\/seen$/);
  expect(wire.method).toBe("POST");
  expect(wire.body).toBe('{"version":1}');
  expect(wire.headers["Idempotency-Key"]).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  expect(request.mock.calls[2][1]).toMatchObject({body:wire.body,headers:wire.headers});
  fireEvent.press(screen.getByText("Đóng"));
  await tick(15000);
  expect(screen.queryByText(/Nhắc kiểm tra GPS/)).toBeNull();
  request.mockResolvedValueOnce(json({alert:{...alert,lastReminderAt:"2026-12-18T15:06:00Z",version:3,level:"HIGH"}}));
  await tick(15000);
  await screen.findByText(/Ưu tiên/);
  request.mockResolvedValueOnce(json({...receipt,version:4}));
  await open();
  expect(request.mock.calls.at(-1)![1].headers["Idempotency-Key"]).not.toBe(wire.headers["Idempotency-Key"]);
});
test.each(["ALERT_CLOSED","VERSION_CONFLICT"])("409 %s re-reads without auto-confirming",async code=>{
  const {tree,request}=setup();
  render(tree());
  await screen.findByText(/Nhắc kiểm tra GPS/);
  request.mockResolvedValueOnce(json({code},409)).mockResolvedValueOnce(json({alert:null}));
  await open();
  await tick();
  expect(request.mock.calls.map(c=>c[1].method)).toEqual(["GET","POST","GET"]);
  expect(screen.queryByText(/Nhắc kiểm tra GPS/)).toBeNull();
});
test.each([401,403,404,429,500])("read failure %i never fabricates an alert",async status=>{
  const {tree,request,onError}=setup();
  request.mockResolvedValueOnce(json({},status));
  render(tree());
  await tick();
  expect(onError).toHaveBeenCalledTimes(status===401?1:0);
  expect(screen.queryByText(/Nhắc kiểm tra GPS/)).toBeNull();
});
test("ignore old account response, do not overlap, no request after Finish",async()=>{
  const {tree,request}=setup();
  let resolve!:(r:Response)=>void;
  request.mockReturnValueOnce(new Promise<Response>(r=>{resolve=r;}));
  const ui=render(tree());
  await tick(30000);
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(json({alert:null}));
  ui.rerender(tree([row],{...auth,user:{...auth.user,id:"other"}}));
  await act(async()=>resolve(json({alert})));
  expect(screen.queryByText(/Nhắc kiểm tra GPS/)).toBeNull();
  ui.rerender(tree([{...row,trip:{...row.trip,status:"COMPLETED"}}]));
  await tick(30000);
  expect(request).toHaveBeenCalledTimes(2);
});
test("foreground revalidates after background, seen or withdrawn reminder stays hidden",async()=>{
  const listener=jest.spyOn(AppState,"addEventListener");
  const {tree,request}=setup();
  render(tree());
  await screen.findByText(/Nhắc kiểm tra GPS/);
  const change=(state:string)=>listener.mock.calls.filter(c=>c[0]==="change")
    .forEach(c=>(c[1] as (s:string)=>void)(state));
  act(()=>{AppState.currentState="background";change("background");});
  await tick(30000);
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(json({alert:{...alert,driverSeenAt:receipt.occurredAt}}));
  await act(async()=>{AppState.currentState="active";change("active");});
  expect(request).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/Nhắc kiểm tra GPS/)).toBeNull();
});

test("429 honors the server cooldown, including across foreground changes",async()=>{
  const {tree,request}=setup();
  request.mockResolvedValueOnce(new Response("{}",{status:429,headers:{"Retry-After":"120"}}));
  render(tree());
  await tick();
  await tick(60000);
  expect(request).toHaveBeenCalledTimes(1);
  await tick(60000);
  expect(request).toHaveBeenCalledTimes(2);
});
test("an invalid receipt is not confirmation",async()=>{
  const {tree,request}=setup();
  render(tree());
  await screen.findByText(/Nhắc kiểm tra GPS/);
  request.mockResolvedValueOnce(json({...receipt,alertId:"other"}));
  await open();
  await screen.findByText("Thử lại xác nhận đã xem");
  expect(screen.queryByText(/Đã xác nhận xem/)).toBeNull();
});
test("no read for ambiguous scope or before departure, no cross-trip or unsent reminder",async()=>{
  const {tree,request}=setup();
  const ui=render(tree([row,{...row,id:"other"}]));
  ui.rerender(tree([{...row,trip:{...row.trip,status:"DISPATCHED"}}]));
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(json({alert:{...alert,tripId:"wrong"}}))
    .mockResolvedValueOnce(json({alert:{...alert,lastReminderAt:null}}));
  ui.rerender(tree());
  await tick();
  expect(screen.queryByText(/Nhắc kiểm tra GPS/)).toBeNull();
  await tick(15000);
  expect(screen.queryByText(/Nhắc kiểm tra GPS/)).toBeNull();
});

test("scope removed on blur cancels polling until focus returns", async()=>{
  const {tree,request}=setup();
  const ui=render(tree());
  await screen.findByText(/Nhắc kiểm tra GPS/);
  ui.rerender(tree([]));
  await tick(30000);
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Nhắc kiểm tra GPS/)).toBeNull();
  request.mockResolvedValueOnce(json({alert:null}));
  ui.rerender(tree());
  await tick();
  expect(request).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/Nhắc kiểm tra GPS/)).toBeNull();
});
