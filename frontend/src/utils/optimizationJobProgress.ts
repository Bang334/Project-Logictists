import type { AutomaticOptimizationResponseUI, OptimizationJobProgressUI, OptimizationJobStatusUI } from '../types';

export const formatElapsedTime = (totalSeconds: number) => {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return minutes > 0 ? `${minutes} phút ${seconds} giây` : `${seconds} giây`;
};

export function isFinalizingSearch(phase?: string | null) {
  return phase === 'POLISHING_3D' || phase === 'CROSS_SEED_RECOMBINATION' || phase === 'FINALIZING';
}

export function buildOptimizationProgressView({
  status, progress,
}: {
  status: OptimizationJobStatusUI;
  progress: OptimizationJobProgressUI | null;
}) {
  const phase = progress?.details.phase;
  let step = 0;
  let title = 'Đang chuẩn bị dữ liệu';
  switch (progress?.stage) {
    case 'BUILDING_MATRIX':
      title = 'Đang tính quãng đường và thời gian di chuyển';
      break;
    case 'SEARCHING_SOLUTIONS':
      step = 1;
      title = 'Đang xây dựng phương án';
      if (phase === 'CONSTRUCTION_HANDOFF') {
        title = 'Đang hoàn tất ghép chuyến để chuyển sang tối ưu';
      } else if (isFinalizingSearch(phase) || phase === 'COMPLETED') {
        step = 3;
        title = phase === 'POLISHING_3D' ? 'Đang kiểm chứng xếp dỡ 3D' : 'Đang hoàn thiện phương án';
      } else if (phase === 'ALNS' || phase === 'CONVERGING' || phase === 'EXPLORING') {
        step = 2;
        title = 'Đang cải thiện phương án';
      }
      break;
    case 'BUILDING_ROUTE_GEOMETRY':
      step = 3;
      title = 'Đang dựng lộ trình';
      break;
    case 'SAVING_RESULTS':
      step = 3;
      title = 'Đang lưu kết quả';
      break;
    case 'COMPLETED':
      step = 3;
      title = 'Đã lưu kết quả';
      break;
  }
  if (status === 'PENDING') title = 'Đang chờ xử lý';
  if (status === 'RETRYING') title = 'Đang chờ chạy lại sau lỗi tạm thời';
  if (status === 'STOP_REQUESTED' || progress?.details.stopRequested) title = 'Đang chốt phương án để lưu';
  if (status === 'CANCEL_REQUESTED') title = 'Đang hủy tối ưu';
  return { step, title };
}

export function canUseOptimizationSnapshot(
  current: AutomaticOptimizationResponseUI,
  incoming: AutomaticOptimizationResponseUI,
): boolean {
  if (current.id !== incoming.id || incoming.attemptCount < current.attemptCount) return false;
  if (current.status === 'APPLIED' && incoming.status !== 'APPLIED') return false;
  if (Date.parse(incoming.updatedAt) < Date.parse(current.updatedAt)) return false;
  if (incoming.attemptCount > current.attemptCount) return true;
  if (current.status === 'CANCEL_REQUESTED' &&
    (incoming.status === 'PENDING' || incoming.status === 'RUNNING' ||
      incoming.status === 'STOP_REQUESTED' || incoming.status === 'RETRYING')) {
    return false;
  }
  if (current.status === 'STOP_REQUESTED' && incoming.status === 'RUNNING') return false;
  if (current.status === 'RETRYING' && incoming.status === 'RUNNING') return false;
  const before = Date.parse(current.progress?.updatedAt ?? '');
  const after = Date.parse(incoming.progress?.updatedAt ?? '');
  return !Number.isFinite(before) || !Number.isFinite(after) || after >= before;
}
