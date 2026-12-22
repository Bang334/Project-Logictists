import { Alert } from 'antd';
import { useProgressClock } from '../hooks/useEarlyStopClock';
import { OptimizationProgressPanel } from './OptimizationProgressPanel';
import { ConvergenceTelemetryBox } from './ConvergenceTelemetryBox';
import type { AutomaticOptimizationResponseUI, OptimizationJobStatusUI } from '../types';
import { buildOptimizationProgressView, isFinalizingSearch } from '../utils/optimizationJobProgress';


const ACTIVE_STATUSES = new Set<OptimizationJobStatusUI>([
  'PENDING', 'RUNNING', 'STOP_REQUESTED', 'RETRYING', 'CANCEL_REQUESTED',
]);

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
  const frozen = finalizing || stopPending || cancelPending || Boolean(details.stopReason);
  const waitingForProgress = stale && details.phase === 'ALNS' && !frozen && job.status === 'RUNNING';
  const clockNow = Number.isFinite(lastUpdate) ? Math.min(now, lastUpdate + PROGRESS_STALE_MS) : now;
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
  const canShowStop = onStopAndTakeBest && (stopPending || (search && !finalizing && job.status === 'RUNNING'));

  return (
    <OptimizationProgressPanel title={waitingForProgress ? 'Đang chờ máy chủ cập nhật tiến độ ALNS' : view.title}
      detail={waitingForProgress
        ? 'Đã quá 10 giây chưa có dữ liệu mới. Đồng hồ tạm dừng và sẽ tiếp tục khi nhận được tiến độ.'
        : view.detail} step={view.step}
      verified={hasVerified} stale={stale} stopping={stopPending} canceling={cancelPending}
      onStop={canShowStop ? onStopAndTakeBest : undefined} onCancel={onCancel}>
      {search && hasVerified && (
        <ConvergenceTelemetryBox
          nowMs={clockNow} phase={details.phase} elapsedSec={details.elapsedSec}
          searchRunning={!frozen && job.status === 'RUNNING'}
          stagnantSec={details.stagnantSec}
          patienceSec={details.stopMode === 'FIXED_CEILING' ? undefined : details.patienceSec}
          activeRoutes={details.activeRoutes}
          cost={details.bestScore ?? details.bestCostWithLateness?.totalVnd}
          costLabel={details.bestScore != null ? 'Tổng chi phí toàn đội' : undefined}
          servedCount={details.servedCount} orderCount={details.orderCount}
          includesLateness hasVerifiedSolution={hasVerified}
        />
      )}
    </OptimizationProgressPanel>
  );
}
