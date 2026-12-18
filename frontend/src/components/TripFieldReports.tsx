import { isAxiosError } from 'axios';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Input, Modal, Pagination, Select, Space, Spin, Tag } from 'antd';
import { CameraOutlined, WarningOutlined } from '@ant-design/icons';
import { monitoringApi, type TripReport } from '../api/monitoring';
import { useHubMutation, useHubResource } from '../utils/useHubResource';

const time = (value:string) => new Date(value).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',dateStyle:'short',timeStyle:'short'});
const kinds: Record<string,string> = { VEHICLE_BREAKDOWN:'Hỏng phương tiện', ROAD_BLOCKED:'Đường bị chặn hoặc ngập',
  ACCIDENT:'Tai nạn giao thông', DRIVER_ASSISTANCE:'Tài xế cần hỗ trợ', OTHER:'Sự cố khác' };
const states: Record<string,string> = {OPEN:'Chờ tiếp nhận', ACKNOWLEDGED:'Đang xử lý', RESOLVED:'Đã xử lý'};
const continuation: Record<string,string> = {CAN_CONTINUE:'Có thể đi tiếp', STOP_REQUIRED:'Phải dừng', UNKNOWN:'Chưa xác định'};

function photoError(error: unknown) {
  const status = isAxiosError(error) ? error.response?.status : undefined;
  switch (status) {
    case 403: return 'Bạn không có quyền xem ảnh này.';
    case 404: return 'Không tìm thấy ảnh trong chuyến. Hãy tải lại danh sách ảnh.';
    case 503: return 'Máy chủ chưa đọc được tệp ảnh. Nếu thử lại vẫn lỗi, hãy báo quản trị viên kiểm tra nơi lưu ảnh gốc.';
    default: return 'Không tải được ảnh. Vui lòng thử lại.';
  }
}

export function ProofButton({tripId,proof,preview}:{tripId:string;preview?:string;proof?:{id:string;capturedAt:string;isCurrent?:boolean}|null}) {
  const [open,setOpen]=useState(false);
  const [url,setUrl]=useState('');
  const [error,setError]=useState('');
  const [attempt,retry]=useState(0);
  const id=proof?.id;
  const load = open || !!preview;
  useEffect(()=>{
    if(!load || !id) return;
    const controller = new AbortController();
    let src:string|undefined;
    setError('');
    setUrl('');
    monitoringApi.photoContent(tripId,id,controller.signal).then(blob=>{
      if(controller.signal.aborted) return;
      src=URL.createObjectURL(blob);
      setUrl(src);
    }).catch((cause: unknown)=>{if(!controller.signal.aborted) setError(photoError(cause));});
    return ()=>{controller.abort(); if(src) URL.revokeObjectURL(src);};
  },[load,id,tripId,attempt]);
  if(!proof) return proof===null ? <span>Không đính kèm ảnh</span> : null;
  const failure = <Alert type="error" showIcon message={error}
    action={<Button onClick={()=>retry(n=>n+1)}>Thử lại</Button>}/>;
  const unreadable = () => setError('Trình duyệt không đọc được định dạng ảnh này.');
  return <>
    {preview ? error ? failure : url ?
      <button type="button" className="trip-proof-preview" onClick={()=>setOpen(true)} aria-label={'Phóng to ' + preview}>
        <img src={url} alt={preview} onError={unreadable}/>
      </button> : <Spin/> :
      <Button size="small" icon={<CameraOutlined />} onClick={()=>setOpen(true)}>Xem ảnh</Button>}
    <Modal open={open} footer={null} onCancel={()=>{setOpen(false);if(!preview)setUrl('');}} width={760}
      title={(preview || (proof.isCurrent===false?'Ảnh đã thay thế':'Ảnh tài xế'))+' · '+time(proof.capturedAt)}>
      {error ? failure : url ? <img alt={preview || 'Ảnh kiện hàng do tài xế chụp'} src={url}
        style={{width:'100%',maxHeight:'70vh',objectFit:'contain'}} onError={unreadable}/> : <Spin/>}
    </Modal>
  </>;
}

export function StopPhotos({tripId,stopId,sequence,revision}:{
  tripId:string; stopId:string; sequence:number; revision:number;
}) {
  const [page,setPage]=useState(1);
  const [kind,setKind]=useState<string>();
  const [history,setHistory]=useState(false);
  const action=kind==='INCIDENT' ? undefined : kind;
  const purpose=kind==='INCIDENT' ? 'INCIDENT' : kind ? 'HANDOVER' : undefined;
  const [packageCode,search]=useState('');
  const pageSize=4;
  const photos=useHubResource(useCallback(()=>monitoringApi.photos(tripId,{page,pageSize,stopId,action,purpose,
    view:history?'HISTORY':undefined,packageCode:packageCode||undefined}),
    [tripId,page,stopId,action,purpose,history,packageCode]),revision);
  const filtered=!!(kind || packageCode || history);
  return <section aria-label={'Ảnh bằng chứng tại điểm '+sequence}>
    <Space wrap>
      <strong><CameraOutlined /> Ảnh bằng chứng</strong>
      <Button loading={photos.loading} onClick={photos.reload}>Tải lại</Button>
      <Button aria-pressed={history} type={history?'primary':'default'} onClick={()=>{setHistory(!history);setPage(1);}}>
        {history?'Ẩn ảnh đã thay thế':'Xem cả ảnh đã thay thế'}
      </Button>
      {(filtered || (photos.data?.total ?? 0)>pageSize) && <>
      <Select placeholder="Tất cả loại ảnh" aria-label="Loại ảnh" style={{width:185}} allowClear value={kind}
        options={[{value:'LOAD',label:'Nhận hàng'},{value:'UNLOAD',label:'Bàn giao'},{value:'INCIDENT',label:'Báo hư hỏng'}]}
        onChange={v=>{setKind(v);setPage(1);}}/>
      <Input.Search maxLength={100} aria-label="Tìm mã kiện" placeholder="Tìm mã kiện" allowClear onSearch={v=>{search(v.trim());setPage(1);}}/>
      </>}
    </Space>
    {photos.error ? <Alert type="error" message={photos.error}/> : photos.loading ? <Spin/> :
      photos.data && (photos.data.total===0 ?
        <p>{filtered?'Chưa có ảnh phù hợp':'Chưa có ảnh tại điểm này.'}</p> :
        <div className="trip-proof-grid">
          {photos.data.items.map(r=>{
            const actionLabel=r.action==='LOAD'?'Nhận hàng':'Bàn giao';
            const label=r.purpose==='INCIDENT'?'Báo hư hỏng khi '+actionLabel.toLowerCase():actionLabel;
            return <figure key={r.id}>
              <ProofButton tripId={tripId} proof={r} preview={`Điểm ${sequence} · ${label} · ${r.packageCode}${r.isCurrent?'':' · Đã thay thế'}`}/>
              <figcaption>
                <Tag color={r.purpose==='INCIDENT'?'volcano':'blue'}>{label}</Tag>
                {!r.isCurrent && <Tag>Đã thay thế</Tag>}
                <strong>{r.packageCode}</strong>
                <div>{r.driverName} · Chụp {time(r.capturedAt)}</div>
                <small>Đã tải lên · {r.uploadedAt?time(r.uploadedAt):'Chưa ghi nhận'}</small>
                {r.incidentEvents.map(e=><div key={e.id}>
                  Ghi nhận · {time(e.occurredAt)}
                  {e.observedAt && <div>Phát hiện · {time(e.observedAt)}</div>}
                  <div>{e.note}</div>
                </div>)}
              </figcaption>
            </figure>;
          })}
        </div>)}
    {photos.data && photos.data.total>pageSize &&
      <Pagination size="small" current={page} total={photos.data.total} pageSize={pageSize}
        onChange={setPage} showSizeChanger={false}/>}
  </section>;
}

type ReportProps = {
  tripId?: string;
  branchId?: string;
  revision: number;
  canRespond: (branchId: string) => boolean;
  openTrip?: (tripId: string) => void;
  onChanged: () => void;
};

const pageSize = 5;
const groups: Record<string, string> = {
  ACTIVE: 'Chưa đóng', URGENT: 'Ưu tiên', ...states, ALL: 'Tất cả',
};

export function TripFieldReports({ tripId, revision, canRespond, branchId, openTrip, onChanged }: ReportProps) {
  const [page, setPage] = useState(1);
  const [group, setGroup] = useState(tripId ? 'ALL' : 'ACTIVE');
  const [kind, setKind] = useState<string>();
  const [search, setSearch] = useState('');
  const [selected, select] = useState<TripReport>();
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const status = Object.keys(states).includes(group) ? group : undefined;
  const priority = group === 'ACTIVE' || group === 'URGENT' ? group : undefined;
  const load = useCallback(async () => {
    if (tripId) return { ...await monitoringApi.tripReports(tripId, page, status, kind), counts: undefined };
    return monitoringApi.reportInbox({ page, pageSize, branchId, status, priority, kind, search: search || undefined });
  }, [tripId, branchId, page, status, priority, kind, search]);
  const reports = useHubResource(load, revision, 30000);
  const save = useHubMutation();
  const counts = reports.data?.counts;
  const total = reports.data?.total;
  const badges: Record<string, number> | undefined = counts && {
    ACTIVE: counts.open + counts.acknowledged, URGENT: counts.urgent, OPEN: counts.open,
    ACKNOWLEDGED: counts.acknowledged, RESOLVED: counts.resolved, ALL: counts.open + counts.acknowledged + counts.resolved,
  };
  useEffect(() => {
    if (total !== undefined && page > Math.max(1, Math.ceil(total / pageSize))) setPage(Math.max(1, Math.ceil(total / pageSize)));
  }, [page, total]);
  const allowed = (row: TripReport) => !!row.trip.managingBranchId && canRespond(row.trip.managingBranchId)
    && ['OPEN', 'ACKNOWLEDGED'].includes(row.status);
  const submit = async () => {
    if (!selected || !message.trim() || !allowed(selected)) return;
    const action = selected.status === 'OPEN' ? 'ACKNOWLEDGE' : 'RESOLVE';
    const body = { version: selected.version, action, driverMessage: message.trim() };
    const result = await save.run('respond-trip-incident', { tripId: selected.tripId, id: selected.id, ...body },
      key => monitoringApi.respondToReport(selected.tripId, selected.id, body, key));
    if (result.ok || result.status === 409) {
      select(undefined);
      setNotice(result.ok ? (action === 'ACKNOWLEDGE' ? 'Đã tiếp nhận và gửi hướng xử lý cho tài xế.' : 'Đã đóng sự cố và gửi kết quả cho tài xế.') : '');
      onChanged();
    }
  };
  const reset = () => { setPage(1); setNotice(''); save.clearError(); };
  return <section className="field-reports" aria-label="Sự cố trong chuyến">
    <div className="field-toolbar">
      <strong><WarningOutlined /> Sự cố trong chuyến</strong>
      {!tripId && <Input.Search aria-label="Tìm báo cáo" placeholder="Mã chuyến, biển số, tài xế" allowClear
        maxLength={100} onSearch={value => { setSearch(value.trim()); reset(); }}/>}
      <Select placeholder="Mọi loại sự cố" aria-label="Loại sự cố" allowClear value={kind}
        options={Object.entries(kinds).map(([value,label]) => ({value,label}))} onChange={v => {setKind(v); reset();}}/>
      {tripId && <Button loading={reports.loading} onClick={reports.reload}>Tải lại</Button>}
    </div>
    <div className="field-filters" role="group" aria-label="Lọc báo cáo">
      {Object.entries(groups).filter(([value]) => !tripId || !['ACTIVE','URGENT'].includes(value)).map(([value,label]) =>
        <button type="button" key={value} aria-pressed={group === value} onClick={() => {setGroup(value); reset();}}
          className={value === 'URGENT' ? 'field-priority' : undefined}>
          {label}{badges && <b>{badges[value]}</b>}
        </button>)}
    </div>
    {group === 'URGENT' && <div className="field-hint">Tai nạn hoặc tài xế phải dừng xe, chưa đóng sự cố.</div>}
    {(reports.error || (!selected && save.error)) && <Alert type="error" showIcon message={reports.error || save.error}
      action={<Button onClick={reports.reload}>Tải lại</Button>}/>}
    {notice && <Alert type="success" showIcon message={notice} closable onClose={()=>setNotice('')}/>}
    {reports.loading && <div className="field-placeholder"><Spin/></div>}
    {!reports.loading && !reports.error && !total && <div className="field-placeholder">
      {group === 'ACTIVE' && !search && !kind ? 'Không có sự cố nào đang chờ xử lý.' : 'Không có báo cáo phù hợp.'}
    </div>}
    {!reports.error && reports.data?.items.map(row => {
      const urgent = row.status !== 'RESOLVED' && (row.kind === 'ACCIDENT' || row.continuation === 'STOP_REQUIRED');
      return <article className={'field-item' + (urgent ? ' field-urgent' : '')} key={row.id}>
        <div>
          <strong>{kinds[row.kind] ?? row.kind}</strong>
          <div><Tag color={urgent ? 'red' : 'default'}>{continuation[row.continuation] ?? row.continuation}</Tag></div>
          <div>{row.assignment.driver.fullName} · {row.vehicle.plateNumber}</div>
          {openTrip && <>
            <small>{row.trip.managingBranch?.name}</small>
            <button type="button" className="field-trip" onClick={() => openTrip(row.tripId)}>{row.trip.tripNumber}</button>
          </>}
        </div>
        <div>
          <div className="field-note">{row.note}</div>
          {row.locationNote && <div>Vị trí · {row.locationNote}</div>}
          <small>Phát hiện {time(row.observedAt)} · Máy chủ nhận {time(row.receivedAt)}</small>
          {row.latestDriverMessage && <div className="field-reply">
            <small>{row.resolvedAt ? 'Kết quả' : 'Điều phối phản hồi'} · {time(row.resolvedAt || row.acknowledgedAt || row.receivedAt)}</small>
            <div className="field-note">{row.latestDriverMessage}</div>
          </div>}
        </div>
        <div className="field-action">
          <Tag color={row.status === 'RESOLVED' ? 'green' : row.status === 'OPEN' ? 'orange' : 'blue'}>{states[row.status] ?? row.status}</Tag>
          {allowed(row) && <Button type="primary" onClick={() => { select(row); setMessage(''); save.clearError(); setNotice(''); }}>
            {row.status === 'OPEN' ? 'Tiếp nhận' : 'Đóng sự cố'}
          </Button>}
        </div>
      </article>;
    })}
    {!!total && total > pageSize && <Pagination current={page} pageSize={pageSize} total={total} onChange={setPage} showSizeChanger={false}/>}
    <Modal open={!!selected} title={selected?.status === 'OPEN' ? 'Tiếp nhận sự cố' : 'Xác nhận kết quả xử lý'}
      okText="Gửi cho tài xế" cancelText="Quay lại" confirmLoading={save.saving} okButtonProps={{disabled:!message.trim()}}
      onOk={submit} onCancel={() => { if (!save.saving) {select(undefined);save.clearError();} }}>
      {save.error && <Alert type="error" message={save.error}/>}
      <strong>{selected?.assignment.driver.fullName} · {selected?.vehicle.plateNumber}</strong>
      <p className="field-note">{selected?.note}</p>
      <Input.TextArea rows={4} maxLength={2000} showCount value={message} onChange={e => setMessage(e.target.value)}
        aria-label="Phản hồi cho tài xế" placeholder={selected?.status === 'OPEN' ? 'Nhập hướng xử lý cho tài xế' : 'Nhập kết quả xử lý gửi cho tài xế'}/>
    </Modal>
  </section>;
}
