import { AppState } from "react-native";
import { fireEvent, act } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { DriverProductLayout, DriverProductLogin, DriverProductWorkspace, useDriverProduct } from "../features/driver-v2/product-read";

const mockMemory = new Map<string,string>();
jest.mock("expo-secure-store", () => ({
  getItem: (key: string) => mockMemory.get(key),
  setItem: (key: string,value: string) => mockMemory.set(key,value),
}));
jest.mock("expo-constants", () => ({
  ...jest.requireActual("expo-constants").default,
  expoConfig: { extra: { androidQaChannel:"team" }, android: { package:"com.smarttms.driver" } },
}));

function Login() {
  const product = useDriverProduct();
  return product && <DriverProductLogin product={product}/>;
}
function Workspace({kind}:{kind:"account"|"home"}) {
  const product = useDriverProduct();
  return product && <DriverProductWorkspace product={product} kind={kind}/>;
}
function mount() {
  return renderRouter({"driver-v2/_layout":DriverProductLayout, "driver-v2/login":Login,
    "driver-v2/index":()=> <Workspace kind="home"/>, "driver-v2/account":()=> <Workspace kind="account"/>},
    {initialUrl:"/driver-v2/login"});
}
const original = process.env.EXPO_PUBLIC_API_URL;
const key = "smarttms.team.DRIVER";
const origin = "http://127.0.0.1:4018";
const json = (data:unknown,status=200) => new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}});
const profile = {id:"user",username:"test",fullName:"Test Driver",role:"DRIVER",
  grants:[{scopeType:"COMPANY",role:"DRIVER",branchId:null,permissions:[]}]};
const requests:string[]=[];
let revoked=false;
let driverId="driver";
beforeEach(()=>{
  mockMemory.clear();
  requests.length=0;
  revoked=false;
  driverId="driver";
  process.env.EXPO_PUBLIC_API_URL=origin;
  jest.spyOn(global,"fetch").mockImplementation(async url=>{
    const path=new URL(String(url)).pathname;
    requests.push(path);
    if(path==="/auth/login") return json({accessToken:"test",expiresAt:new Date(Date.now()+3600000).toISOString(),user:profile});
    if(path==="/auth/profile") return revoked?json({code:"SESSION_INVALID"},401):json(profile);
    if(path==="/auth/logout") return json({loggedOut:true});
    if(path==="/hub/driver/assignments") return json({driver:{id:driverId,fullName:"Test Driver",
      homeBranch:{id:"b",code:"B",name:"Branch"}},items:[],nextOffset:null});
    return json({},404);
  });
});
afterEach(()=>{
  jest.restoreAllMocks();
  if(original===undefined) delete process.env.EXPO_PUBLIC_API_URL;
  else process.env.EXPO_PUBLIC_API_URL=original;
});
async function loginThenDestroy() {
  const ui=mount();
  fireEvent.changeText(await screen.findByLabelText("Tên đăng nhập"),"test");
  fireEvent.changeText(screen.getByLabelText("Mật khẩu"),"test-value");
  fireEvent.press(screen.getByRole("button",{name:"Đăng nhập"}));
  await screen.findByText("Chuyến của tôi");
  ui.unmount();
  expect(requests).not.toContain("/auth/logout");
  expect(mockMemory.get(key)).toBeTruthy();
}
it("revalidates on recreation and revokes once only for explicit logout",async()=>{
  await loginThenDestroy();
  requests.length=0;
  mount();
  await screen.findByText("Chuyến của tôi");
  expect(requests.slice(0,2)).toEqual(["/auth/profile","/hub/driver/assignments"]);
  fireEvent.press(screen.getByRole("tab",{name:"Tài khoản"}));
  fireEvent.press(await screen.findByRole("button",{name:"Đăng xuất"}));
  await screen.findByLabelText("Tên đăng nhập");
  expect(mockMemory.get(key)).toBe("");
  expect(requests.filter(path=>path==="/auth/logout")).toHaveLength(1);
});
it.each(["expired","revoked","reassigned"])("rejects %s resume",async mode=>{
  await loginThenDestroy();
  if(mode==="expired") mockMemory.set(key,JSON.stringify({...JSON.parse(mockMemory.get(key)!),expiresAt:new Date(0).toISOString()}));
  if(mode==="revoked") revoked=true;
  if(mode==="reassigned") driverId="another";
  requests.length=0;
  mount();
  await act(async()=>{});
  await screen.findByLabelText("Tên đăng nhập");
  expect(screen.queryByText("Chuyến của tôi")).toBeNull();
  expect(mockMemory.get(key)).toBe("");
  expect(requests.includes("/auth/profile")).toBe(mode!=="expired");
});
it("ignores a late 401 after another controller has restored its session",async()=>{
  await loginThenDestroy();
  let rejectOld!: (value:Response)=>void;
  jest.mocked(global.fetch).mockImplementationOnce(()=>new Promise<Response>(resolve=>{rejectOld=resolve;}));
  const old=mount();
  await act(async()=>{});
  old.unmount();
  mount();
  await screen.findByText("Chuyến của tôi");
  await act(async()=>{rejectOld(json({},401));});
  expect(mockMemory.get(key)).toBeTruthy();
  expect(requests).not.toContain("/auth/logout");
});

it.each([503,408,429,0])("holds the saved identity and retries a transient profile failure (%i)", async status=>{
  await loginThenDestroy();
  const saved=mockMemory.get(key);
  const previous=AppState.currentState;
  AppState.currentState="active";
  jest.useFakeTimers();
  try {
    const fetchMock=jest.mocked(global.fetch);
    if(status) fetchMock.mockResolvedValueOnce(json({},status));
    else fetchMock.mockRejectedValueOnce(new TypeError("network"));
    mount();
    await act(async()=>{});
    expect(screen.queryByLabelText("Tên đăng nhập")).toBeNull();
    expect(mockMemory.get(key)).toBe(saved);
    expect(screen.getByText("Thử kết nối lại")).toBeTruthy();
    await act(async()=>{await jest.advanceTimersByTimeAsync(2050);});
    expect(screen.getByText("Chuyến của tôi")).toBeTruthy();
    expect(requests).not.toContain("/auth/logout");
  } finally { AppState.currentState=previous; jest.useRealTimers(); }
});
it("denies a 403 without erasing the session, then rechecks permission on manual retry",async()=>{
  await loginThenDestroy();
  const saved=mockMemory.get(key);
  jest.mocked(global.fetch).mockResolvedValueOnce(json({},403));
  mount();
  const retry=await screen.findByText("Thử kết nối lại");
  expect(screen.queryByText("Chuyến của tôi")).toBeNull();
  expect(mockMemory.get(key)).toBe(saved);
  fireEvent.press(retry);
  await screen.findByText("Chuyến của tôi");
});

it("keeps a timed out hydration blocked until active and permits only one restore",async()=>{
  await loginThenDestroy();
  const originalState=AppState.currentState;
  const events=jest.spyOn(AppState,"addEventListener");
  const saved=mockMemory.get(key);
  jest.useFakeTimers();
  try {
    AppState.currentState="active";
    const request=jest.mocked(global.fetch);
    request.mockImplementationOnce(()=>new Promise<Response>(()=>{}));
    mount();
    await act(async()=>{});
    expect(screen.queryByLabelText("Tên đăng nhập")).toBeNull();
    await act(async()=>{await jest.advanceTimersByTimeAsync(12001);});
    expect(screen.getByText("Thử kết nối lại")).toBeTruthy();
    expect(mockMemory.get(key)).toBe(saved);
    AppState.currentState="background";
    await act(async()=>{await jest.advanceTimersByTimeAsync(31000);});
    const calls=request.mock.calls.length;
    AppState.currentState="active";
    const wake=events.mock.calls.filter(([name])=>name==="change").pop()?.[1] as (value:string)=>void;
    await act(async()=>{wake("active");wake("active");});
    expect(screen.getByText("Chuyến của tôi")).toBeTruthy();
    expect(request.mock.calls.slice(calls).filter(([url])=>String(url).endsWith("/auth/profile"))).toHaveLength(1);
  } finally { AppState.currentState=originalState; jest.useRealTimers(); }
});

it("bounds retries at 30 seconds without parallel restores",async()=>{
  await loginThenDestroy();
  const old=AppState.currentState;
  AppState.currentState="active";
  jest.useFakeTimers();
  try {
    const started=Date.now(), times:number[]=[];
    const saved=mockMemory.get(key);
    jest.mocked(global.fetch).mockImplementation(async ()=>{times.push(Date.now()-started);return json({},503);});
    mount();
    await act(async()=>{});
    for(const delay of [2,4,8,16,30,30]){
      await act(async()=>{await jest.advanceTimersByTimeAsync(delay*1000);});
    }
    expect(times).toEqual([0,2000,6000,14000,30000,60000,90000]);
    expect(mockMemory.get(key)).toBe(saved);
    expect(screen.queryByLabelText("Tên đăng nhập")).toBeNull();
  } finally { AppState.currentState=old;jest.useRealTimers(); }
});
