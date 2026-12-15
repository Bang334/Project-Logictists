import { Tag, Typography } from 'antd';
import { formatElapsedTime } from '../utils/optimizationJobProgress';

const { Text } = Typography;

export interface ConvergenceTelemetryProps {
  phase?: string | null;
  elapsedSec?: number;
  isSinglePass?: boolean;
  minExploreSec?: number;
  stagnantSec?: number;
  patienceSec?: number;
  activeRoutes?: number;
  cycle?: number;
  minCycles?: number;
  stagnantCycles?: number;
  patience?: number;
  restartCount?: number;
  maxRestarts?: number;
  bestOperatingCostVnd?: number | null;
  lowestOperatingCostVnd?: number | null;
  servedCount?: number;
  lastImprovedSecAgo?: number | null;
  hasVerifiedSolution?: boolean;
  stopReason?: string | null;
}

const PHASE_LABELS: Record<string, string> = {
  INITIALIZING: 'Đang khởi tạo đa luồng tìm kiếm',
  FINDING_FIRST_SOLUTION: 'Đang tìm phương án đủ đơn đầu tiên',
  EXPLORING: 'Đang khám phá 1 lượt liên tục',
  CONVERGING: 'Đang hội tụ & tối ưu chi phí',
  P1_CONSTRUCT: 'Pha 1 · Khởi tạo nghiệm',
  ALNS: 'Pha 2 · Tối ưu ALNS',
  DIVERSIFYING: 'Đang mở rộng tìm kiếm liên tục',
  CROSS_SEED_RECOMBINATION: 'Đang ghép chéo đa seed CP-SAT',
  POLISHING_3D: 'Đang tinh chỉnh & kiểm chứng 3D',
  DIVERSIFY_RESTART: 'Đang mở rộng tìm kiếm liên tục',
  COMPLETED: 'Đã hoàn tất hội tụ',
};

function formatCost(cost: number | null | undefined) {
  return cost != null && Number.isSafeInteger(cost) && cost >= 0
    ? `${cost.toLocaleString('vi-VN')} đ`
    : '—';
}

export function ConvergenceTelemetryBox({
  phase,
  elapsedSec = 0,
  isSinglePass = false,
  minExploreSec = 0,
  stagnantSec = 0,
  patienceSec = 0,
  activeRoutes = 0,
  cycle = 0,
  minCycles = 1,
  stagnantCycles = 0,
  patience = 3,
  restartCount = 0,
  maxRestarts = 0,
  bestOperatingCostVnd,
  lowestOperatingCostVnd,
  servedCount = 0,
  lastImprovedSecAgo,
  hasVerifiedSolution = false,
  stopReason,
}: ConvergenceTelemetryProps) {
  const singlePassMode = Boolean(isSinglePass || patienceSec > 0 || minExploreSec > 0);
  const finished = phase === 'COMPLETED' || Boolean(stopReason);
  // A search estimate is not the final cost of the validated plan.
  const cost = finished
    ? (hasVerifiedSolution ? bestOperatingCostVnd : null)
    : lowestOperatingCostVnd ?? bestOperatingCostVnd;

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
        <Tag color={hasVerifiedSolution ? 'green' : 'gold'}>
          {hasVerifiedSolution ? 'Đã có nghiệm hợp lệ để dừng' : 'Chưa có nghiệm hợp lệ'}
        </Tag>
        {phase && <Tag color="geekblue">{PHASE_LABELS[phase] ?? phase}</Tag>}
        {singlePassMode ? (
          <>
            {(minExploreSec > 0 || elapsedSec > 0) && (
              <Tag>
                Đã tìm {formatElapsedTime(elapsedSec)}
                {minExploreSec > 0 && ` (tối thiểu ${formatElapsedTime(minExploreSec)})`}
              </Tag>
            )}
            {patienceSec > 0 && (
              <Tag color={stagnantSec >= Math.max(1, patienceSec * 0.75) ? 'orange' : 'blue'}>
                Đứng yên {Math.floor(stagnantSec)}/{Math.round(patienceSec)}s
              </Tag>
            )}
            {activeRoutes > 0 && <Tag>{activeRoutes} chuyến</Tag>}
          </>
        ) : (
          <>
            <Tag>
              Vòng {cycle} (tối thiểu {minCycles})
            </Tag>
            <Tag color={stagnantCycles >= Math.max(1, patience - 1) ? 'orange' : 'blue'}>
              Trì trệ {stagnantCycles}/{patience}
            </Tag>
            {maxRestarts > 0 && (
              <Tag>
                Khởi động lại {restartCount}/{maxRestarts}
              </Tag>
            )}
          </>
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
            {lastImprovedSecAgo != null ? `${formatElapsedTime(lastImprovedSecAgo)} trước` : '—'}
          </Text>
        </Text>
      </div>
    </div>
  );
}
