import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Input, Modal, Select, Space, Spin, Table, Tag } from 'antd';
import { CameraOutlined, WarningOutlined } from '@ant-design/icons';
import { monitoringApi, type MonitoringDetail, type TripReport } from '../api/monitoring';
import { useHubMutation, useHubResource } from '../utils/useHubResource';

const time = (value:string) => new Date(value).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',dateStyle:'short',timeStyle:'short'});
const kinds: Record<string,string> = { VEHICLE_BREAKDOWN:'Hỏng phương tiện', ROAD_BLOCKED:'Đường bị chặn hoặc ngập',
  ACCIDENT:'Tai nạn giao thông', DRIVER_ASSISTANCE:'Tài xế cần hỗ trợ', OTHER:'Sự cố khác' };
const states: Record<string,string> = {OPEN:'Chờ tiếp nhận', ACKNOWLEDGED:'Đang xử lý', RESOLVED:'Đã xử lý'};
const continuation: Record<string,string> = {CAN_CONTINUE:'Có thể đi tiếp', STOP_REQUIRED:'Phải dừng', UNKNOWN:'Chưa xác định'};

export function ProofButton({tripId,proof}:{tripId:string;proof?:{id:string;capturedAt:string;isCurrent?:boolean}|null}) {
  const [open,setOpen]=useState(false);
  const [url,setUrl]=useState('');
  const [error,setError]=useState(false);
  const id=proof?.id;
  useEffect(()=>{
    if(!open || !id) return;
    const controller = new AbortController();
    let src:string|undefined;
    setError(false);
    setUrl('');
    monitoringApi.photoContent(tripId,id,controller.signal).then(blob=>{
      if(controller.signal.aborted) return;
      src=URL.createObjectURL(blob);
      setUrl(src);
    }).catch(()=>{if(!controller.signal.aborted) setError(true);});
    return ()=>{controller.abort(); if(src) URL.revokeObjectURL(src);};
  },[open,id,tripId]);
  if(!proof) return proof===null ? <span>Không đính kèm ảnh</span> : null;
  return <>
    <Button size="small" icon={<CameraOutlined />} onClick={()=>setOpen(true)}>Xem ảnh</Button>
    <Modal open={open} footer={null} onCancel={()=>{setOpen(false);setUrl('');}} width={760}
      title={(proof.isCurrent===false?'Ảnh lúc báo cáo · ':'Ảnh tài xế · ')+time(proof.capturedAt)}>
      {error ? <Alert type="error" showIcon message="Không tải được ảnh. Hãy kiểm tra quyền và nơi lưu tệp."/> :
        url ? <img alt="Ảnh kiện hàng do tài xế chụp" src={url} style={{width:'100%',maxHeight:'70vh',objectFit:'contain'}} onError={()=>setError(true)}/> : <Spin/>}
    </Modal>
  </>;
}

export function TripPhotos({detail,revision}:{detail:MonitoringDetail;revision:number}) {
  const [page,setPage]=useState(1);
  const [stopId,stop]=useState<string>();
  const [action,task]=useState<string>();
  const [packageCode,search]=useState('');
  const photos=useHubResource(useCallback(()=>monitoringApi.photos(detail.id,{page,pageSize:8,stopId,action,packageCode:packageCode||undefined}),
    [detail.id,page,stopId,action,packageCode]),revision);
  return <Card title="Ảnh tài xế" extra={<Button loading={photos.loading} onClick={photos.reload}>Tải lại</Button>}>
    <Space wrap style={{marginBottom:16}}>
      <Select placeholder="Tất cả điểm" aria-label="Điểm ghé" style={{width:230}} allowClear value={stopId}
        options={detail.stops.map(s=>({value:s.id,label:'Điểm '+s.sequence+' · '+s.address}))} onChange={v=>{stop(v);setPage(1);}}/>
      <Select placeholder="Xếp và dỡ" aria-label="Tác vụ" style={{width:150}} allowClear value={action}
        options={[{value:'LOAD',label:'Xếp hàng'},{value:'UNLOAD',label:'Dỡ hàng'}]} onChange={v=>{task(v);setPage(1);}}/>
      <Input.Search placeholder="Tìm mã kiện" allowClear onSearch={v=>{search(v.trim());setPage(1);}}/>
    </Space>
    {photos.error && <Alert type="error" message={photos.error}/>}
    <Table rowKey="id" size="small" loading={photos.loading} dataSource={photos.data?.items??[]} scroll={{x:600}}
      locale={{emptyText:photos.error?null:'Chưa có ảnh phù hợp'}} pagination={{current:page,total:photos.data?.total,pageSize:8,onChange:setPage,showSizeChanger:false,hideOnSinglePage:true}}
      columns={[{title:'Điểm',dataIndex:'sequence'},{title:'Tác vụ',render:(_,r)=>r.action==='LOAD'?'Xếp hàng':'Dỡ hàng'},
        {title:'Mã kiện',dataIndex:'packageCode'},{title:'Chụp lúc',render:(_,r)=>time(r.capturedAt)},
        {title:'Ảnh hiện hành',render:(_,r)=><ProofButton tripId={detail.id} proof={r}/>}]} />
  </Card>;
}

export function TripFieldReports({tripId,revision,canRespond}:{tripId:string;revision:number;canRespond:boolean}) {
  const [page,setPage]=useState(1);
  const [status,filter]=useState<string>();
  const [selected,select]=useState<TripReport>();
  const [message,setMessage]=useState('');
  const reports=useHubResource(useCallback(()=>monitoringApi.tripReports(tripId,page,status),[tripId,page,status]),revision,60000);
  const save=useHubMutation();
  const submit=async()=>{
    if(!selected||!message.trim()||!canRespond) return;
    const body={version:selected.version,action:selected.status==='OPEN'?'ACKNOWLEDGE':'RESOLVE',driverMessage:message.trim()};
    const result=await save.run('respond-trip-incident',{tripId,id:selected.id,...body},key=>monitoringApi.respondToReport(tripId,selected.id,body,key));
    if(result.ok||result.status===409){select(undefined);reports.reload();}
  };
  return <Card title={<Space><WarningOutlined/>Sự cố trong chuyến</Space>} extra={<Button loading={reports.loading} onClick={reports.reload}>Tải lại</Button>}>
    <Select style={{width:200,marginBottom:12}} placeholder="Mọi trạng thái" aria-label="Trạng thái sự cố" allowClear value={status}
      options={Object.entries(states).map(([value,label])=>({value,label}))} onChange={v=>{filter(v);setPage(1);}}/>
    {(reports.error||(!selected&&save.error)) && <Alert type="error" showIcon message={reports.error||save.error}/>}
    <Table<TripReport> size="small" rowKey="id" loading={reports.loading} dataSource={reports.data?.items??[]} scroll={{x:820}}
      locale={{emptyText:reports.error?null:'Chưa có sự cố phù hợp'}} pagination={{current:page,pageSize:5,total:reports.data?.total,onChange:setPage,hideOnSinglePage:true,showSizeChanger:false}}
      columns={[
        {title:'Sự cố',render:(_,r)=><><strong>{kinds[r.kind]}</strong><br/><Tag color={r.status!=='RESOLVED'&&(r.kind==='ACCIDENT'||r.continuation==='STOP_REQUIRED')?'red':'default'}>{continuation[r.continuation]}</Tag><br/>{r.assignment.driver.fullName} · {r.vehicle.plateNumber}</>},
        {title:'Thời gian',render:(_,r)=><>Ghi nhận {time(r.observedAt)}<br/>Máy chủ nhận {time(r.receivedAt)}</>},
        {title:'Nội dung và phản hồi',width:'38%',render:(_,r)=><div style={{overflowWrap:'anywhere',whiteSpace:'pre-wrap'}}>{r.note}
          {r.locationNote&&<div>Vị trí · {r.locationNote}</div>}{r.latestDriverMessage&&<div><strong>Điều phối</strong> · {r.latestDriverMessage}</div>}</div>},
        {title:'Trạng thái',render:(_,r)=><Space direction="vertical"><Tag color={r.status==='RESOLVED'?'green':r.status==='OPEN'?'orange':'blue'}>{states[r.status]}</Tag>
          {canRespond&&['OPEN','ACKNOWLEDGED'].includes(r.status)&&<Button size="small" type="primary" onClick={()=>{select(r);setMessage('');save.clearError();}}>
            {r.status==='OPEN'?'Tiếp nhận':'Đóng sự cố'}</Button>}</Space>}
      ]}/>
    <Modal open={!!selected} title={selected?.status==='OPEN'?'Tiếp nhận sự cố':'Xác nhận kết quả xử lý'} okText="Gửi cho tài xế" cancelText="Quay lại"
      confirmLoading={save.saving} okButtonProps={{disabled:!message.trim()}} onOk={submit} onCancel={()=>{if(!save.saving)select(undefined);}}>
      {save.error&&<Alert type="error" message={save.error}/>}
      <p>{selected?.note}</p>
      <Input.TextArea rows={4} maxLength={2000} value={message} onChange={e=>setMessage(e.target.value)}
        placeholder={selected?.status==='OPEN'?'Nhập hướng xử lý cho tài xế':'Nhập kết quả xử lý gửi cho tài xế'}/>
    </Modal>
  </Card>;
}
