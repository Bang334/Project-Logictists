import { photoWireForSend } from "../features/hub-live/live-photo-policy";

type Inputs = Parameters<typeof photoWireForSend>[0];
type Detail = Awaited<ReturnType<Inputs["read"]>>;
const execution = { id: "lease", tripId: "trip", assignmentId: "assignment", tripVersion: 2,
  startedAt: "2026-12-10T07:59:30Z", expiresAt: "2099-12-10T08:29:30Z" };
const target = { stopId: "stop", taskId: "task", packageId: "package", allocationId: "allocation" };
const draft = { uri: "test-photo", capturedAt: "2026-12-10T08:00:38Z" };
const pending = { ...draft, expectedTripVersion: 2, expectedAssignmentVersion: 2,
  size: 2134164, mime: "image/jpeg", sha256: "original-sha", key: "original-key" };
function prepare(tracking: Detail["tracking"] = execution, allocation = target.allocationId, departedAt: string | null = null) {
  const detail = {
    trip: { status:"IN_PROGRESS", id: execution.tripId, version: 7 }, assignment: { status:"ACCEPTED", id: execution.assignmentId, version: 2 }, tracking,
    stops: [{ id: target.stopId, departedAt, tasks: [{ action:"LOAD", rights:{canUploadHandoverPhoto:true,canReplaceHandoverPhoto:false,canReportDamage:true,canUploadIncidentPhoto:true}, id: target.taskId, package: { id: target.packageId },
      allocation: { id: allocation, packageId: target.packageId } }] }],
  } as Detail;
  return { pending: null, draft, execution, target, isCurrent: jest.fn().mockReturnValue(true),
    read: jest.fn().mockResolvedValue(detail), stage: jest.fn().mockResolvedValue(pending) };
}

it("uses current Trip/assignment versions before staging an unsent picture", async () => {
  const args = prepare();
  await photoWireForSend(args);
  expect(args.read).toHaveBeenCalledTimes(1);
  expect(args.stage).toHaveBeenCalledWith({ expectedTripVersion: 7, expectedAssignmentVersion: 2 }, draft);
});

it("keeps the saved PHOTO wire for exact recovery after a send", async () => {
  const args = prepare();
  const exact = Object.freeze(pending);
  await expect(photoWireForSend({ ...args, pending: exact })).resolves.toBe(exact);
  expect(args.read).not.toHaveBeenCalled();
  expect(args.stage).not.toHaveBeenCalled();
});

it.each([
  [null, target.allocationId, null, "TRACKING_SCOPE_DENIED"],
  [{ ...execution, id: "another-lease" }, target.allocationId, null, "TRACKING_SCOPE_DENIED"],
  [execution, "moved-allocation", null, "PACKAGE_TARGET_NOT_FOUND"],
  [execution, target.allocationId, "2026-12-10T08:12:00Z", "PACKAGE_HANDOVER_ALREADY_RECORDED"],
] as const)("keeps the draft when the fresh read rejects its scope", async (lease, allocation, departedAt, code) => {
  const args = prepare(lease, allocation, departedAt);
  await expect(photoWireForSend(args)).rejects.toMatchObject({ code });
  expect(args.stage).not.toHaveBeenCalled();
});

it("leaves the captured draft unstaged if connectivity or the active owner changes during the read", async () => {
  const args = prepare();
  args.read.mockRejectedValueOnce(new Error("offline"));
  await expect(photoWireForSend(args)).rejects.toThrow("offline");
  args.isCurrent.mockReturnValue(false);
  await expect(photoWireForSend(args)).resolves.toBeNull();
  expect(args.stage).not.toHaveBeenCalled();
});

it("incident upload is independent of locked handover after departure",async()=>{
  const args = prepare(execution,target.allocationId,"2026-12-10T08:12:00Z");
  await photoWireForSend({...args,purpose:"INCIDENT"});
  expect(args.stage).toHaveBeenCalledTimes(1);
  await expect(photoWireForSend({...args,purpose:"INCIDENT",pending})).rejects.toMatchObject({code:"PHOTO_SCOPE_CHANGED"});
  const saved = {...pending,purpose:"INCIDENT" as const};
  await expect(photoWireForSend({...args,purpose:"INCIDENT",pending:saved})).resolves.toBe(saved);
  expect(args.read).toHaveBeenCalledTimes(1);
});

it("separates upload, replacement and incident rights on a fresh read",async()=>{
  const args = prepare();
  const detail = await args.read();
  const task = detail.stops[0].tasks[0];
  await expect(photoWireForSend({...args,replace:true})).rejects.toMatchObject({code:"PHOTO_PERMISSION_CHANGED"});
  task.action = "UNLOAD";
  await expect(photoWireForSend({...args,purpose:"INCIDENT"})).resolves.toBe(pending);
  args.stage.mockClear();
  task.rights!.canReportDamage = false;
  await expect(photoWireForSend({...args,purpose:"INCIDENT"})).rejects.toMatchObject({code:"PHOTO_PERMISSION_CHANGED"});
  task.rights = undefined;
  await expect(photoWireForSend(args)).rejects.toMatchObject({code:"PHOTO_PERMISSION_CHANGED"});
  expect(args.stage).not.toHaveBeenCalled();
});
