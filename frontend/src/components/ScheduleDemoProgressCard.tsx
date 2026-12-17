import { CheckOutlined, ClockCircleOutlined, PauseCircleOutlined, StopOutlined, SyncOutlined } from '@ant-design/icons';
import { Button, Progress, Tag, Tooltip } from 'antd';
import { useMemo, useState } from 'react';
import { useProgressClock } from '../hooks/useEarlyStopClock';
import type { ScheduleDemoProgress } from '../types/scheduleDemo';
import { formatElapsedTime, getOptimizationSearchPhase } from '../utils/optimizationJobProgress';
import { ConvergenceTelemetryBox } from './ConvergenceTelemetryBox';
import './DemoProgressCard.css';

const INITIAL_STEPS = [
  { title: 'Chọn tập đơn' },
  { title: 'Tối ưu lộ trình & 3D' },
  { title: 'Trung chuyển Hub' },
  { title: 'Kiểm chứng kết quả' },
];

const REPLAN_STEPS = [
  { title: 'Khóa chuyến đang chạy' },
  { title: 'Tối ưu đợt mới' },
  { title: 'Ghép đuôi xe & Hub' },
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
  const nowMs = useProgressClock();

  const localElapsedSec = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  const elapsedSec = Math.max(localElapsedSec, progress?.elapsed_sec ?? 0);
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
    if (stopPending) {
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
    progress,
    searchPhase,
    searchBudgetSec,
    status,
    stopPending,
    totalOrderCount,
  ]);

  return (
    <div className="demo-live-progress" role="status" aria-live="polite">
      <div className="demo-live-progress__head">
        <div className="demo-live-progress__title-group">
          <SyncOutlined spin={!pollFailed} className="demo-live-progress__spinner" />
          <div>
            <strong className="demo-live-progress__title">{computed.title}</strong>
            <p className="demo-live-progress__detail">{computed.detail}</p>
          </div>
        </div>
        <div className="demo-live-progress__badges">
          <Tag icon={<ClockCircleOutlined />} color="processing">
            Đã chạy {formatElapsedTime(elapsedSec)}
          </Tag>
          <Tag color="blue">
            {isConvergence
              ? 'Hội tụ tự động'
              : `Tìm kiếm ~${searchBudgetSec}s · Trần ${maxTimeSec}s`}
          </Tag>
          {progress?.pool_order_count !== undefined && (
            <Tag color="geekblue">Ứng viên ca {day}: {progress.pool_order_count} đơn</Tag>
          )}
        </div>
      </div>

      <Progress
        percent={computed.percent}
        status={pollFailed ? 'exception' : 'active'}
        strokeColor={{ from: '#0b568d', to: '#076d65' }}
        size={['100%', 10]}
      />

      <ol className="demo-live-steps" aria-label="Các bước tiến trình tối ưu">
        {(mode === 'initial' ? INITIAL_STEPS : REPLAN_STEPS).map((step, idx) => {
          const stateClass =
            idx < computed.stepIndex
              ? 'is-done'
              : idx === computed.stepIndex
                ? 'is-active'
                : 'is-pending';
          return (
            <li
              key={step.title}
              className={`demo-live-steps__item ${stateClass}`}
              aria-current={idx === computed.stepIndex ? 'step' : undefined}
            >
              <span className="demo-live-steps__badge" aria-hidden="true">
                {idx < computed.stepIndex ? <CheckOutlined /> : idx + 1}
              </span>
              <span className="demo-live-steps__label">{step.title}</span>
            </li>
          );
        })}
      </ol>

      {isConvergence && progress && (
        <ConvergenceTelemetryBox
          nowMs={nowMs}
          searchRunning={progress.step_index === 1 && status === 'RUNNING' && !stopPending && !isCanceling && !pollFailed}
          phase={progress.phase}
          elapsedSec={progress.elapsed_sec}
          isSinglePass={progress.is_single_pass}
          minExploreSec={progress.min_explore_sec}
          stagnantSec={progress.stagnant_sec}
          patienceSec={progress.patience_sec}
          activeRoutes={progress.active_routes}
          restartCount={progress.restart_count}
          maxRestarts={progress.max_restarts}
          bestOperatingCostVnd={progress.best_operating_cost_vnd}
          lowestOperatingCostVnd={progress.lowest_operating_cost_vnd}
          servedCount={progress.served_count}
          lastImprovedSecAgo={progress.last_improved_sec_ago}
          lastResetReason={progress.last_reset_reason}
          hasVerifiedSolution={progress.has_verified_solution}
          stopReason={progress.stop_reason}
        />
      )}

      {(onStopAndTakeBest || onCancel) && (
        <div className="demo-live-progress__actions">
          {onStopAndTakeBest && (
            <Tooltip
              title={
                hasVerified
                  ? 'Ngắt tìm kiếm ngay và giữ phương án tốt nhất đã kiểm định'
                  : 'Đang tìm nghiệm hợp lệ đầu tiên…'
              }
            >
              <Button
                size="small"
                type="primary"
                icon={<PauseCircleOutlined />}
                loading={stopPending}
                disabled={!hasVerified || stopPending || isCanceling}
                onClick={onStopAndTakeBest}
              >
                {stopPending ? 'Đang lấy phương án tốt nhất…' : 'Dừng & lấy phương án tốt nhất'}
              </Button>
            </Tooltip>
          )}
          {onCancel && (
            <Button size="small" danger icon={<StopOutlined />} onClick={onCancel} disabled={isCanceling}>
              {mode === 'initial' ? 'Hủy tối ưu' : `Dừng tính lịch ngày ${day}`}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
