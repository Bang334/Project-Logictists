import { act, render, fireEvent, screen } from "@testing-library/react-native";
import { AppState, Text } from "react-native";
import { DriverGpsPanel, DriverGpsProvider } from "../features/driver-v2/driver-gps-provider";
import type { HubSession } from "../features/hub-live/transport";
import { HubHttpError } from "../features/hub-live/transport";
import type { createDriverHubAdapter } from "../features/hub-live/driver-adapter";
import type { AssignmentList } from "../contracts";

const mockPending = jest.fn();
const mockAck = jest.fn();
const mockStop = jest.fn();
const mockWatch = jest.fn(async () => mockStop);
const mockWake = new Set<(wake: boolean) => Promise<void>>();
let mockRunning = false;
jest.mock("expo-crypto",()=>({randomUUID:()=>"local-test-id",CryptoDigestAlgorithm:{SHA256:"SHA256"},digestStringAsync:async()=>"test-digest"}));
jest.mock("expo-location",()=>({getBackgroundPermissionsAsync:async()=>({granted:true})}));
jest.mock("../features/driver-v2/gps/background-mode",()=>({productBackgroundEnabled:()=>true,
  loadBackgroundLocation:async()=>jest.requireMock("../features/driver-v2/gps/native-background").backgroundLocation}));
jest.mock("../features/driver-v2/gps/native-background",()=>({backgroundLocation:{
  requestPermission:async()=>true, start:async()=>mockRunning=true,stop:async()=>{ mockRunning=false; },
  subscribe:(fn:(wake:boolean)=>Promise<void>)=>{mockWake.add(fn);return ()=>mockWake.delete(fn);},
  canUpload:async()=>mockRunning, registered:async()=>mockRunning, extend:async()=>mockRunning,
  isTracking:()=>mockRunning,reconcile:async()=>mockRunning,
}}));
jest.mock("../features/driver-v2/gps/expo-foreground",()=>({
  locationPermission:async()=>"FOREGROUND",liveNativeForeground:{watch:()=>mockWatch()},
}));
jest.mock("../features/driver-v2/gps/native-store",()=>({gpsDeviceStore:async()=>({
  summary:async()=>({pending:0,rejected:0,confirmed:null,measured:null,received:null}),pendingBatch:mockPending,acknowledge:mockAck,
})}));
const idle=async()=>act(async()=>{});
const advance=async(ms:number)=>act(async()=>{await jest.advanceTimersByTimeAsync(ms);});
const prior=AppState.currentState;
beforeEach(()=>{jest.useFakeTimers();jest.clearAllMocks();mockPending.mockResolvedValue([]);AppState.currentState="active";});
afterEach(()=>{jest.useRealTimers();AppState.currentState=prior;});
function setup(){
  const session={expiresAt:new Date(Date.now()+3600000).toISOString(),user:{id:"actor"}} as HubSession;
  const execution={id:"scope",tripId:"t",assignmentId:"a",tripVersion:4,startedAt:new Date(Date.now()-180000).toISOString(),
    expiresAt:new Date(Date.now()+300000).toISOString()};
  const renew=jest.fn(async()=>({...execution,expiresAt:new Date(Date.now()+300000).toISOString()}));
  const uploadGps=jest.fn();
  const api={uploadGps,renew,latestGps:async()=>null} as unknown as ReturnType<typeof createDriverHubAdapter>;
  const onExpired=jest.fn(), onError=jest.fn();
  const props={session,execution,api,authority:"local",assignmentVersion:1,isCurrent:()=>true,
    onError,onExpired,onRenew:jest.fn(),allowBackground:true};
  function tree(route:string,auth=true,completed=false){
    const rows=[{id:"a",version:1,status:"ACCEPTED",trip:{id:"t",status:completed?"COMPLETED":"IN_PROGRESS"}}] as AssignmentList["data"];
    return <DriverGpsProvider session={auth?session:undefined} assignments={rows}>
      {route==="work" ? <DriverGpsPanel {...props}/> : <Text>{route}</Text>}
    </DriverGpsProvider>;
  }
  return {...render(tree("work")),tree,renew,onExpired,onError,uploadGps};
}
it.each(["logout","completion"])("keeps one watcher across unmount, Home, schedule and stops on %s",async end=>{
  const {rerender,tree,renew}=setup();
  await idle();
  fireEvent.press(screen.getByText("Bật GPS khi mở chuyến"));
  await idle();
  expect(mockWatch).toHaveBeenCalledTimes(1);
  rerender(tree("home"));
  rerender(tree("schedule"));
  await advance(61000);
  expect(renew).toHaveBeenCalledTimes(1);
  expect(mockStop).not.toHaveBeenCalled();
  rerender(tree("work"));
  await idle();
  expect(mockWatch).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Dừng GPS trên thiết bị")).toBeTruthy();
  rerender(tree("home",end!=="logout",end==="completion"));
  await idle();
  expect(mockStop).toHaveBeenCalledTimes(1);
});
it("uses only authorized native wakes in background and stops after expiry without a wake",async()=>{
  const {rerender,tree,renew}=setup();
  await idle();
  fireEvent.press(screen.getByText("Bật thu GPS nền"));
  await advance(100);
  expect(screen.getByText("Dừng GPS trên thiết bị")).toBeTruthy();
  expect(mockRunning).toBe(true);
  rerender(tree("home"));
  AppState.currentState="background";
  await advance(65000);
  expect(renew).not.toHaveBeenCalled();
  expect(mockRunning).toBe(true);
  await act(async()=>{await Promise.all([...mockWake].flatMap(fn=>[fn(true),fn(true)]));});
  expect(renew).toHaveBeenCalledTimes(1);
  await advance(250000);
  expect(mockRunning).toBe(true);
  await advance(51000);
  expect(mockRunning).toBe(false);
  expect(renew).toHaveBeenCalledTimes(1);
});
it("recovers a transient heartbeat and stops on a real scope denial",async()=>{
  const {renew,onExpired}=setup();
  await idle();
  fireEvent.press(screen.getByText("Bật GPS khi mở chuyến"));
  await idle();
  renew.mockRejectedValueOnce(new HubHttpError(503,"SERVER"));
  await advance(66000);
  expect(renew).toHaveBeenCalledTimes(2);
  expect(mockStop).not.toHaveBeenCalled();
  renew.mockRejectedValueOnce(new HubHttpError(403,"TRACKING_SCOPE_DENIED"));
  await advance(61000);
  expect(onExpired).toHaveBeenCalledTimes(1);
  expect(mockStop).toHaveBeenCalledTimes(1);
});

it("replays an uncertain batch intact and applies reordered ACK to the correct samples",async()=>{
  const {uploadGps}=setup();
  await idle();
  const measured=Date.now()-150000;
  const rows=[1,2].map(sequence=>({sequence,sample:{id:"sample-"+sequence,latitude:10,longitude:106,accuracy:3,
    measuredAt:measured+sequence,capturedAt:measured+sequence,scope:{ownerId:JSON.stringify(["local","actor"]),
      tripId:"t",assignmentId:"a",executionId:"scope",generation:0}}}));
  mockPending.mockResolvedValue(rows);
  const received=Date.now()+9000;
  uploadGps.mockRejectedValueOnce(new TypeError("network")).mockResolvedValueOnce([
    {sequence:"2",receivedAt:new Date(received+1).toISOString()},
    {sequence:"1",receivedAt:new Date(received).toISOString()}]);
  fireEvent.press(screen.getByText("Bật GPS khi mở chuyến"));
  await idle();
  expect(mockAck).not.toHaveBeenCalled();
  await advance(10100);
  expect(uploadGps).toHaveBeenCalledTimes(2);
  expect(uploadGps.mock.calls[0].slice(2,4)).toEqual(uploadGps.mock.calls[1].slice(2,4));
  expect(uploadGps.mock.calls[1][2][0].measuredAt).toBe(new Date(measured+1).toISOString());
  expect(mockAck).toHaveBeenCalledWith(expect.objectContaining({executionId:"scope"}),[
    {id:"sample-2",receivedAt:received+1},{id:"sample-1",receivedAt:received}]);
});
it("does not resume or renew an expired execution after a long outage",async()=>{
  const {renew,onExpired}=setup();
  await idle();
  renew.mockRejectedValue(new HubHttpError(503,"OUTAGE"));
  fireEvent.press(screen.getByText("Bật GPS khi mở chuyến"));
  await idle();
  await advance(305000);
  expect(onExpired).toHaveBeenCalledTimes(1);
  expect(mockStop).toHaveBeenCalledTimes(1);
  const attempts=renew.mock.calls.length;
  renew.mockReset();
  expect(attempts).toBeGreaterThan(1);
  await advance(90000);
  expect(renew).not.toHaveBeenCalled();
});

it("does not restart a stopped watcher or synthesize a stationary fix",async()=>{
  const {rerender,tree,uploadGps}=setup();
  await idle();
  fireEvent.press(screen.getByText("Bật GPS khi mở chuyến"));
  await idle();
  await advance(125000);
  expect(uploadGps).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText("Dừng GPS trên thiết bị"));
  await idle();
  rerender(tree("schedule"));
  rerender(tree("work"));
  await idle();
  expect(mockWatch).toHaveBeenCalledTimes(1);
  expect(mockStop).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Bật GPS khi mở chuyến")).toBeTruthy();
});
