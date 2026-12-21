import { Alert, Button, Form, Input, Progress } from 'antd';
import { CircleCheck, Clock3, MapPin, Package, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { lookupPublicOrder, PublicOrderLookupError, type PublicOrderTracking } from '../api/publicOrderTracking';
import './PublicOrderTrackingPage.css';

type TrackingStatus = PublicOrderTracking['status'];
const statusLabel: Record<TrackingStatus, string> = {
  AWAITING_SOURCE: 'Chưa sẵn sàng vận chuyển',
  AWAITING_DESTINATION: 'Chưa đủ kiện tại kho đích',
  READY_FOR_PICKUP: 'Đủ kiện, có thể đến nhận',
  COLLECTED: 'Đã lấy hàng',
  CANCELLED: 'Đơn đã hủy',
  ON_HOLD: 'Tạm thời chưa thể nhận hàng',
};
const dateFormat = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

function TrackingResult({ order }: { order: PublicOrderTracking }) {
  const { status, destination, orderNumber, expectedCount, receivedCount, plannedArrivalAt, readyAt, collectedAt } = order;
  const complete = status === 'READY_FOR_PICKUP' || status === 'COLLECTED';
  const milestone = collectedAt ? { label: 'Đã bàn giao lúc', at: collectedAt }
    : readyAt ? { label: 'Kho xác nhận đủ kiện lúc', at: readyAt }
      : plannedArrivalAt ? { label: 'Dự kiến kiện cuối đến kho', at: plannedArrivalAt, detail: 'Theo lịch chuyến đã phát hành' }
        : null;

  return <article className="public-tracking__result" data-status={status} aria-labelledby="tracking-status">
    <header className="public-tracking__status">
      <div className="public-tracking__status-icon">
        {complete ? <CircleCheck size={22} aria-hidden="true" /> : <Package size={22} aria-hidden="true" />}
      </div>
      <div>
        <h2 id="tracking-status">{statusLabel[status]}</h2>
        <p className="public-tracking__code">{orderNumber}</p>
      </div>
    </header>
    <div className="public-tracking__details">
      <div className="public-tracking__warehouse">
        <MapPin size={21} aria-hidden="true" />
        <div><span>Kho đích</span><strong>{destination.name}</strong><p>{destination.address}</p></div>
      </div>
      {expectedCount > 0 && status !== 'CANCELLED' && <div className="public-tracking__progress">
        <span>{status === 'COLLECTED' ? 'Kiện đã bàn giao' : 'Kiện đã nhận tại kho'}</span>
        <strong>{receivedCount}/{expectedCount} kiện</strong>
        <Progress aria-label="Tiến độ nhận kiện" percent={Math.floor(receivedCount * 100 / expectedCount)} showInfo={false}
          status={complete ? 'success' : 'normal'} />
      </div>}
    </div>
    {milestone && <div className="public-tracking__time">
      <Clock3 size={20} aria-hidden="true" />
      <div>
        <strong>{milestone.label}</strong>
        <time dateTime={milestone.at}>{dateFormat.format(new Date(milestone.at))} (giờ Việt Nam)</time>
        {milestone.detail && <span>{milestone.detail}</span>}
      </div>
    </div>}
    {status === 'AWAITING_DESTINATION' && !milestone && <div className="public-tracking__time">
      <Clock3 size={20} aria-hidden="true" />
      <p>Chưa có giờ dự kiến cho tất cả kiện còn lại.</p>
    </div>}
  </article>;
}

function lookupErrorMessage(error: unknown) {
  if (error instanceof PublicOrderLookupError) {
    if (error.status === 404) return 'Không tìm thấy đơn. Hãy kiểm tra lại mã người gửi cung cấp.';
    if (error.status === 400) return 'Mã đơn không hợp lệ. Hãy kiểm tra lại mã người gửi cung cấp.';
    if (error.status === 429) return 'Bạn tra cứu quá nhanh. Vui lòng thử lại sau một phút.';
  }
  return 'Chưa tải được thông tin đơn. Vui lòng thử lại.';
}

export default function PublicOrderTrackingPage() {
  const pending = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [order, setOrder] = useState<PublicOrderTracking | null>(null);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Tra cứu đơn liên kho | TMS Logistics';
    return () => { document.title = previousTitle; };
  }, []);

  async function search({ orderNumber }: { orderNumber: string }) {
    if (pending.current) return;
    pending.current = true;
    setLoading(true);
    setError('');
    setOrder(null);
    try {
      setOrder(await lookupPublicOrder(orderNumber.trim()));
    } catch (error) {
      setError(lookupErrorMessage(error));
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }

  return <div className="public-tracking">
    <header className="public-tracking__topbar">
      <div className="public-tracking__brand">
        <div className="public-tracking__mark"><Package size={21} aria-hidden="true" /></div>
        <span>TMS Logistics</span>
      </div>
    </header>
    <main className="public-tracking__content">
      <div className="public-tracking__intro">
        <h1>Tra cứu đơn liên kho</h1>
        <p>Nhập mã đơn người gửi cung cấp để biết khi nào có thể đến kho đích nhận hàng.</p>
      </div>
      <Form layout="vertical" name="tracking" onFinish={search} className="public-tracking__form" autoComplete="off"
        onValuesChange={() => { setError(''); setOrder(null); }}>
        <Form.Item label="Mã đơn hàng" name="orderNumber" rules={[
          { required: true, whitespace: true, message: 'Vui lòng nhập mã đơn hàng.' },
        ]}>
          <Input maxLength={100} placeholder="Dán hoặc nhập mã đơn" autoCapitalize="off" spellCheck={false}
            readOnly={loading} allowClear />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={loading} icon={<Search size={17} aria-hidden="true" />}>
          Tra cứu
        </Button>
      </Form>
      {loading && <p className="public-tracking__loading" role="status">Đang tra cứu đơn hàng…</p>}
      <div aria-live="polite" aria-busy={loading}>
        {error && <Alert type="error" showIcon message={error} />}
        {order && <TrackingResult order={order} />}
      </div>
    </main>
  </div>;
}
