import { ClockCircleOutlined, TruckOutlined, WalletOutlined } from '@ant-design/icons';
import { useEarlyStopClock } from '../hooks/useEarlyStopClock';
import { formatElapsedTime, isFinalizingSearch } from '../utils/optimizationJobProgress';

interface Metrics {
  nowMs: number;
  searchRunning: boolean;
  phase?: string | null;
  elapsedSec?: number;
  stagnantSec?: number;
  patienceSec?: number;
  activeRoutes?: number;
  servedCount?: number;
  orderCount?: number;
  cost?: number | null;
  includesLateness?: boolean;
  lastImprovedSecAgo?: number | null;
  hasVerifiedSolution?: boolean;
  stopReason?: string | null;
}

export function ConvergenceTelemetryBox({
  nowMs, searchRunning, phase, elapsedSec, stagnantSec, patienceSec,
  activeRoutes, servedCount, orderCount, cost, includesLateness, lastImprovedSecAgo, hasVerifiedSolution, stopReason,
}: Metrics) {
  const hasClock = phase !== 'P1_CONSTRUCT' && phase !== 'CONSTRUCTION_HANDOFF'
    && stagnantSec != null && Number.isFinite(stagnantSec) && stagnantSec >= 0
    && patienceSec != null && Number.isFinite(patienceSec) && patienceSec > 0;
  const frozen = !searchRunning || isFinalizingSearch(phase) || phase === 'COMPLETED' || Boolean(stopReason);
  const running = hasClock && !frozen && (phase === 'ALNS' || !!hasVerifiedSolution);
  const counter = useEarlyStopClock(hasClock ? stagnantSec : undefined, nowMs, running, elapsedSec);
  const improved = useEarlyStopClock(lastImprovedSecAgo ?? undefined, nowMs, running, elapsedSec);
  const limit = hasClock ? Math.max(1, Math.round(patienceSec)) : 1;
  const seconds = Math.min(Math.floor(counter.elapsedSec), limit);
  const hasCost = hasVerifiedSolution && cost != null && Number.isFinite(cost);
  const trips = hasVerifiedSolution && activeRoutes != null && Number.isSafeInteger(activeRoutes) && activeRoutes > 0
    ? activeRoutes : null;
  const served = hasVerifiedSolution && servedCount != null && Number.isSafeInteger(servedCount) && servedCount > 0
    ? servedCount : null;
  const total = served != null && orderCount != null && Number.isSafeInteger(orderCount) && orderCount >= served
    ? orderCount : null;

  return (
    <dl className="run-metrics">
      <div className="run-metric run-metric--cost">
        <dt><WalletOutlined aria-hidden="true" />Phương án tốt nhất hiện tại</dt>
        <dd className={hasCost ? '' : 'run-metric__waiting'}>
          {hasCost ? cost.toLocaleString('vi-VN') + ' đ' : !hasVerifiedSolution
            ? 'Chưa có phương án đã kiểm chứng'
            : includesLateness ? 'Chưa có tổng chi phí gồm phạt trễ' : 'Chưa có chi phí vận hành'}
        </dd>
        {hasCost && <dd className="run-metric__hint">{includesLateness ? 'Chi phí gồm phạt trễ' : 'Chi phí vận hành'}</dd>}
        {served != null && (
          <dd className="run-metric__hint">
            {served.toLocaleString('vi-VN')}{total != null && ` / ${total.toLocaleString('vi-VN')}`} đơn đã xếp
          </dd>
        )}
      </div>
      <div className="run-metric run-metric--trips">
        <dt><TruckOutlined aria-hidden="true" />Số chuyến</dt>
        <dd>{trips == null ? '—' : trips.toLocaleString('vi-VN') + ' chuyến'}</dd>
      </div>
      {hasClock && (
        <div className="run-metric run-metric--clock">
          <dt><ClockCircleOutlined aria-hidden="true" />Đồng hồ dừng sớm</dt>
          <dd>{seconds} / {limit} giây</dd>
          <dd className="run-metric__bar" aria-hidden="true"><span style={{ width: (seconds / limit) * 100 + '%' }} /></dd>
          {frozen ? <dd className="run-metric__hint">Đã ngừng đếm</dd>
            : hasVerifiedSolution && seconds < limit && (
              <dd className="run-metric__hint">Bắt đầu hoặc đặt lại khoảng {new Date(counter.startedAtMs).toLocaleTimeString('vi-VN')}</dd>
            )}
          {running && lastImprovedSecAgo != null && seconds > improved.elapsedSec + 2 && (
            <dd className="run-metric__hint">Cải thiện <span>{formatElapsedTime(improved.elapsedSec)} trước</span> · giảm &lt; 0,1% · chưa đặt lại mốc {limit}s</dd>
          )}
        </div>
      )}
    </dl>
  );
}
