import { Alert, Button, Form, Input } from 'antd';
import { Circle, CircleCheck, CircleX, Package, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { lookupPublicOrder, PublicOrderLookupError, type PublicOrderTracking } from '../api/publicOrderTracking';
import './PublicOrderTrackingPage.css';

function TrackingResult({ order }: { order: PublicOrderTracking }) {
  const { orderNumber, milestones: { tripPlanned, transportStarted, destinationReached }, cancelled, onHold } = order;
  const steps = [
    { label: 'Lập chuyến', reached: tripPlanned, value: tripPlanned ? 'Đã lập chuyến' : 'Chưa lập chuyến' },
    { label: 'Vận chuyển', reached: transportStarted, value: destinationReached ? 'Đã vận chuyển'
      : transportStarted ? (cancelled || onHold ? 'Đã bắt đầu vận chuyển' : 'Đang vận chuyển') : 'Chưa vận chuyển' },
    { label: 'Đến kho đích', reached: destinationReached, value: destinationReached ? 'Đã đến kho đích' : 'Chưa đến kho đích' },
  ];

  return <article className="public-tracking__result" aria-label="Tiến độ đơn hàng">
    <h2 className="public-tracking__code">{orderNumber}</h2>
    {onHold && <Alert className="public-tracking__exception" type="warning" showIcon
      message="Đơn đang tạm giữ, vui lòng chưa đến nhận hàng." />}
    <ol className="public-tracking__steps">
      {steps.map(({ label, reached, value }) => {
        const Icon = reached ? CircleCheck : Circle;
        return <li key={label} data-reached={reached}>
          <span><Icon size={20} aria-hidden="true" />{label}</span>
          <strong>{value}</strong>
        </li>;
      })}
      <li data-cancelled={cancelled}>
        <span>{cancelled ? <CircleX size={20} aria-hidden="true" /> : <Circle size={20} aria-hidden="true" />}
          Tình trạng hủy</span>
        <strong>{cancelled ? 'Đã hủy' : 'Chưa bị hủy'}</strong>
      </li>
    </ol>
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
        <p>Nhập mã đơn người gửi cung cấp để xem tiến độ vận chuyển.</p>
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
