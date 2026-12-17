import { Tag, Typography } from 'antd';
import { useEarlyStopClock } from '../hooks/useEarlyStopClock';
import { formatElapsedTime, getOptimizationSearchPhase, isFinalizingSearch } from '../utils/optimizationJobProgress';

const { Text } = Typography;

export interface ConvergenceTelemetryProps {
  nowMs: number;
  searchRunning: boolean;
  phase?: string | null;
  elapsedSec?: number;
  isSinglePass?: boolean;
  minExploreSec?: number;
  stagnantSec?: number;
  patienceSec?: number;
  activeRoutes?: number;
  restartCount?: number;
  maxRestarts?: number;
  bestOperatingCostVnd?: number | null;
  lowestOperatingCostVnd?: number | null;
  servedCount?: number;
  lastImprovedSecAgo?: number | null;
  lastResetReason?: string | null;
  hasVerifiedSolution?: boolean;
  stopReason?: string | null;
}

const PHASE_LABELS: Record<string, string> = {
  INITIALIZING: 'Đang khởi tạo đa luồng tìm kiếm',
  FINDING_FIRST_SOLUTION: 'Đang tìm phương án đủ đơn đầu tiên',
  EXPLORING: 'Đang khám phá 1 lượt liên tục',
  CONVERGING: 'Đang hội tụ & tối ưu chi phí',
  DIVERSIFYING: 'Đang mở rộng tìm kiếm liên tục',
  CROSS_SEED_RECOMBINATION: 'Đang ghép chéo đa seed CP-SAT',
  POLISHING_3D: 'Đang tinh chỉnh & kiểm chứng 3D',
  FINALIZING: 'Đang tổng hợp kết quả',
  DIVERSIFY_RESTART: 'Đang mở rộng tìm kiếm liên tục',
  COMPLETED: 'Đã hoàn tất hội tụ',
};

function formatCost(cost: number | null | undefined) {
  return cost != null && Number.isSafeInteger(cost) && cost >= 0
    ? `${cost.toLocaleString('vi-VN')} đ`
    : '—';
}

export function ConvergenceTelemetryBox({
  nowMs,
  searchRunning,
  phase,
  elapsedSec = 0,
  isSinglePass = false,
  minExploreSec = 0,
  stagnantSec = 0,
  patienceSec = 0,
  activeRoutes = 0,
  restartCount = 0,
  maxRestarts = 0,
  bestOperatingCostVnd,
  lowestOperatingCostVnd,
  servedCount = 0,
  lastImprovedSecAgo,
  lastResetReason,
  hasVerifiedSolution = false,
  stopReason,
}: ConvergenceTelemetryProps) {
  const singlePassMode = Boolean(isSinglePass || patienceSec > 0 || minExploreSec > 0);
  const finished = phase === 'COMPLETED' || Boolean(stopReason);
  const showsEarlyStop = patienceSec > 0 && !finished
    && phase !== 'P1_CONSTRUCT' && phase !== 'CONSTRUCTION_HANDOFF';
  const finalizing = isFinalizingSearch(phase);
  const counter = useEarlyStopClock(
    showsEarlyStop && Number.isFinite(stagnantSec) ? stagnantSec : undefined,
    nowMs,
    showsEarlyStop && searchRunning && !finalizing && (phase === 'ALNS' || hasVerifiedSolution),
    elapsedSec,
  );
  const displayedStagnantSec = Math.min(Math.floor(counter.elapsedSec), Math.round(patienceSec));
  const improvedRunning =
    lastImprovedSecAgo != null
    && Number.isFinite(lastImprovedSecAgo)
    && searchRunning
    && !finalizing
    && !finished
    && (phase === 'ALNS' || hasVerifiedSolution);
  const improvedCounter = useEarlyStopClock(
    lastImprovedSecAgo != null && Number.isFinite(lastImprovedSecAgo) ? lastImprovedSecAgo : undefined,
    nowMs,
    improvedRunning,
    elapsedSec,
  );
  const displayedLastImprovedSecAgo =
    lastImprovedSecAgo != null && Number.isFinite(lastImprovedSecAgo)
      ? Math.max(0, Math.floor(improvedCounter.elapsedSec))
      : null;
  const phaseLabel = phase && !getOptimizationSearchPhase(phase) ? PHASE_LABELS[phase] ?? phase : null;
  // A search estimate is not the final cost of the validated plan.
  const cost = finished
    ? (hasVerifiedSolution ? bestOperatingCostVnd : null)
    : lowestOperatingCostVnd ?? bestOperatingCostVnd;

  const isScheduleOrPenaltyGain =
    !finished &&
    (lastResetReason === 'SCHEDULE_PENALTY_IMPROVED' ||
      ((lastResetReason === 'COST_IMPROVED' || lastResetReason === 'REPAIR_IMPROVED') &&
        bestOperatingCostVnd != null &&
        lowestOperatingCostVnd != null &&
        bestOperatingCostVnd > lowestOperatingCostVnd));

  const hasMicroImprovement =
    !finished
    && showsEarlyStop
    && !finalizing
    && displayedLastImprovedSecAgo != null
    && displayedStagnantSec > displayedLastImprovedSecAgo + 2;

  const baseImprovementReasonLabel =
    displayedLastImprovedSecAgo == null || !lastResetReason
      ? null
      : isScheduleOrPenaltyGain
        ? 'giảm phạt trễ / lương ngày'
        : lastResetReason === 'FEWER_ROUTES'
          ? 'giảm số chuyến'
          : lastResetReason === 'MORE_ORDERS'
            ? 'tăng đơn phục vụ'
            : lastResetReason === 'FEWER_TRIPS'
              ? 'giảm tách chuyến'
              : lastResetReason === 'BALANCE_IMPROVED'
                ? 'cân bằng giờ lái'
                : null;
  const microImprovementLabel = hasMicroImprovement
    ? `giảm < 0,1% · chưa đặt lại mốc ${Math.round(patienceSec)}s`
    : null;
  const improvementReasonLabel =
    baseImprovementReasonLabel && microImprovementLabel
      ? `${baseImprovementReasonLabel} · ${microImprovementLabel}`
      : (baseImprovementReasonLabel ?? microImprovementLabel);

  return (
    <div
      style={{
        marginTop: 10,
        marginBottom: 8,
        padding: '8px 12px',
        borderRadius: 8,
        border: '1px solid #dbeafe',
        background: '#f8fbff',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        {hasVerifiedSolution && <Tag color="green">Đã có nghiệm hợp lệ để dừng</Tag>}
        {phaseLabel && <Tag color="geekblue">{phaseLabel}</Tag>}
        {singlePassMode ? (
          <>
            {(minExploreSec > 0 || elapsedSec > 0) && (
              <Tag>
                Đã tìm {formatElapsedTime(elapsedSec)}
                {minExploreSec > 0 && ` (tối thiểu ${formatElapsedTime(minExploreSec)})`}
              </Tag>
            )}
            {showsEarlyStop && finalizing && stagnantSec >= patienceSec ? (
              <Tag color="blue">Đã dừng đồng hồ hội tụ · Chi phí vẫn có thể giảm</Tag>
            ) : showsEarlyStop && (
              <Tag
                color={displayedStagnantSec >= Math.max(1, patienceSec * 0.75) ? 'orange' : 'blue'}
                title={
                  hasMicroImprovement
                    ? `Đồng hồ dừng sớm ${Math.round(patienceSec)}s chỉ đặt lại khi tổng điểm giảm từ 0,1% trở lên`
                    : undefined
                }
              >
                {finalizing && 'Khi dừng tìm kiếm · '}
                Đứng yên {displayedStagnantSec}/{Math.round(patienceSec)}s
              </Tag>
            )}
            {activeRoutes > 0 && <Tag>{activeRoutes} chuyến</Tag>}
          </>
        ) : (
          maxRestarts > 0 && <Tag>Khởi động lại {restartCount}/{maxRestarts}</Tag>
        )}
        {stopReason && <Tag color="purple">Lý do dừng: {stopReason}</Tag>}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 12.5 }}>
        <Text type="secondary">
          Đơn giữ được:{' '}
          <Text strong>{servedCount > 0 ? `${servedCount} đơn` : '—'}</Text>
        </Text>
        <Text type="secondary">
          {finished ? 'Chi phí phương án đã chọn' : 'Chi phí thấp nhất hiện tại (ước tính)'}{' '}
          <Text strong>{formatCost(cost)}</Text>
        </Text>
        <Text type="secondary">
          Cải thiện gần nhất:{' '}
          <Text strong>
            {displayedLastImprovedSecAgo != null ? `${formatElapsedTime(displayedLastImprovedSecAgo)} trước` : '—'}
          </Text>
          {improvementReasonLabel && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {' '}({improvementReasonLabel})
            </Text>
          )}
        </Text>
      </div>
    </div>
  );
}
