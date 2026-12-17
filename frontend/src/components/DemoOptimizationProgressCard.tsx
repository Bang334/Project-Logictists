import { CheckOutlined, ClockCircleOutlined, PauseCircleOutlined, StopOutlined, SyncOutlined } from '@ant-design/icons';
import { Button, Progress, Tag, Tooltip } from 'antd';
import { useMemo, useState } from 'react';
import { useProgressClock } from '../hooks/useEarlyStopClock';
import type { DemoRunJobStatusUI, DemoRunProgressUI } from '../types';
import { formatElapsedTime, getOptimizationSearchPhase } from '../utils/optimizationJobProgress';
import { ConvergenceTelemetryBox } from './ConvergenceTelemetryBox';
import './DemoProgressCard.css';

const DEMO_RUN_STEPS = [
  { title: 'Nạp kịch bản' },
  { title: 'Tối ưu lộ trình & 3D' },
  { title: 'Trung chuyển Hub' },
  { title: 'Dựng tuyến & kết quả' },
];

export interface DemoOptimizationProgressCardProps {
  caseName: string;
  progress?: DemoRunProgressUI | null;
  status?: DemoRunJobStatusUI;
  fallbackStopMode?: 'CONVERGENCE' | 'FIXED_CEILING';
  fallbackSearchBudgetSec?: number;
  fallbackMaxTimeSec?: number;
  ordersCount?: number;
  vehiclesCount?: number;
  isStopping?: boolean;
  isCanceling?: boolean;
  pollFailed?: boolean;
  onStopAndTakeBest?: () => void;
  onCancel?: () => void;
}

export default function DemoOptimizationProgressCard({
  caseName,
  progress,
  status = 'RUNNING',
  fallbackStopMode,
  fallbackSearchBudgetSec = 0,
  fallbackMaxTimeSec = 3600,
  ordersCount,
  vehiclesCount,
  isStopping = false,
  isCanceling = false,
  pollFailed = false,
  onStopAndTakeBest,
  onCancel,
}: DemoOptimizationProgressCardProps) {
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
  const displayOrders = progress?.order_count ?? ordersCount;
  const displayVehicles = progress?.vehicle_count ?? vehiclesCount;
  const searchPhase = isConvergence && progress?.step_index === 1
    && status === 'RUNNING' && !stopPending && !isCanceling && !pollFailed
    ? getOptimizationSearchPhase(progress.phase)
    : undefined;

  const computed = useMemo(() => {
    if (isCanceling || status === 'CANCEL_REQUESTED') {
      return {
        stepIndex: progress?.step_index ?? 1,
        percent: progress?.progress_percent ?? 50,
        title: 'Đang hủy lượt tối ưu demo theo yêu cầu…',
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
        title: 'Tạm gián đoạn khi đọc tiến độ tối ưu demo.',
        detail: 'Hệ thống đang tự động thử kết nối lại để đồng bộ tiến trình.',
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
          ? Math.min(74, 14 + Math.round(60 * ratio))
          : progress.progress_percent;
      return {
        stepIndex: progress.step_index,
        percent: Math.max(progress.progress_percent, localFloor),
        title: progress.stage_title,
        detail: progress.stage_detail,
      };
    }

    if (elapsedSec < 2) {
      return {
        stepIndex: 0,
        percent: Math.min(12, 5 + elapsedSec * 3),
        title: `Bước 1/4 · Nạp kịch bản "${caseName}"`,
        detail: 'Đang chuẩn bị dữ liệu đơn hàng, đội xe, tài xế và cấu hình xếp chồng 3D…',
      };
    }

    const searchRatio = Math.min(1, elapsedSec / Math.max(1, searchBudgetSec));
    const percent = isConvergence
      ? Math.min(40, 14 + elapsedSec * 2)
      : elapsedSec <= searchBudgetSec
        ? 14 + Math.round(60 * searchRatio)
        : 74 + Math.round(14 * Math.min(1, (elapsedSec - searchBudgetSec) / Math.max(1, maxTimeSec - searchBudgetSec)));

    return {
      stepIndex: isConvergence ? 1 : elapsedSec <= searchBudgetSec ? 1 : 2,
      percent: Math.min(92, percent),
      title: `Bước 2/4 · Đang tối ưu lộ trình Hybrid ALNS & xếp chồng 3D`,
      detail: isConvergence
        ? 'Đang chờ bộ giải báo tiến độ tìm kiếm…'
        : `Đang giải kịch bản "${caseName}" trên đa luồng seed & kiểm tra hình học 3D (ngân sách tìm kiếm ~${searchBudgetSec}s / trần ${maxTimeSec}s)…`,
    };
  }, [
    caseName,
    elapsedSec,
    hasVerified,
    isCanceling,
    isConvergence,
    maxTimeSec,
    pollFailed,
    progress,
    searchPhase,
    searchBudgetSec,
    status,
    stopPending,
  ]);

  return (
    <div className="demo-live-progress demo-live-progress--benchmark" role="status" aria-live="polite">
      <div className="demo-live-progress__head">
        <div className="demo-live-progress__title-group">
          <SyncOutlined spin={!pollFailed} className="demo-live-progress__spinner" />
          <div>
            <strong className="demo-live-progress__title">{computed.title}</strong>
            <p className="demo-live-progress__detail">{computed.detail}</p>
          </div>
        </div>
        <div className="demo-live-progress__badges">
          <Tag icon={<ClockCircleOutlined />} color="purple">
            Đã chạy {formatElapsedTime(elapsedSec)}
          </Tag>
          <Tag color="blue">
            {isConvergence
              ? 'Hội tụ tự động'
              : `Tìm kiếm ~${searchBudgetSec}s · Trần ${maxTimeSec}s`}
          </Tag>
          {displayOrders !== undefined && displayVehicles !== undefined && (
            <Tag color="geekblue">
              {displayOrders} đơn · {displayVehicles} xe
            </Tag>
          )}
        </div>
      </div>

      <Progress
        percent={computed.percent}
        status={pollFailed ? 'exception' : 'active'}
        strokeColor={{ from: '#7c3aed', to: '#0b568d' }}
        size={['100%', 10]}
      />

      <ol className="demo-live-steps" aria-label="Các bước tiến trình tối ưu demo">
        {DEMO_RUN_STEPS.map((step, idx) => {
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
                  ? 'Ngắt tìm kiếm ngay và áp dụng phương án tốt nhất đang giữ'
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
            <Button
              size="small"
              danger
              icon={<StopOutlined />}
              loading={isCanceling}
              disabled={isCanceling}
              onClick={onCancel}
            >
              Hủy tối ưu Demo
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
