import { CheckOutlined, ClockCircleOutlined, StopOutlined, SyncOutlined } from '@ant-design/icons';
import { Button, Progress, Tag } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import type { DemoRunProgressUI } from '../types';
import { formatElapsedTime } from '../utils/optimizationJobProgress';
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
  fallbackSearchBudgetSec?: number;
  fallbackMaxTimeSec?: number;
  ordersCount?: number;
  vehiclesCount?: number;
  isCanceling?: boolean;
  pollFailed?: boolean;
  onCancel?: () => void;
}

export default function DemoOptimizationProgressCard({
  caseName,
  progress,
  fallbackSearchBudgetSec = 126,
  fallbackMaxTimeSec = 200,
  ordersCount,
  vehiclesCount,
  isCanceling = false,
  pollFailed = false,
  onCancel,
}: DemoOptimizationProgressCardProps) {
  const [startedAtMs] = useState(() => Date.now());
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const localElapsedSec = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  const elapsedSec = Math.max(localElapsedSec, progress?.elapsed_sec ?? 0);
  const searchBudgetSec = progress?.search_budget_sec ?? fallbackSearchBudgetSec;
  const maxTimeSec = Math.max(searchBudgetSec, progress?.max_time_sec ?? fallbackMaxTimeSec);
  const displayOrders = progress?.order_count ?? ordersCount;
  const displayVehicles = progress?.vehicle_count ?? vehiclesCount;

  const computed = useMemo(() => {
    if (isCanceling) {
      return {
        stepIndex: progress?.step_index ?? 1,
        percent: progress?.progress_percent ?? 50,
        title: 'Đang dừng lượt tối ưu demo theo yêu cầu…',
        detail: 'Đang thu hồi luồng giải trên máy chủ tối ưu.',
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
    const percent =
      elapsedSec <= searchBudgetSec
        ? 14 + Math.round(60 * searchRatio)
        : 74 + Math.round(14 * Math.min(1, (elapsedSec - searchBudgetSec) / Math.max(1, maxTimeSec - searchBudgetSec)));

    return {
      stepIndex: elapsedSec <= searchBudgetSec ? 1 : 2,
      percent: Math.min(92, percent),
      title: `Bước 2/4 · Đang tối ưu lộ trình Hybrid ALNS & xếp chồng 3D`,
      detail: `Đang giải kịch bản "${caseName}" trên đa luồng seed & kiểm tra hình học 3D (ngân sách tìm kiếm ~${searchBudgetSec}s / trần ${maxTimeSec}s)…`,
    };
  }, [
    caseName,
    elapsedSec,
    isCanceling,
    maxTimeSec,
    pollFailed,
    progress,
    searchBudgetSec,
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
            Tìm kiếm ~{searchBudgetSec}s · Trần {maxTimeSec}s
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

      {onCancel && (
        <div className="demo-live-progress__actions">
          <Button
            size="small"
            danger
            icon={<StopOutlined />}
            loading={isCanceling}
            disabled={isCanceling}
            onClick={onCancel}
          >
            Dừng tối ưu Demo
          </Button>
        </div>
      )}
    </div>
  );
}
