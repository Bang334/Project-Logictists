import { damageBlock, evidenceKey, photoBlock, readRights } from "../features/hub-live/evidence-rights";
import { createDriverHubAdapter } from "../features/hub-live/driver-adapter";
import type { HubSession, HubTransport } from "../features/hub-live/transport";

const flags = { canUploadHandoverPhoto:true,canReplaceHandoverPhoto:true,canReportDamage:true,canUploadIncidentPhoto:true };
const load = { action:"LOAD", ...readRights(flags) };
test("uses explicit grants even for a completed LOAD before departure and denies future or unverified tasks",()=>{
  const completed = {...load,status:"COMPLETED"};
  expect(photoBlock(completed,"HANDOVER",true)).toBeUndefined();
  expect(photoBlock({...load,departedAt:"time"},"HANDOVER",false)).toBeTruthy();
  expect(photoBlock({...load,departedAt:"time"},"INCIDENT",false)).toBeUndefined();
  expect(photoBlock({action:"UNLOAD",...readRights({...flags,canReplaceHandoverPhoto:false,handoverLockedReason:"PACKAGE_OUTSIDE_CUSTODY"})},"HANDOVER",true)).toMatch(/trách nhiệm/);
  expect(damageBlock({...load,action:"UNLOAD"})).toBeUndefined();
  expect(damageBlock({...load,...readRights({...flags,canReportDamage:false})})).toBeTruthy();
  expect(readRights({...flags,canReportDamage:"false"})).toEqual({});
  expect(photoBlock({},"INCIDENT",false)).toBeTruthy();
  expect(photoBlock({...load,...readRights({...flags,canUploadIncidentPhoto:false})},"INCIDENT",false)).toBeTruthy();
});
test("preserves v23 queue keys and separates incident, task, owner and lease",()=>{
  const parts=["host","user","trip","assignment","execution","stop","task","package","allocation"];
  expect(evidenceKey(parts,"HANDOVER")).toBe(JSON.stringify(parts));
  const incident=evidenceKey(parts,"INCIDENT");
  expect(incident).not.toBe(evidenceKey(parts));
  parts.forEach((_,i)=>expect(incident).not.toBe(evidenceKey(parts.map((v,j)=>j===i?"other":v),"INCIDENT")));
});
test("reads multiple incident photos without counting them as handover and rejects a wrong-purpose receipt",async()=>{
  const proof={stopTaskId:"t",packageId:"p",allocationId:"a",uploadedAt:"2026-12-15T12:00:00Z"};
  const claim={sha256:"hash",size:5,mime:"image/jpeg",purpose:"INCIDENT" as const};
  const session={user:{role:"DRIVER",id:"driver"}} as HubSession;
  const api=createDriverHubAdapter({get:async()=>[{...proof,id:"old"},...["i1","i2"].map(id=>({...proof,id,purpose:"INCIDENT"}))],
    uploadPhoto:async()=>({...proof,...claim,executionId:"e",purpose:"HANDOVER",evidenceId:"id",verifiedAt:proof.uploadedAt,replacesId:null})
  } as unknown as HubTransport);
  const execution={id:"e",tripId:"trip"} as Parameters<typeof api.proofs>[1];
  expect((await api.proofs(session,execution)).map(p=>p.purpose)).toEqual(["HANDOVER","INCIDENT","INCIDENT"]);
  await expect(api.photo(session,execution,{stopId:"s",taskId:"t",packageId:"p",allocationId:"a"},claim,{} as FormData,"key"))
    .rejects.toThrow("BAD_PROOF_RECEIPT");
});

test("TV2 readiness switches incident authority from LOAD to UNLOAD and requires exact allocation",async()=>{
  const get=jest.fn();
  const api=createDriverHubAdapter({get} as unknown as HubTransport);
  const session={user:{role:"DRIVER",id:"driver"}} as HubSession;
  const item={...flags,action:"UNLOAD",handoverProofId:null,canReplaceHandoverPhoto:false,
    stopId:"stop",taskId:"task",allocationId:"alloc",packageId:"pkg"};
  get.mockResolvedValue({tripVersion:9,assignmentVersion:2,items:[item]});
  const ready=await api.proofReadiness(session,"trip");
  expect(get).toHaveBeenCalledWith(session,"/hub/driver/assignments/trip/proof-readiness");
  expect(ready.expectedTripVersion).toBe(9);
  expect(damageBlock(ready.items[0])).toBeUndefined();
  get.mockResolvedValue({tripVersion:9,assignmentVersion:2,items:[{...item,canReplaceHandoverPhoto:true}]});
  await expect(api.proofReadiness(session,"trip")).rejects.toThrow("INVALID_PHOTO_RIGHTS");
});

test("history after finish uses assignment path, with independent incident events",async()=>{
  const get=jest.fn();
  const api=createDriverHubAdapter({get} as unknown as HubTransport);
  const session={user:{role:"DRIVER",id:"driver"}} as HubSession;
  const date="2026-12-17T01:00:00Z";
  get.mockResolvedValue({offset:25,limit:25,total:26,items:[{id:"i",purpose:"INCIDENT",stopId:"s",stopTaskId:"t",
    action:"LOAD",packageId:"p",allocationId:"a",capturedAt:date,uploadedAt:date,supersedesId:null,isCurrent:true,
    incidentEvents:[{id:"ev",incidentId:"damage",occurredAt:date}]}]});
  expect((await api.proofHistory(session,"trip",25)).items[0].events[0].id).toBe("ev");
  expect(get).toHaveBeenCalledWith(session,"/hub/driver/assignments/trip/proof-history?offset=25&limit=25");
});
