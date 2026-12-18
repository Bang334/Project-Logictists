import { useCallback, useEffect, useRef, useState } from "react";
import { randomUUID } from "expo-crypto";
import type { createDriverHubAdapter, LiveExecution } from "../../hub-live/driver-adapter";
import { HubHttpError, type HubSession } from "../../hub-live/transport";
import { useForegroundRefresh } from "../use-foreground-refresh";
import type { Draft, Report, TripReports } from "./trip-report";

type Adapter = ReturnType<typeof createDriverHubAdapter>;
type Detail = Awaited<ReturnType<Adapter["detail"]>>;
type Params = {
  adapter: Adapter; session?: HubSession; detail?: Detail; lease?: LiveExecution | null;
  authority:string; history:boolean; openHistory():void; reload():void;
  isCurrent(session:HubSession):boolean; onError(error:unknown):void;
};
type Pending = { body:string; key:string; sending:boolean };
// Retain the exact wire across navigation, never across authenticated sessions.
const drafts = new WeakMap<HubSession, Map<string,Partial<Draft>>>();
const commands = new WeakMap<HubSession, Map<string,Pending>>();
const stamp = (date:string) => new Date(date).toLocaleString("vi-VN", {
  timeZone:"Asia/Ho_Chi_Minh", hour:"2-digit",minute:"2-digit",day:"2-digit",month:"2-digit",year:"numeric",
});
type History = { scope:string; items:Report[]; page:number; more:boolean };

export function useTripReports({ adapter,session,detail,lease,authority,history,openHistory,reload,isCurrent,onError }:Params):TripReports | undefined {
  const tripId = detail?.trip.id;
  const assignmentId = detail?.assignment.id;
  const scope = JSON.stringify([authority,session?.user.id,tripId,assignmentId,lease?.id]);
  const [list,setList] = useState<History>();
  const [error,setError] = useState("");
  const [message,setMessage] = useState<{id:string; label:string}>();
  const [owner,setOwner] = useState({scope,session});
  if (owner.scope !== scope || owner.session !== session) {
    setOwner({scope,session}); setList(undefined); setError(""); setMessage(undefined);
  }
  const [,render] = useState(0);
  const request = useRef<AbortController | undefined>(undefined);
  const current = useRef(scope);
  useEffect(() => {
    current.current = scope;
    return () => { current.current = ""; };
  },[scope,session]);
  const read = useCallback(async (previous?:History) => {
    if (!session || !tripId || !history || !isCurrent(session) || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    try {
      const page = await adapter.tripReports(session,tripId,(previous?.page ?? 0)+1,controller.signal);
      if (controller.signal.aborted || !isCurrent(session) || scope !== current.current) return;
      const items = page.items.map(r => ({ ...r, observedLabel:stamp(r.observedAt), receivedLabel:stamp(r.receivedAt),
        acknowledgedLabel:r.acknowledgedAt ? stamp(r.acknowledgedAt) : undefined,
        resolvedLabel:r.resolvedAt ? stamp(r.resolvedAt) : undefined }));
      const merged = new Map([...(previous?.items ?? []),...items].map(item => [item.id,item]));
      setList({scope,items:[...merged.values()],page:page.page,more:page.page*page.pageSize < page.total});
      setError("");
    } catch (e) {
      if (controller.signal.aborted || !isCurrent(session)) return;
      setError("Không tải được phản hồi. Kiểm tra kết nối và thử lại.");
      onError(e);
    } finally { if (request.current === controller) request.current = undefined; }
  },[adapter,history,session,tripId,isCurrent,onError,scope]);
  useEffect(() => {
    const start = setTimeout(() => void read(),0);
    return () => { clearTimeout(start); request.current?.abort(); request.current = undefined; };
  },[read]);
  const visible = list?.scope === scope ? list : undefined;
  useForegroundRefresh(history && (!visible || visible.page === 1 || !!error), () => void read());
  if (!session || !tripId || !detail || !assignmentId) return;
  const draftKey = JSON.stringify([authority,session.user.id,tripId,assignmentId]);
  const pending = commands.get(session)?.get(scope);
  async function submit(draft?:Draft):Promise<"RECORDED"|"RETAIN"> {
    if (!session || !detail || !lease || !isCurrent(session) || current.current !== scope ||
        Date.parse(lease.expiresAt) <= Date.now() || detail.assignment.status !== "ACCEPTED" ||
        !["DISPATCHED","IN_PROGRESS"].includes(detail.trip.status)) {
      setError("Phiên không còn hợp lệ. Xem lịch sử và liên hệ điều phối."); return "RETAIN";
    }
    const ledger = commands.get(session) ?? new Map<string,Pending>();
    commands.set(session,ledger);
    const prior = ledger.get(scope);
    if (prior?.sending || (prior ? !!draft : !draft)) return "RETAIN";
    const cmd = prior ?? { key:randomUUID(), sending:false, body:JSON.stringify({
      expectedAssignmentVersion:detail.assignment.version, expectedTripVersion:detail.trip.version,
      ...draft, observedAt:new Date().toISOString(),
    }) };
    cmd.sending = true;
    // Only editable fields survive lease renewal. An uncertain command must never become a new submission.
    drafts.get(session)?.delete(draftKey);
    ledger.set(scope,cmd);
    setError(""); setMessage(old => old && { ...old, label:"" }); render(x=>x+1);
    try {
      const receipt = await adapter.submitTripReport(session,lease,cmd.body,cmd.key);
      ledger.delete(scope);
      if (isCurrent(session) && scope === current.current) setMessage({id:receipt.id,label:"Đã ghi nhận · "+stamp(receipt.receivedAt)});
      return "RECORDED";
    } catch (e) {
      if (e instanceof HubHttpError && e.status >= 400 && e.status < 500 && e.status !== 408) {
        ledger.delete(scope);
        if (draft && isCurrent(session)) saveDraft(draft);
        if (isCurrent(session) && scope === current.current) {
          onError(e);
          if (e.status === 409) reload();
          setError(e.status === 409 ? "Dữ liệu đã thay đổi. Xem lịch sử trước khi gửi lại." :
            e.status === 400 ? "Kiểm tra nội dung và giờ trên điện thoại." : "Không thể gửi. Kiểm tra phiên và quyền báo cáo.");
        }
      } else if (scope === current.current) setError("Chưa rõ kết quả. Kiểm tra lịch sử hoặc đối soát báo cáo.");
      return "RETAIN";
    } finally { cmd.sending = false; if (scope === current.current) render(x=>x+1); }
  }
  function saveDraft(value:Partial<Draft>) {
    if (!session || !isCurrent(session)) return;
    const cache = drafts.get(session) ?? new Map<string,Partial<Draft>>();
    cache.set(draftKey,value);
    drafts.set(session,cache);
  }
  return { draft:drafts.get(session)?.get(draftKey), saveDraft, expiresAt:lease?.expiresAt, ownerId:session.user.id,tripId,assignmentId,executionId:lease?.id, reports:visible?.items,
    command:pending ? pending.sending ? "SENDING" : "UNCERTAIN" : "READY", error, recorded:message?.label, receiptId:message?.id,
    refresh:()=>void read(), more:visible?.more ? ()=>void read(visible) : undefined,
    history:openHistory, submit, reconcile:()=>void submit() };
}
