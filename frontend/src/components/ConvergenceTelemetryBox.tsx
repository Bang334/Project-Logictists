import { ClockCircleOutlined, TruckOutlined, WalletOutlined } from '@ant-design/icons';
import { useEarlyStopClock } from '../hooks/useEarlyStopClock';
import { formatElapsedTime, isFinalizingSearch } from '../utils/optimizationJobProgress';

const replanStopLabels: Readonly<Record<string, string>> = {
  CONVERGED: 'Đã đủ thời gian chờ cải thiện',
  SAFETY_LIMIT: 'Đã hết ngân sách tìm kiếm',
  NO_MOVES: 'Không còn đơn đủ điều kiện để thử',
  USER_STOP: 'Đã dừng theo yêu cầu',
};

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
  costLabel?: string;
  costSubLabel?: string;
  includesLateness?: boolean;
  lastImprovedSecAgo?: number | null;
  hasVerifiedSolution?: boolean;
  stopReason?: string | null;
  useReportedClock?: boolean;
}

export function ConvergenceTelemetryBox({
  nowMs, searchRunning, phase, elapsedSec, stagnantSec, patienceSec,
  activeRoutes, servedCount, orderCount, cost, costLabel, costSubLabel, includesLateness, lastImprovedSecAgo, hasVerifiedSolution, stopReason,
  useReportedClock = false,
}: Metrics) {
  const hasClock = phase !== 'P1_CONSTRUCT' && phase !== 'CONSTRUCTION_HANDOFF'
    && stagnantSec != null && Number.isFinite(stagnantSec) && stagnantSec >= 0
    && patienceSec != null && Number.isFinite(patienceSec) && patienceSec > 0;
  const frozen = !searchRunning || isFinalizingSearch(phase) || phase === 'COMPLETED' || Boolean(stopReason);
  const running = hasClock && !frozen && (phase === 'ALNS' || !!hasVerifiedSolution);
  const interpolate = running && (!useReportedClock || phase === 'ALNS');
  const counter = useEarlyStopClock(hasClock ? stagnantSec : undefined, nowMs, interpolate, elapsedSec);
  const improved = useEarlyStopClock(lastImprovedSecAgo ?? undefined, nowMs, interpolate, elapsedSec);
  const limit = hasClock ? Math.max(1, Math.round(patienceSec)) : 1;
  // Only the backend can end a replan search. Keep the last second pending confirmation.
  const displayed = useReportedClock && hasClock ? Math.max(stagnantSec, counter.elapsedSec) : counter.elapsedSec;
  const seconds = Math.min(Math.floor(displayed), useReportedClock && interpolate ? limit - 1 : limit);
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
        <dt><WalletOutlined aria-hidden="true" />{(useReportedClock || phase === 'P1_CONSTRUCT') && served != null && total != null && served < total
          ? 'Phương án tạm · Chưa xếp đủ đơn' : 'Phương án tốt nhất hiện tại'}</dt>
        <dd className={hasCost ? '' : 'run-metric__waiting'}>
          {hasCost ? cost.toLocaleString('vi-VN') + ' đ' : !hasVerifiedSolution
            ? 'Chưa có phương án đã kiểm chứng'
            : includesLateness ? 'Chưa có tổng chi phí gồm phạt trễ' : 'Chưa có chi phí vận hành'}
        </dd>
        {hasCost && <dd className="run-metric__hint">{costLabel ?? (includesLateness ? 'Chi phí gồm phạt trễ' : 'Chi phí vận hành')}</dd>}
        {hasCost && costSubLabel && <dd className="run-metric__hint">{costSubLabel}</dd>}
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
          {frozen ? <dd className="run-metric__hint">
            {(useReportedClock && stopReason && replanStopLabels[stopReason]) || 'Đã ngừng đếm'}
          </dd>
            : useReportedClock && counter.elapsedSec >= limit ? <dd className="run-metric__hint">Đang chờ máy chủ xác nhận</dd>
            : !useReportedClock && hasVerifiedSolution && seconds < limit && (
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
