import { DatabaseSync } from "node:sqlite";
import { launchCameraAsync, getPendingResultAsync } from "expo-image-picker";
import { rememberEmbedded, launchSystem, restorePreview, forgetPreview } from "../features/hub-live/system-photo";
import { AppState } from "react-native";
beforeEach(()=>{ Object.defineProperty(AppState,"currentState",{configurable:true,value:"active"}); });
const mockConnection = new DatabaseSync(":memory:");
jest.mock("expo-sqlite",()=>({ openDatabaseAsync: async()=>({
  execAsync:(sql:string)=>mockConnection.exec(sql),
  runAsync:(sql:string,...args:string[])=>mockConnection.prepare(sql).run(...args),
  getFirstAsync:(sql:string,...args:string[])=>mockConnection.prepare(sql).get(...args)
}) }));
jest.mock("expo-image-picker",()=>({launchCameraAsync:jest.fn(),getPendingResultAsync:jest.fn()}));
jest.mock("expo-crypto",()=>({randomUUID:()=>"unique"}));
jest.mock("../features/hub-live/native-live-photo",()=>({fingerprint:async()=>({sha256:"sample"})}));
jest.mock("../features/driver-v2/evidence/native-camera-draft",()=>({cameraDraftFile:(uri:string)=>({uri}),deleteCameraDraft:jest.fn()}));
beforeEach(()=>jest.clearAllMocks());
const uri="file:///cache/ImagePicker/example.jpg";
const success={canceled:false,assets:[{uri,mimeType:"image/jpeg",height:1,width:1}]} as const;
test("cancellation and lost authority never produce a preview",async()=>{
  expect(await launchSystem("a",()=>false)).toBeUndefined();
  expect(launchCameraAsync).not.toHaveBeenCalled();
  (launchCameraAsync as jest.Mock).mockResolvedValueOnce({canceled:true});
  expect(await launchSystem("a",()=>true)).toBeUndefined();
  expect(await restorePreview("a")).toBeUndefined();
});
test("direct camera return remains a local draft with no implicit resubmission",async()=>{
  (launchCameraAsync as jest.Mock).mockResolvedValueOnce(success);
  expect(await launchSystem("a",()=>true)).toMatchObject({uri});
  expect(await restorePreview("b")).toBeUndefined();
  expect(await launchSystem("a",()=>true)).toMatchObject({uri});
  expect(launchCameraAsync).toHaveBeenCalledTimes(1);
  await forgetPreview("a",uri);
  expect(await restorePreview("a")).toBeUndefined();
});
test("a recovered activity result belongs only to the initiating scope",async()=>{
  await restorePreview("b");
  mockConnection.exec("INSERT INTO capture VALUES (1,'original','n')");
  (getPendingResultAsync as jest.Mock).mockResolvedValueOnce(success);
  expect(await restorePreview("other-account")).toBeUndefined();
  expect(await restorePreview("original")).toMatchObject({uri});
  expect(getPendingResultAsync).toHaveBeenCalledTimes(1);
  await forgetPreview("original",uri);
});

test("missing activity result releases slot and never binds untagged late media to another account",async()=>{
  await restorePreview("first");
  mockConnection.exec("INSERT INTO capture VALUES(1,'first','orphan')");
  (getPendingResultAsync as jest.Mock).mockResolvedValueOnce(null);
  expect(await restorePreview("first")).toBeUndefined();
  expect(mockConnection.prepare("SELECT * FROM capture").get()).toBeUndefined();
  (getPendingResultAsync as jest.Mock).mockResolvedValue(success);
  mockConnection.exec("INSERT INTO capture VALUES(1,'other-task','new')");
  expect(await restorePreview("other-task")).toBeUndefined();
  expect(getPendingResultAsync).toHaveBeenCalledTimes(1);
  (launchCameraAsync as jest.Mock).mockResolvedValueOnce({canceled:true});
  expect(await launchSystem("other-user",()=>true)).toBeUndefined();
  expect(launchCameraAsync).toHaveBeenCalledTimes(1);
});

test.each(["account","trip","task","package"])("scope change (%s) keeps confirmed ownership of the local draft",async field=>{
  let current=true;
  const original="owner-"+field;
  (launchCameraAsync as jest.Mock).mockImplementationOnce(async()=>{current=false;return success;});
  expect(await launchSystem(original,()=>current)).toBeUndefined();
  expect(await restorePreview("different-"+field)).toBeUndefined();
  expect(await restorePreview(original)).toMatchObject({uri});
  await forgetPreview(original,uri);
});

test("a lost callback unblocks fallback, a late promise cannot replace the next draft",async()=>{
  jest.useFakeTimers();
  try {
    let late!:(r:typeof success)=>void;
    (launchCameraAsync as jest.Mock).mockReturnValueOnce(new Promise(resolve=>{late=resolve;}));
    const timed=expect(launchSystem("lost",()=>true)).rejects.toThrow("CAMERA_NO_CALLBACK");
    await jest.advanceTimersByTimeAsync(31000);
    await timed;
    const newer=uri.replace("example","second");
    (launchCameraAsync as jest.Mock).mockResolvedValueOnce({...success,assets:[{...success.assets[0],uri:newer}]});
    expect(await launchSystem("next",()=>true)).toMatchObject({uri:newer});
    late(success);
    expect(await restorePreview("lost")).toBeUndefined();
    expect(await restorePreview("next")).toMatchObject({uri:newer});
    await forgetPreview("next",newer);
  } finally {jest.useRealTimers();}
});

test("background time does not retire a valid capture and another scope cannot launch over it",async()=>{
  jest.useFakeTimers();
  const listener=jest.spyOn(AppState,"addEventListener");
  try {
    let done!:(result:typeof success)=>void;
    (launchCameraAsync as jest.Mock).mockReturnValueOnce(new Promise(resolve=>{done=resolve;}));
    const first=launchSystem("first-active",()=>true);
    await jest.advanceTimersByTimeAsync(1);
    const change=listener.mock.calls[0][1] as (value:string)=>void;
    change("background");
    await jest.advanceTimersByTimeAsync(90000);
    await expect(launchSystem("other-package",()=>true)).rejects.toThrow("CAMERA_ALREADY_PENDING");
    change("active");
    done(success);
    expect(await first).toMatchObject({uri});
    expect(await restorePreview("other-package")).toBeUndefined();
    await forgetPreview("first-active",uri);
  } finally {listener.mockRestore();jest.useRealTimers();}
});

test("embedded draft is retained separately and cannot overwrite a locked preview", async()=>{
  await rememberEmbedded("incident",uri);
  await expect(rememberEmbedded("incident",uri+"2")).rejects.toThrow("PREVIEW_ALREADY_EXISTS");
  expect(await restorePreview("handover")).toBeUndefined();
  expect(await restorePreview("incident")).toMatchObject({uri});
  await forgetPreview("incident",uri);
});
