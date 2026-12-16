import {
  OptimizationJobProgressUI,
  OptimizationJobStatusUI,
} from '../types';

type ProgressInput = {
  status: OptimizationJobStatusUI;
  progress: OptimizationJobProgressUI | null;
  elapsedSeconds?: number;
  stageElapsedSeconds?: number;
  searchBudgetSeconds?: number | null;
};

export type OptimizationProgressView = {
  currentStep: number;
  percent: number;
  title: string;
  message: string;
  searchBudgetSeconds?: number;
  maxSolverSeconds?: number;
  stopMode?: 'CONVERGENCE' | 'FIXED_CEILING';
  safetyLimitSeconds?: number;
  isConvergence?: boolean;
};

const metricSummary = (details: OptimizationJobProgressUI['details']) => {
  const parts: string[] = [];
  if (details.orderCount !== undefined) parts.push(`${details.orderCount} đơn`);
  if (details.packageCount !== undefined) parts.push(`${details.packageCount} kiện`);
  if (details.physicalVehicleCount !== undefined) {
    parts.push(`${details.physicalVehicleCount} xe`);
  }
  if (details.driverCount !== undefined) parts.push(`${details.driverCount} tài xế`);
  if (details.serviceSlotCount !== undefined) {
    parts.push(`${details.serviceSlotCount} khung xe-ngày`);
  }
  return parts.join(' · ');
};

export const formatElapsedTime = (totalSeconds: number) => {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return minutes > 0 ? `${minutes} phút ${seconds} giây` : `${seconds} giây`;
};

const computeStagePercent = ({
  stage,
  elapsedSeconds,
  stageElapsedSeconds,
  searchBudgetSeconds,
  maxSolverSeconds,
  stopMode,
  hasVerifiedSolution,
}: {
  stage: OptimizationJobProgressUI['stage'] | undefined;
  elapsedSeconds: number;
  stageElapsedSeconds: number;
  searchBudgetSeconds?: number;
  maxSolverSeconds?: number;
  stopMode?: 'CONVERGENCE' | 'FIXED_CEILING';
  hasVerifiedSolution?: boolean;
}): number => {
  const safeElapsed = Math.max(0, elapsedSeconds);
  const safeStageElapsed = Math.max(0, stageElapsedSeconds);

  switch (stage) {
    case 'BUILDING_MATRIX':
      return Math.min(24, 14 + Math.round(10 * Math.min(1, safeStageElapsed / 15)));
    case 'SEARCHING_SOLUTIONS': {
      if (stopMode === 'CONVERGENCE') {
        return hasVerifiedSolution
          ? 64
          : Math.min(42, 26 + Math.round(16 * Math.min(1, safeStageElapsed / 20)));
      }
      const effectiveSearch = Math.max(
        5,
        searchBudgetSeconds ?? (maxSolverSeconds ? Math.round(maxSolverSeconds * 0.65) : 60),
      );
      const effectiveMax = Math.max(effectiveSearch + 10, maxSolverSeconds ?? effectiveSearch + 40);
      if (safeStageElapsed <= effectiveSearch) {
        return 26 + Math.round(52 * Math.min(1, safeStageElapsed / effectiveSearch));
      }
      const tailRatio = Math.min(
        1,
        (safeStageElapsed - effectiveSearch) / Math.max(1, effectiveMax - effectiveSearch),
      );
      return Math.min(86, 78 + Math.round(8 * tailRatio));
    }
    case 'BUILDING_ROUTE_GEOMETRY':
      return Math.min(93, 88 + Math.round(5 * Math.min(1, safeStageElapsed / 10)));
    case 'SAVING_RESULTS':
      return 96;
    case 'COMPLETED':
      return 100;
    case 'LOADING_INPUT':
    case 'QUEUED':
    default:
      return Math.min(12, 6 + Math.min(6, Math.floor(safeElapsed * 2)));
  }
};

export const buildOptimizationProgressView = ({
  status,
  progress,
  elapsedSeconds = 0,
  stageElapsedSeconds,
  searchBudgetSeconds: jobSearchBudgetSeconds,
}: ProgressInput): OptimizationProgressView => {
  const details = progress?.details ?? {};
  const resolvedSearchBudget =
    details.searchBudgetSeconds ??
    (typeof jobSearchBudgetSeconds === 'number' && jobSearchBudgetSeconds > 0
      ? jobSearchBudgetSeconds
      : undefined);
  const resolvedMaxSolver = details.maxSolverSeconds;
  const resolvedSafetyLimit = details.safetyLimitSeconds ?? details.maxSolverSeconds;
  const stopMode =
    details.stopMode ?? (details.cycle !== undefined ? 'CONVERGENCE' : 'FIXED_CEILING');
  const isConvergence = stopMode === 'CONVERGENCE';
  const effectiveStageElapsed = stageElapsedSeconds ?? elapsedSeconds;
  const isAlnsPhase = details.phase === 'ALNS' || details.phase === 'CONVERGING' ||
    details.phase === 'CROSS_SEED_RECOMBINATION' || details.phase === 'POLISHING_3D' ||
    details.phase === 'COMPLETED';
  const searchStep = isAlnsPhase ? 3 : 2;

  if (status === 'PENDING') {
    return {
      currentStep: 0,
      percent: 3,
      title: 'Đang chờ worker tiếp nhận',
      message: 'Job đã được lưu bền vững và đang chờ đến lượt xử lý.',
      searchBudgetSeconds: resolvedSearchBudget,
      maxSolverSeconds: resolvedMaxSolver,
      stopMode,
      safetyLimitSeconds: resolvedSafetyLimit,
      isConvergence,
    };
  }
  if (status === 'RETRYING') {
    return {
      currentStep: 0,
      percent: 5,
      title: 'Đang chờ thử lại an toàn',
      message: 'Lần chạy trước gặp lỗi tạm thời; hệ thống sẽ thử lại có giới hạn.',
      searchBudgetSeconds: resolvedSearchBudget,
      maxSolverSeconds: resolvedMaxSolver,
      stopMode,
      safetyLimitSeconds: resolvedSafetyLimit,
      isConvergence,
    };
  }
  if (status === 'CANCEL_REQUESTED') {
    const cancelPct = computeStagePercent({
      stage: progress?.stage,
      elapsedSeconds,
      stageElapsedSeconds: effectiveStageElapsed,
      searchBudgetSeconds: resolvedSearchBudget,
      maxSolverSeconds: resolvedMaxSolver,
      stopMode,
      hasVerifiedSolution: details.hasVerifiedSolution,
    });
    return {
      currentStep: 0,
      percent: Math.min(95, cancelPct),
      title: 'Đang yêu cầu dừng job',
      message: 'Kết quả đến sau yêu cầu hủy sẽ không được ghi nhận.',
      searchBudgetSeconds: resolvedSearchBudget,
      maxSolverSeconds: resolvedMaxSolver,
      stopMode,
      safetyLimitSeconds: resolvedSafetyLimit,
      isConvergence,
    };
  }
  if (status === 'STOP_REQUESTED' || details.stopRequested) {
    return {
      currentStep: progress?.stage === 'SAVING_RESULTS' ? 5
        : progress?.stage === 'BUILDING_ROUTE_GEOMETRY' ? 4 : searchStep,
      percent: 82,
      title: 'Đang dừng tìm kiếm và lấy phương án tốt nhất',
      message: 'Đang hoàn tất kiểm chứng & chốt phương án tốt nhất đang giữ.',
      searchBudgetSeconds: resolvedSearchBudget,
      maxSolverSeconds: resolvedMaxSolver,
      stopMode,
      safetyLimitSeconds: resolvedSafetyLimit,
      isConvergence,
    };
  }

  const metrics = metricSummary(details);
  const provider =
    details.routingProvider === 'VALHALLA'
      ? 'Valhalla'
      : details.routingProvider === 'MAPBOX'
        ? 'Mapbox'
        : 'dịch vụ tính đường';
  const budget = isConvergence && isFinalizingSearch(details.phase)
    ? ' Đồng hồ hội tụ đã dừng. Chi phí vẫn có thể giảm khi hoàn thiện phương án.'
    : isConvergence
    ? details.isSinglePass || (details.patienceSec ?? 0) > 0
      ? ` ${details.phase === 'P1_CONSTRUCT' ? 'Khởi tạo nghiệm' : details.phase === 'ALNS' ? 'Tối ưu ALNS' : 'Tìm kiếm hội tụ'} · Đứng yên ${Math.floor(details.stagnantSec ?? 0)}/${Math.round(details.patienceSec ?? 0)} giây.`
      : details.cycle
        ? ''
        : ' Hội tụ 1 lượt liên tục.'
    : details.maxSolverSeconds === undefined
      ? ''
      : details.searchBudgetSeconds === undefined
        ? ` Ngân sách tự động, trần ${details.maxSolverSeconds} giây.`
        : ` Tìm kiếm ${details.searchBudgetSeconds} giây, trần ${details.maxSolverSeconds} giây.`;

  const percent = computeStagePercent({
    stage: progress?.stage,
    elapsedSeconds,
    stageElapsedSeconds: effectiveStageElapsed,
    searchBudgetSeconds: resolvedSearchBudget,
    maxSolverSeconds: resolvedMaxSolver,
    stopMode,
    hasVerifiedSolution: details.hasVerifiedSolution,
  });

  switch (progress?.stage) {
    case 'BUILDING_MATRIX':
      return {
        currentStep: 1,
        percent,
        title: 'Đang dựng ma trận đường bộ',
        message: `${metrics || 'Dữ liệu đầu vào đã sẵn sàng'} · đang lấy quãng đường và thời gian từ ${provider}.`,
        searchBudgetSeconds: resolvedSearchBudget,
        maxSolverSeconds: resolvedMaxSolver,
        stopMode,
        safetyLimitSeconds: resolvedSafetyLimit,
        isConvergence,
      };
    case 'SEARCHING_SOLUTIONS':
      return {
        currentStep: searchStep,
        percent: details.phase === 'P1_CONSTRUCT' ? Math.min(46, percent)
          : isAlnsPhase ? Math.max(48, percent) : percent,
        title: isAlnsPhase ? 'Đang tối ưu ALNS'
          : details.phase === 'P1_CONSTRUCT' ? 'Đang tạo nghiệm khởi đầu'
          : 'Đang tìm và so sánh phương án',
        message: `${metrics || 'Snapshot đã được khóa'} · đang đánh giá cách chia ca, ghép chuyến và thứ tự lấy–giao.${budget}`,
        searchBudgetSeconds: resolvedSearchBudget,
        maxSolverSeconds: resolvedMaxSolver,
        stopMode,
        safetyLimitSeconds: resolvedSafetyLimit,
        isConvergence,
      };
    case 'BUILDING_ROUTE_GEOMETRY':
      return {
        currentStep: 4,
        percent,
        title: 'Đang hoàn thiện lộ trình ứng viên',
        message: `${details.candidateCount ?? 0} phương án đã qua solver · đang dựng đường đi từ ${provider} cho từng tuyến.`,
        searchBudgetSeconds: resolvedSearchBudget,
        maxSolverSeconds: resolvedMaxSolver,
      };
    case 'SAVING_RESULTS':
      return {
        currentStep: 5,
        percent,
        title: 'Đang kiểm tra và lưu kết quả',
        message: 'Đang ghi các phương án đã xếp hạng để có thể tải lại và so sánh.',
        searchBudgetSeconds: resolvedSearchBudget,
        maxSolverSeconds: resolvedMaxSolver,
      };
    case 'COMPLETED':
      return {
        currentStep: 5,
        percent: 100,
        title: 'Đã hoàn tất tối ưu',
        message: 'Kết quả đã được lưu và sẵn sàng để kiểm tra.',
        searchBudgetSeconds: resolvedSearchBudget,
        maxSolverSeconds: resolvedMaxSolver,
      };
    case 'LOADING_INPUT':
    case 'QUEUED':
    default:
      return {
        currentStep: 0,
        percent,
        title: 'Đang đọc dữ liệu điều phối',
        message: 'Đang kiểm tra đơn, kiện, xe, tài xế và cửa sổ thời gian mới nhất.',
        searchBudgetSeconds: resolvedSearchBudget,
        maxSolverSeconds: resolvedMaxSolver,
      };
  }
};
export function isFinalizingSearch(phase?: string | null) {
  return phase === 'POLISHING_3D' || phase === 'CROSS_SEED_RECOMBINATION';
}
