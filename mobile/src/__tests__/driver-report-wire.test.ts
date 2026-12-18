import { act, renderHook } from "@testing-library/react-native";
import { createDriverHubAdapter } from "../features/hub-live/driver-adapter";
import { HubHttpError, type HubSession, type HubTransport } from "../features/hub-live/transport";
import { useTripReports } from "../features/driver-v2/incidents/use-trip-reports";

jest.mock("../features/driver-v2/use-foreground-refresh", () => ({useForegroundRefresh:jest.fn()}));
jest.mock("expo-crypto", () => ({randomUUID:()=> "command-1234567890"}));
const date = "2026-12-17T08:20:00Z";
const receipt = {tripId:"trip", commandId:"command", id:"report", status:"OPEN", version:1, receivedAt:date};
const draft = {kind:"ACCIDENT",continuation:"UNKNOWN",note:"Thử"} as const;
function setup() {
  const command = jest.fn(), get = jest.fn();
  const adapter = createDriverHubAdapter({command,get} as unknown as HubTransport);
  const session = {user:{role:"DRIVER",id:"owner"}} as HubSession;
  const params = {adapter,session,authority:"test",detail:{trip:{id:"trip",status:"DISPATCHED",version:7},
    assignment:{status:"ACCEPTED",id:"a",version:4}},lease:{id:"lease",tripId:"trip",expiresAt:"2099-01-01T00:00:00Z"},
    history:false,openHistory:jest.fn(),reload:jest.fn(),isCurrent:()=>true,onError:jest.fn()} as unknown as Parameters<typeof useTripReports>[0];
  const ui = renderHook((props:typeof params)=>useTripReports(props)!,{initialProps:params});
  return {ui,params,adapter,session,command,get};
}
test("uncertain submission replays identical key, versions, timestamp and path",async()=>{
  const {ui,command} = setup();
  command.mockRejectedValueOnce(new TypeError("network")).mockResolvedValueOnce(receipt);
  await act(async()=>{await ui.result.current.submit(draft);});
  expect(ui.result.current.command).toBe("UNCERTAIN");
  await act(async()=>{ui.result.current.reconcile();ui.result.current.reconcile();});
  expect(command).toHaveBeenCalledTimes(2);
  const wire = command.mock.calls[0][1];
  expect(wire.path).toBe("/hub/driver/assignments/trip/executions/lease/trip-incidents");
  expect(JSON.parse(wire.body)).toEqual({...draft,expectedAssignmentVersion:4,expectedTripVersion:7,observedAt:expect.any(String)});
  expect(command.mock.calls[1][1]).toEqual(wire);
  expect(ui.result.current.command).toBe("READY");
});
test("never replay in another login",async()=>{
  const {ui,params,session,command} = setup();
  command.mockRejectedValueOnce(new Error());
  await act(async()=>{await ui.result.current.submit(draft);});
  ui.rerender({...params,session:{...session}});
  expect(ui.result.current.command).toBe("READY");
  ui.result.current.reconcile();
  expect(command).toHaveBeenCalledTimes(1);
});
test("conflict requests fresh assignment without retry",async()=>{
  const {ui,params,command} = setup();
  command.mockRejectedValueOnce(new HubHttpError(409,"VERSION_CONFLICT"));
  await act(async()=>{await ui.result.current.submit(draft);});
  expect(params.reload).toHaveBeenCalledTimes(1);
  expect(command).toHaveBeenCalledTimes(1);
});
test("history enforces trip scope and reads dispatcher response",async()=>{
  const {adapter,session,get} = setup();
  get.mockResolvedValue({page:1,pageSize:20,total:1,items:[{...receipt,...draft,locationNote:null,observedAt:date,
    status:"ACKNOWLEDGED", acknowledgedAt:date,resolvedAt:null,latestDriverMessage:"Đã nhận"}]});
  expect((await adapter.tripReports(session,"trip",1)).items[0].driverMessage).toBe("Đã nhận");
  await expect(adapter.tripReports(session,"other",1)).rejects.toThrow("WRONG_TRIP");
});

test("only editable trip text follows a renewed lease within one login and assignment",()=>{
  const {ui,params,session,command}=setup();
  ui.result.current.saveDraft?.(draft);
  ui.rerender({...params,lease:{...params.lease!,id:"renewed"}});
  expect(ui.result.current.draft).toEqual(draft);
  expect(ui.result.current.command).toBe("READY");
  ui.rerender({...params,session:{...session}});
  expect(ui.result.current.draft).toBeUndefined();
  expect(command).not.toHaveBeenCalled();
});
