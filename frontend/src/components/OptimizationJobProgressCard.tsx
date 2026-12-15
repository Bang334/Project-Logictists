import { CheckOutlined, ClockCircleOutlined, PauseCircleOutlined, StopOutlined, SyncOutlined } from '@ant-design/icons';
import { Alert, Button, Progress, Tag, Tooltip, Typography } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { AutomaticOptimizationResponseUI } from '../types';
import {
  buildOptimizationProgressView,
  formatElapsedTime,
} from '../utils/optimizationJobProgress';
import { ConvergenceTelemetryBox } from './ConvergenceTelemetryBox';
import './DemoProgressCard.css';

const { Text } = Typography;

const ACTIVE_STATUSES = new Set([
  'PENDING',
  'RUNNING',
  'STOP_REQUESTED',
  'RETRYING',
  'CANCEL_REQUESTED',
]);

const STEP_ITEMS = [
  { title: 'Dữ liệu' },
  { title: 'Ma trận đường' },
  { title: 'Nghiệm khởi đầu' },
  { title: 'Tối ưu ALNS' },
  { title: 'Dựng lộ trình' },
  { title: 'Lưu kết quả' },
];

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
  const [now, setNow] = useState(() => Date.now());
  const isActive = ACTIVE_STATUSES.has(job.status);

  useEffect(() => {
    if (!isActive) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isActive]);

  const elapsedSeconds = useMemo(() => {
    const start = Date.parse(job.startedAt ?? job.createdAt);
    const end = job.completedAt ? Date.parse(job.completedAt) : now;
    return Number.isFinite(start) && Number.isFinite(end)
      ? Math.max(0, Math.floor((end - start) / 1000))
      : 0;
  }, [job.completedAt, job.createdAt, job.startedAt, now]);

  const stageElapsedSeconds = useMemo(() => {
    const stageStart = job.progress?.updatedAt
      ? Date.parse(job.progress.updatedAt)
      : Date.parse(job.startedAt ?? job.createdAt);
    const end = job.completedAt ? Date.parse(job.completedAt) : now;
    return Number.isFinite(stageStart) && Number.isFinite(end)
      ? Math.max(0, Math.floor((end - stageStart) / 1000))
      : elapsedSeconds;
  }, [elapsedSeconds, job.completedAt, job.createdAt, job.progress?.updatedAt, job.startedAt, now]);

  if (!isActive) {
    const missingResult = job.status === 'SUCCEEDED' && !job.result;
    return (
      <Alert
        type={missingResult ? 'warning' : ['FAILED', 'TIMEOUT', 'CANCELLED'].includes(job.status) ? 'error' : 'info'}
        showIcon
        message={missingResult ? 'Không tải được phương án tối ưu đã lưu' : `Job tối ưu: ${job.status}`}
        description={job.error?.message ?? (missingResult ? 'Hãy tải lại trang hoặc chạy tối ưu mới.' : undefined)}
        style={{ marginBottom: 16 }}
      />
    );
  }

  const snapshot = job.progress?.details;
  const snapshotTime = Date.parse(job.progress?.updatedAt ?? '');
  const telemetrySeconds = job.status === 'RUNNING' &&
    job.progress?.stage === 'SEARCHING_SOLUTIONS' &&
    snapshot?.phase && snapshot.phase !== 'COMPLETED' && !snapshot.stopReason &&
    Number.isFinite(snapshotTime)
    ? Math.max(0, (now - snapshotTime) / 1000)
    : 0;
  const details = snapshot && {
    ...snapshot,
    elapsedSec: snapshot.elapsedSec == null ? undefined : snapshot.elapsedSec + telemetrySeconds,
    lastImprovedSecAgo: snapshot.lastImprovedSecAgo == null
      ? snapshot.lastImprovedSecAgo
      : snapshot.lastImprovedSecAgo + telemetrySeconds,
    // The optimizer freezes its convergence countdown during final 3D verification.
    stagnantSec: telemetrySeconds > 0 && snapshot.phase !== 'POLISHING_3D' &&
      (snapshot.hasVerifiedSolution || snapshot.phase === 'P1_CONSTRUCT' || snapshot.phase === 'ALNS') &&
      snapshot.stagnantSec != null && snapshot.patienceSec
      ? Math.max(snapshot.stagnantSec, Math.min(snapshot.patienceSec, snapshot.stagnantSec + telemetrySeconds))
      : snapshot.stagnantSec,
  };

  const view = buildOptimizationProgressView({
    status: job.status,
    progress: job.progress && { ...job.progress, details: details ?? job.progress.details },
    elapsedSeconds,
    stageElapsedSeconds,
    searchBudgetSeconds: job.searchBudgetSeconds,
  });
  const updatedAt = job.progress?.updatedAt
    ? new Date(job.progress.updatedAt).toLocaleTimeString('vi-VN')
    : null;

  const hasVerified = Boolean(details?.hasVerifiedSolution);
  const stopPending = isStopping || job.status === 'STOP_REQUESTED' || Boolean(details?.stopRequested);
  const cancelPending = isCanceling || job.status === 'CANCEL_REQUESTED';
  const showConvergenceBox = Boolean(view.isConvergence && details);

  return (
    <div
      className="demo-live-progress"
      role="status"
      aria-live="polite"
      style={{ marginBottom: 16 }}
    >
      <div className="demo-live-progress__head">
        <div className="demo-live-progress__title-group">
          <SyncOutlined spin className="demo-live-progress__spinner" />
          <div>
            <strong className="demo-live-progress__title">
              Bước {view.currentStep + 1}/{STEP_ITEMS.length} · {view.title}
            </strong>
            <p className="demo-live-progress__detail">{view.message}</p>
          </div>
        </div>
        <div className="demo-live-progress__badges">
          <Tag icon={<ClockCircleOutlined />} color="processing">
            Đã chạy {formatElapsedTime(elapsedSeconds)}
          </Tag>
          {(view.isConvergence || view.maxSolverSeconds !== undefined || view.safetyLimitSeconds !== undefined) && (
            <Tag color="blue">
              {view.isConvergence
                ? (details?.phase === 'P1_CONSTRUCT' || details?.phase === 'ALNS' ? 'Hội tụ 2 pha' : 'Tìm kiếm hội tụ')
                : view.searchBudgetSeconds !== undefined
                  ? `Tìm kiếm ~${view.searchBudgetSeconds}s · Trần ${view.maxSolverSeconds}s`
                  : `Trần ${view.maxSolverSeconds}s`}
            </Tag>
          )}
          <Tag>Job #{job.id.slice(0, 8)}</Tag>
          {job.attemptCount > 1 && <Tag color="orange">Lần thử {job.attemptCount}</Tag>}
        </div>
      </div>

      <Progress
        percent={view.percent}
        status={job.status === 'CANCEL_REQUESTED' ? 'normal' : 'active'}
        strokeColor={{ from: '#1677ff', to: '#076d65' }}
        size={['100%', 10]}
      />

      {showConvergenceBox && details && (
        <ConvergenceTelemetryBox
          phase={details.phase}
          elapsedSec={details.elapsedSec}
          isSinglePass={details.isSinglePass}
          minExploreSec={details.minExploreSec}
          stagnantSec={details.stagnantSec}
          patienceSec={details.patienceSec}
          activeRoutes={details.activeRoutes}
          cycle={details.cycle}
          minCycles={details.minCycles}
          stagnantCycles={details.stagnantCycles}
          patience={details.patience}
          restartCount={details.restartCount}
          maxRestarts={details.maxRestarts}
          bestOperatingCostVnd={details.bestOperatingCostVnd}
          lowestOperatingCostVnd={details.lowestOperatingCostVnd}
          servedCount={details.servedCount}
          lastImprovedSecAgo={details.lastImprovedSecAgo}
          hasVerifiedSolution={details.hasVerifiedSolution}
          stopReason={details.stopReason}
        />
      )}

      {(onStopAndTakeBest || onCancel) && (
        <div className="demo-live-progress__actions">
          {onStopAndTakeBest && (
            <Tooltip
              title={
                hasVerified
                  ? 'Ngắt tìm kiếm ngay và lưu phương án tốt nhất đang giữ'
                  : 'Chờ tìm được ít nhất 1 phương án hợp lệ đầu tiên'
              }
            >
              <Button
                size="small"
                type="primary"
                icon={<PauseCircleOutlined />}
                loading={stopPending}
                disabled={!hasVerified || stopPending || cancelPending || job.status !== 'RUNNING'}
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
              loading={cancelPending}
              disabled={cancelPending}
              onClick={onCancel}
            >
              Hủy tối ưu
            </Button>
          )}
        </div>
      )}

      <ol className="demo-live-steps demo-live-steps--6" aria-label="Các bước tiến trình tối ưu">
        {STEP_ITEMS.map((step, idx) => {
          const stateClass =
            idx < view.currentStep
              ? 'is-done'
              : idx === view.currentStep
                ? 'is-active'
                : 'is-pending';
          return (
            <li
              key={step.title}
              className={`demo-live-steps__item ${stateClass}`}
              aria-current={idx === view.currentStep ? 'step' : undefined}
            >
              <span className="demo-live-steps__badge" aria-hidden="true">
                {idx < view.currentStep ? <CheckOutlined /> : idx + 1}
              </span>
              <span className="demo-live-steps__label">{step.title}</span>
            </li>
          );
        })}
      </ol>

      <div
        style={{
          borderRadius: 8,
          border: '1px solid #dbeafe',
          background: '#ffffff',
          padding: '10px 12px',
          fontSize: 12,
        }}
      >
        <Text style={{ display: 'block', fontSize: 12.5 }}>
          {updatedAt ? `${updatedAt} · ` : ''}{view.title}
        </Text>
        <Text type="secondary" style={{ display: 'block', marginTop: 2, fontSize: 12 }}>
          Chỉ công bố phương án sau khi kiểm tra tải, thứ tự lấy–giao và khả năng xếp/dỡ 3D.
        </Text>
        <Text type="secondary" style={{ display: 'block', marginTop: 2, fontSize: 12 }}>
          Bạn có thể tải lại trang; tiến độ và kết quả đều được đọc lại từ server.
        </Text>
      </div>
    </div>
  );
}
