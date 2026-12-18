import { useCallback, useEffect, useState } from "react";
import { Image, Text, View } from "react-native";
import { Action, Card } from "../../driver-readonly/ui";
import { QueryState, useLiveQuery, liveError } from "../hub-live/live-controls";
import type { createDriverHubAdapter } from "../hub-live/driver-adapter";
import type { HubSession } from "../hub-live/transport";
import type { evidenceTargets } from "./evidence-choices";
import { ux } from "./compact";

type Props = {
  api:ReturnType<typeof createDriverHubAdapter>; session:HubSession; tripId:string;
  targets:ReturnType<typeof evidenceTargets>; onError(error:unknown):void;
};
function Photo({api,session,tripId,id,onError}:Omit<Props,"targets"> & {id:string}) {
  const [uri,setUri]=useState("");
  const [error,setError]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),15000);
    let live=true;
    void api.proofContent(session,tripId,id,controller.signal).then(data=>{
      if (live) setUri(data);
    }).catch(e=>{
      if (live) {setError(liveError(e));onError(e);}
    }).finally(()=>clearTimeout(timer));
    return ()=>{live=false;clearTimeout(timer);controller.abort();};
  },[api,session,tripId,id,onError]);
  if (error || !uri) return <Text style={ux.meta}>{error || "Đang tải ảnh…"}</Text>;
  return <Image source={{uri}} accessibilityLabel="Ảnh bằng chứng" resizeMode="contain"
    style={{height:300,width:"100%"}} onError={()=>setError("Không đọc được ảnh.")} />;
}

export function ProofHistory({api,session,tripId,targets,onError}:Props) {
  const [offset,page]=useState(0);
  const [selected,select]=useState<string>();
  const query=useLiveQuery(useCallback(()=>api.proofHistory(session,tripId,offset),[api,session,tripId,offset]),onError);
  const go=(next:number)=>{select(undefined);page(next);};
  return <Card>
    <Action label="Tải lại lịch sử" onPress={query.refresh} />
    <QueryState query={query}>{({items,total})=><>
      <Text style={ux.bold}>{total ? (offset+1)+"–"+(offset+items.length)+" / "+total+" ảnh" : "Chưa có ảnh"}</Text>
      {items.map(row=>{
        const target=targets.find(t=>t.taskId===row.taskId && t.packageId===row.packageId &&
          t.allocationId===row.allocationId && t.stopId===row.stopId && t.action===row.action);
        const opened=selected===row.id;
        return <View key={row.id} style={ux.group}>
          <Text style={ux.bold}>{target?.fullLabel ?? row.packageId}</Text>
          <Text style={ux.body}>{row.purpose==="INCIDENT" ? "Ảnh hư hỏng" :
            (row.action==="LOAD" ? "Nhận hàng" : "Bàn giao")+(row.isCurrent ? " · Hiện hành" : " · Đã thay thế")}</Text>
          <Text style={ux.meta}>Chụp {new Date(row.capturedAt).toLocaleString("vi-VN")} · Tải lên {new Date(row.uploadedAt).toLocaleString("vi-VN")}</Text>
          {row.purpose==="INCIDENT" && !row.events.length && <Text style={ux.meta}>Ảnh chưa gắn báo cáo</Text>}
          {row.events.map(e=><Text key={e.id} style={ux.meta}>Ghi nhận báo hư {new Date(e.occurredAt).toLocaleString("vi-VN")}</Text>)}
          <Action label={opened ? "Đóng ảnh" : "Xem ảnh"} onPress={()=>select(opened ? undefined : row.id)} />
          {opened && <Photo key={row.id} api={api} session={session} tripId={tripId} id={row.id} onError={onError} />}
        </View>;
      })}
      {offset>0 && <Action label="Trang trước" onPress={()=>go(offset-25)} />}
      {offset+25<total && <Action label="Trang sau" onPress={()=>go(offset+25)} />}
    </>}</QueryState>
  </Card>;
}
