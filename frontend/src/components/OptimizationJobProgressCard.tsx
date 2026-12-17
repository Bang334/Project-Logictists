import { ClockCircleOutlined, PauseCircleOutlined, StopOutlined, SyncOutlined } from '@ant-design/icons';
import { Alert, Button, Tooltip } from 'antd';
import { useEffect, useState } from 'react';
import type { AutomaticOptimizationResponseUI, OptimizationJobStatusUI } from '../types';
import { buildOptimizationProgressView, formatElapsedTime, isFinalizingSearch } from '../utils/optimizationJobProgress';
import './DemoProgressCard.css';

const ACTIVE_STATUSES = new Set<OptimizationJobStatusUI>([
  'PENDING', 'RUNNING', 'STOP_REQUESTED', 'RETRYING', 'CANCEL_REQUESTED',
]);

const STEP_ITEMS = ['Chuẩn bị', 'Ghép chuyến', 'Tối ưu', 'Hoàn tất'];
const PROGRESS_STALE_MS = 10_000;
const TERMINAL_TITLES: Partial<Record<OptimizationJobStatusUI, string>> = {
  FAILED: 'Lượt tối ưu gặp lỗi',
  TIMEOUT: 'Hết thời gian tìm kiếm',
  CANCELLED: 'Đã hủy lượt tối ưu',
  INFEASIBLE: 'Không có phương án khả thi theo dữ liệu đã xét',
};

type Props = {
  job: AutomaticOptimizationResponseUI;
  onStopAndTakeBest?: () => void;
  isStopping?: boolean;
  onCancel?: () => void;
  isCanceling?: boolean;
};

export function OptimizationJobProgressCard({
  job,
  onStopAndTakeBest,
  isStopping = false,
  onCancel,
  isCanceling = false,
}: Props) {
  const [now, setNow] = useState(Date.now);
  const isActive = ACTIVE_STATUSES.has(job.status);
  useEffect(() => {
    if (!isActive) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isActive]);

  if (!isActive) {
    const title = TERMINAL_TITLES[job.status];
    const missingResult = !job.result && (job.status === 'SUCCEEDED' || job.status === 'PARTIAL');
    return (
      <Alert
        type={job.status === 'FAILED' ? 'error' : job.status === 'CANCELLED' ? 'info' : 'warning'}
        showIcon
        message={missingResult ? 'Không tải được phương án tối ưu đã lưu' : title ?? 'Chưa có phương án để hiển thị'}
        description={job.status === 'TIMEOUT'
          ? 'Hết thời gian trước khi hệ thống lưu được kết quả.'
          : job.error?.code === 'OPTIMIZER_UNAVAILABLE' || job.error?.code === 'HTTP_503'
            ? 'Mất kết nối với dịch vụ tối ưu. Hãy thử chạy lại.'
            : job.error?.message ?? (missingResult ? 'Hãy tải lại trang hoặc chạy tối ưu mới.' : undefined)}
        style={{ marginBottom: 16 }}
      />
    );
  }

  const view = buildOptimizationProgressView(job);
  const details = job.progress?.details ?? {};
  const search = job.progress?.stage === 'SEARCHING_SOLUTIONS';
  const finalizing = isFinalizingSearch(details.phase) || details.phase === 'COMPLETED';
  const lastUpdate = Date.parse(job.progress?.updatedAt ?? '');
  const stale = search && Number.isFinite(lastUpdate) && now - lastUpdate >= PROGRESS_STALE_MS;
  const elapsedSeconds = Math.max(0, (now - Date.parse(job.startedAt ?? job.createdAt)) / 1000);
  const hasVerified = details.hasVerifiedSolution === true;
  const stopPending = isStopping || job.status === 'STOP_REQUESTED' || Boolean(details.stopRequested);
  const cancelPending = isCanceling || job.status === 'CANCEL_REQUESTED';
  const counts = [
    details.orderCount != null && `${details.orderCount.toLocaleString('vi-VN')} đơn`,
    details.packageCount != null && `${details.packageCount.toLocaleString('vi-VN')} kiện`,
    details.physicalVehicleCount != null && `${details.physicalVehicleCount} xe`,
    details.driverCount != null && `${details.driverCount} tài xế`,
  ].filter(Boolean);
  const cost = details.bestOperatingCostVnd;
  const costKnown = details.operatingCostBasis === 'ROUTES' && typeof cost === 'number'
    && Number.isSafeInteger(cost) && cost >= 0;
  const costWithLateness = details.bestCostWithLateness;
  const mode = job.rollingDispatch === undefined ? null : job.rollingDispatch ? 'Tối ưu theo đợt' : 'Tối ưu tất cả';
  const canShowStop = onStopAndTakeBest && (stopPending || (search && !finalizing && job.status === 'RUNNING'));

  return (
    <section className="demo-live-progress optimization-job-progress" aria-label="Tiến độ tối ưu">
      <header className="demo-live-progress__head">
        <div className="demo-live-progress__title-group">
          <SyncOutlined spin={!stale} className="demo-live-progress__spinner" aria-hidden="true" />
          <div>
            <strong className="demo-live-progress__title" role="status">{view.title}</strong>
            {counts.length > 0 && <p className="demo-live-progress__detail">{counts.join(' · ')}</p>}
          </div>
        </div>
        <span className="optimization-job-progress__elapsed">
          <ClockCircleOutlined aria-hidden="true" /> Đã chạy {formatElapsedTime(elapsedSeconds || 0)}
        </span>
      </header>

      <ol className="demo-live-steps" aria-label="Các bước tiến trình tối ưu">
        {STEP_ITEMS.map((label, index) => (
          <li
            key={label}
            className={`demo-live-steps__item ${index < view.step ? 'is-done' : index === view.step ? 'is-active' : 'is-pending'}`}
            aria-current={index === view.step ? 'step' : undefined}
          >
            {label}
          </li>
        ))}
      </ol>

      {stale && (
        <Alert type="warning" showIcon message="Chưa nhận được tiến độ mới. Hệ thống đang thử kết nối lại." />
      )}

      {search && !hasVerified && (
        <p className="demo-live-progress__detail">Chưa có phương án đã kiểm chứng.</p>
      )}
      {search && hasVerified && (
        <dl className="optimization-job-progress__metrics">
          {details.servedCount != null && (
            <div><dt>Đơn đã xếp</dt><dd>{details.servedCount}{details.orderCount != null ? `/${details.orderCount}` : ''}</dd></div>
          )}
          {details.activeRoutes != null && <div><dt>Số chuyến</dt><dd>{details.activeRoutes}</dd></div>}
          {costWithLateness ? (
            <div>
              <dt>Chi phí dự kiến gồm phạt trễ</dt>
              <dd>{costWithLateness.totalVnd.toLocaleString('vi-VN')} đ</dd>
              <dd className="optimization-job-progress__cost-detail">
                {costWithLateness.operationalLatePenaltyVnd > 0 ? 'Quy đổi do giao trễ' : 'Phạt trễ dự kiến'}
                {' · '}{costWithLateness.latePenaltyVnd.toLocaleString('vi-VN')} đ
              </dd>
            </div>
          ) : costKnown && (
            <div><dt>Chi phí chạy chuyến</dt><dd>{cost.toLocaleString('vi-VN')} đ</dd></div>
          )}
        </dl>
      )}

      <div className="optimization-job-progress__footer">
        <details className="optimization-job-progress__technical">
          <summary>Chi tiết lượt chạy</summary>
          <ul>
            {mode && <li>{mode}</li>}
            <li>Mã lượt {job.id.slice(0, 8)} · Lần chạy {job.attemptCount || 1}</li>
            {details.elapsedSec != null && <li>Đã tìm {formatElapsedTime(details.elapsedSec)}</li>}
            {search && !finalizing && details.phase !== 'CONSTRUCTION_HANDOFF' &&
              details.patienceSec != null && details.patienceSec > 0 && details.stagnantSec != null && (
              <li>Không cải thiện trong {formatElapsedTime(details.stagnantSec)} · Ngưỡng {formatElapsedTime(details.patienceSec)}</li>
            )}
            {details.maxSolverSeconds != null && <li>Giới hạn {formatElapsedTime(details.maxSolverSeconds)}</li>}
            {details.bestScore != null && <li>Điểm chọn phương án {details.bestScore.toLocaleString('vi-VN')}</li>}
            {Number.isFinite(lastUpdate) && <li>Cập nhật lúc {new Date(lastUpdate).toLocaleTimeString('vi-VN')}</li>}
          </ul>
        </details>
        <div className="demo-live-progress__actions">
          {canShowStop && (
            <Tooltip title={stale ? 'Chờ cập nhật lại tiến độ' : !hasVerified ? 'Chờ phương án đã kiểm chứng' : undefined}>
              <span>
                <Button
                  size="small"
                  type="primary"
                  icon={<PauseCircleOutlined aria-hidden="true" />}
                  loading={stopPending}
                  disabled={!hasVerified || stale || stopPending || cancelPending}
                  onClick={onStopAndTakeBest}
                >
                  {stopPending ? 'Đang chốt phương án…' : 'Dừng và lấy phương án'}
                </Button>
              </span>
            </Tooltip>
          )}
          {onCancel && (
            <Button
              size="small"
              danger
              icon={<StopOutlined aria-hidden="true" />}
              loading={cancelPending}
              disabled={cancelPending}
              onClick={onCancel}
            >
              Hủy tối ưu
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
