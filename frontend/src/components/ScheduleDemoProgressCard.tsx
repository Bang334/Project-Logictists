import { OptimizationProgressPanel } from './OptimizationProgressPanel';
import { useMemo, useState } from 'react';
import { useProgressClock } from '../hooks/useEarlyStopClock';
import type { ScheduleDemoProgress } from '../types/scheduleDemo';
import { formatElapsedTime, getOptimizationSearchPhase } from '../utils/optimizationJobProgress';
import { ConvergenceTelemetryBox } from './ConvergenceTelemetryBox';


const INITIAL_STEPS = [
  { title: 'Chọn tập đơn' },
  { title: 'Tối ưu lộ trình & 3D' },
  { title: 'Trung chuyển Hub' },
  { title: 'Kiểm chứng kết quả' },
];

const REPLAN_STEPS = [
  { title: 'Khóa chuyến & dựng phương án' },
  { title: 'ALNS' },
  { title: 'Trung chuyển Hub' },
  { title: 'Kiểm chứng lịch' },
];

export interface ScheduleDemoProgressCardProps {
  mode: 'initial' | 'replan';
  day: number;
  progress?: ScheduleDemoProgress;
  status?: 'RUNNING' | 'STOP_REQUESTED' | 'CANCEL_REQUESTED' | 'CANCELLED' | 'SUCCEEDED' | string;
  fallbackStopMode?: 'CONVERGENCE' | 'FIXED_CEILING';
  fallbackSearchBudgetSec?: number;
  fallbackMaxTimeSec?: number;
  totalOrderCount?: number;
  isStopping?: boolean;
  isCanceling?: boolean;
  pollFailed?: boolean;
  onStopAndTakeBest?: () => void;
  onCancel?: () => void;
}

export default function ScheduleDemoProgressCard({
  mode,
  day,
  progress,
  status = 'RUNNING',
  fallbackStopMode,
  fallbackSearchBudgetSec = 0,
  fallbackMaxTimeSec = 3600,
  totalOrderCount,
  isStopping = false,
  isCanceling = false,
  pollFailed = false,
  onStopAndTakeBest,
  onCancel,
}: ScheduleDemoProgressCardProps) {
  const [startedAtMs] = useState(() => Date.now());
  const useReportedClock = mode === 'replan';
  const nowMs = useProgressClock();

  const localElapsedSec = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  const elapsedSec = useReportedClock ? (progress?.elapsed_sec ?? 0) : Math.max(localElapsedSec, progress?.elapsed_sec ?? 0);
  const searchBudgetSec = progress?.search_budget_sec ?? fallbackSearchBudgetSec;
  const maxTimeSec = Math.max(1, progress?.max_time_sec ?? fallbackMaxTimeSec);
  const stopMode =
    progress?.stop_mode ??
    fallbackStopMode ??
    (progress?.search_budget_sec && progress.search_budget_sec > 0
      ? 'FIXED_CEILING'
      : 'CONVERGENCE');
  const isConvergence = stopMode === 'CONVERGENCE';
  const hasVerified = Boolean(progress?.has_verified_solution);
  // The probe and Savings share the solver's search step but use different order pools.
  const preparing = useReportedClock && isConvergence && (!progress || progress.step_index === 0 ||
    (progress.step_index === 1 && progress.phase !== 'COMPLETED' && (progress.phase !== 'ALNS' || !hasVerified ||
      (progress.patience_sec ?? 0) <= 0 || progress.stagnant_sec == null)));
  const stopPending = isStopping || status === 'STOP_REQUESTED';
  const searchPhase = isConvergence && progress?.step_index === 1
    && status === 'RUNNING' && !stopPending && !isCanceling && !pollFailed
    ? getOptimizationSearchPhase(progress.phase)
    : undefined;

  const computed = useMemo(() => {
    if (isCanceling || status === 'CANCEL_REQUESTED') {
      return {
        stepIndex: progress?.step_index ?? 1,
        percent: progress?.progress_percent ?? 50,
        title: 'Đang hủy lượt tối ưu theo yêu cầu…',
        detail: 'Đang thu hồi luồng giải trên máy chủ tối ưu.',
      };
    }
    if (mode === 'initial' && progress?.phase === 'CROSS_SEED_RECOMBINATION') {
      const phase = getOptimizationSearchPhase(progress.phase);
      if (phase) {
        return { stepIndex: phase.step, percent: Math.max(80, progress.progress_percent), title: phase.title, detail: phase.detail };
      }
    }
    if (stopPending) {
      if (mode === 'replan' && progress && progress.step_index >= 2) {
        return {
          stepIndex: progress.step_index,
          percent: progress.progress_percent,
          title: progress.stage_title,
          detail: progress.stage_detail,
        };
      }
      return {
        stepIndex: progress?.step_index ?? 1,
        percent: Math.max(70, progress?.progress_percent ?? 70),
        title: 'Đang dừng tìm kiếm và lấy phương án tốt nhất…',
        detail: 'Đang hoàn tất kiểm chứng & lưu phương án tốt nhất đang giữ.',
      };
    }
    if (pollFailed) {
      return {
        stepIndex: progress?.step_index ?? 1,
        percent: progress?.progress_percent ?? 35,
        title: 'Chưa lấy được trạng thái lượt tối ưu.',
        detail: 'Kết nối tạm gián đoạn — bạn có thể bấm Kiểm tra trạng thái để đồng bộ lại.',
      };
    }
    if (progress) {
      if (preparing && progress.step_index === 1) {
        const savings = progress.phase === 'ALNS' ? undefined : searchPhase;
        return {
          stepIndex: 0,
          percent: progress.progress_percent,
          title: savings?.title ?? `Bước 1/4 · Chuẩn bị phương án Ngày ${day}`,
          detail: savings?.detail ?? 'Đang kiểm tra phương án ban đầu. Đồng hồ dừng sớm sẽ bắt đầu khi ALNS chạy.',
        };
      }
      if (isConvergence && progress.step_index === 1) {
        return {
          stepIndex: 1,
          percent: hasVerified ? 62 : Math.min(40, 14 + elapsedSec * 2),
          title: searchPhase?.title ?? progress.stage_title,
          detail: searchPhase?.detail ?? progress.stage_detail,
        };
      }
      const ratio = Math.min(1, elapsedSec / Math.max(1, searchBudgetSec));
      const localFloor =
        progress.step_index === 1
          ? Math.min(76, 14 + Math.round(62 * ratio))
          : progress.progress_percent;
      return {
        stepIndex: progress.step_index,
        percent: Math.max(progress.progress_percent, localFloor),
        title: progress.stage_title,
        detail: progress.stage_detail,
      };
    }

    if (elapsedSec < 3) {
      return {
        stepIndex: 0,
        percent: Math.min(12, 5 + elapsedSec * 3),
        title:
          mode === 'initial'
            ? 'Bước 1/4 · Chọn tập đơn cuốn chiếu ca Ngày 1'
            : `Bước 1/4 · Khóa các chuyến đang chạy đầu Ngày ${day}`,
        detail:
          mode === 'initial'
            ? `Đang sàng lọc ứng viên từ ${totalOrderCount ?? 500} đơn theo năng lực đội xe…`
            : 'Giữ nguyên các điểm dừng đã qua và vị trí 3D của kiện hàng còn trên thùng xe…',
      };
    }

    const searchRatio = Math.min(1, elapsedSec / Math.max(1, searchBudgetSec));
    const percent = isConvergence
      ? Math.min(40, 14 + elapsedSec * 2)
      : elapsedSec <= searchBudgetSec
        ? 14 + Math.round(62 * searchRatio)
        : 76 + Math.round(14 * Math.min(1, (elapsedSec - searchBudgetSec) / Math.max(1, maxTimeSec - searchBudgetSec)));

    return {
      stepIndex: isConvergence ? 1 : elapsedSec <= searchBudgetSec ? 1 : 2,
      percent: Math.min(95, percent),
      title:
        mode === 'initial'
          ? `Bước 2/4 · Đang tối ưu ${totalOrderCount ? `${totalOrderCount} đơn` : 'các đơn'} và kiểm tra xếp dỡ 3D`
          : `Bước 2/4 · Đang chuẩn bị lịch điều phối cuốn chiếu Ngày ${day}`,
      detail: isConvergence
        ? 'Đang chờ bộ giải báo tiến độ tìm kiếm…'
        : `Đang chạy Hybrid ALNS đa luồng seed & kiểm tra hình học 3D (ngân sách tìm kiếm ~${searchBudgetSec}s / trần ${maxTimeSec}s)…`,
    };
  }, [
    day,
    elapsedSec,
    hasVerified,
    isCanceling,
    isConvergence,
    maxTimeSec,
    mode,
    pollFailed,
    preparing,
    progress,
    searchPhase,
    searchBudgetSec,
    status,
    stopPending,
    totalOrderCount,
  ]);

  return (
    <OptimizationProgressPanel demo title={computed.title} detail={computed.detail}
      step={preparing ? 0 : computed.stepIndex} steps={(mode === 'initial' ? INITIAL_STEPS : REPLAN_STEPS).map(step => step.title)}
      percent={isConvergence ? undefined : computed.percent}
      verified={hasVerified} stale={pollFailed} stopping={stopPending}
      canceling={isCanceling || status === 'CANCEL_REQUESTED'}
      onStop={preparing || (useReportedClock && progress?.step_index === 3) ? undefined : onStopAndTakeBest}
      onCancel={onCancel} cancelLabel={mode === 'initial' ? 'Hủy tối ưu' : `Dừng tính lịch ngày ${day}`}
      context={<>
        <span>Đã chạy {formatElapsedTime(elapsedSec)}</span>
        <span>{isConvergence ? 'Hội tụ tự động' : `Tìm kiếm ~${searchBudgetSec}s · Trần ${maxTimeSec}s`}</span>
        {useReportedClock && !preparing && hasVerified && (
          <span>{progress?.last_reset_reason === 'SCHEDULE_PENALTY_IMPROVED'
            ? 'Điểm phạt lịch giảm dù chi phí vận hành có thể tăng'
            : 'Ưu tiên xếp đủ đơn trước khi giảm chi phí'}</span>
        )}
        {!preparing && progress?.pool_order_count != null && <span>Ứng viên ca {day}: {progress.pool_order_count} đơn</span>}
      </>}>
      {!preparing && progress && (progress.step_index > 0 || hasVerified) && (
        <ConvergenceTelemetryBox
          useReportedClock={useReportedClock}
          nowMs={nowMs} phase={progress.phase} elapsedSec={progress.elapsed_sec}
          searchRunning={(progress.step_index === 1 || (progress.step_index === 2 && progress.phase === 'ALNS' && (progress.patience_sec ?? 0) > 0)) && status === 'RUNNING' && !stopPending && !isCanceling && !pollFailed}
          stagnantSec={progress.stagnant_sec} patienceSec={isConvergence ? progress.patience_sec : undefined}
          activeRoutes={progress.active_routes}
          cost={progress.best_score ?? progress.best_operating_cost_vnd}
          costLabel={progress.best_score != null ? 'Tổng chi phí toàn đội' : undefined}
          servedCount={useReportedClock ? progress.served_count : undefined}
          orderCount={useReportedClock ? progress.pool_order_count ?? undefined : undefined}
          lastImprovedSecAgo={progress.last_improved_sec_ago} hasVerifiedSolution={hasVerified}
          stopReason={progress.stop_reason}
        />
      )}
    </OptimizationProgressPanel>
  );
}
