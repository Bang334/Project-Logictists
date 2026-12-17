import { PauseCircleOutlined, StopOutlined, SyncOutlined } from '@ant-design/icons';
import { Alert, Button, Tooltip } from 'antd';
import { useEarlyStopClock, useProgressClock } from '../hooks/useEarlyStopClock';
import type { AutomaticOptimizationResponseUI, OptimizationJobStatusUI } from '../types';
import { buildOptimizationProgressView, isFinalizingSearch } from '../utils/optimizationJobProgress';
import './DemoProgressCard.css';

const ACTIVE_STATUSES = new Set<OptimizationJobStatusUI>([
  'PENDING', 'RUNNING', 'STOP_REQUESTED', 'RETRYING', 'CANCEL_REQUESTED',
]);

const STEP_ITEMS = ['Chuẩn bị', 'Dựng phương án', 'Cải thiện', 'Hoàn tất'];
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
  const isActive = ACTIVE_STATUSES.has(job.status);
  const now = useProgressClock(isActive);

  const details = job.progress?.details ?? {};
  const search = job.progress?.stage === 'SEARCHING_SOLUTIONS';
  const finalizing = isFinalizingSearch(details.phase) || details.phase === 'COMPLETED';
  const lastUpdate = Date.parse(job.progress?.updatedAt ?? '');
  const stale = search && Number.isFinite(lastUpdate) && now - lastUpdate >= PROGRESS_STALE_MS;
  const hasVerified = details.hasVerifiedSolution === true;
  const stopPending = isStopping || job.status === 'STOP_REQUESTED' || Boolean(details.stopRequested);
  const cancelPending = isCanceling || job.status === 'CANCEL_REQUESTED';
  const { stagnantSec, patienceSec } = details;
  const hasEarlyStopCounter = search && details.stopMode !== 'FIXED_CEILING'
    && details.phase !== 'P1_CONSTRUCT' && details.phase !== 'CONSTRUCTION_HANDOFF'
    && stagnantSec != null && Number.isFinite(stagnantSec) && stagnantSec >= 0
    && patienceSec != null && Number.isFinite(patienceSec) && patienceSec > 0;
  const frozen = finalizing || stopPending || cancelPending || Boolean(details.stopReason);
  const clockNow = Number.isFinite(lastUpdate) ? Math.min(now, lastUpdate + PROGRESS_STALE_MS) : now;
  const counter = useEarlyStopClock(
    hasEarlyStopCounter ? stagnantSec : undefined,
    clockNow,
    hasEarlyStopCounter && !frozen && job.status === 'RUNNING' && (details.phase === 'ALNS' || hasVerified),
    Number.isFinite(details.elapsedSec) ? details.elapsedSec : undefined,
  );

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
  const costWithLateness = details.bestCostWithLateness;
  const resetTime = hasEarlyStopCounter && !frozen && stagnantSec < patienceSec && hasVerified
    ? new Date(counter.startedAtMs).toLocaleTimeString('vi-VN')
    : null;
  const canShowStop = onStopAndTakeBest && (stopPending || (search && !finalizing && job.status === 'RUNNING'));

  return (
    <section className="demo-live-progress optimization-job-progress" aria-label="Tiến độ tối ưu">
      <header className="demo-live-progress__head">
        <div className="demo-live-progress__title-group">
          <SyncOutlined spin={!stale} className="demo-live-progress__spinner" aria-hidden="true" />
          <div>
            <strong className="demo-live-progress__title" role="status">{view.title}</strong>
            {view.detail && <p className="demo-live-progress__detail">{view.detail}</p>}
          </div>
        </div>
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

      {search && (
        <dl className="optimization-job-progress__metrics">
          <div>
            <dt>Phương án tốt nhất hiện tại · Chi phí gồm phạt trễ</dt>
            <dd>
              {!hasVerified ? 'Chưa có phương án đã kiểm chứng'
                : costWithLateness ? `${costWithLateness.totalVnd.toLocaleString('vi-VN')} đ`
                  : 'Chưa có tổng chi phí gồm phạt trễ'}
            </dd>
          </div>
          {hasEarlyStopCounter && (
            <div>
              <dt>Đồng hồ dừng sớm · Không cải thiện</dt>
              <dd>{Math.min(Math.floor(counter.elapsedSec), Math.round(patienceSec))} / {Math.round(patienceSec)} giây</dd>
              {frozen ? <dd className="optimization-job-progress__note">Đã ngừng đếm</dd>
                : resetTime && <dd className="optimization-job-progress__note">Bắt đầu hoặc đặt lại khoảng {resetTime}</dd>}
            </div>
          )}
        </dl>
      )}

      {(canShowStop || onCancel) && (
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
      )}
    </section>
  );
}
