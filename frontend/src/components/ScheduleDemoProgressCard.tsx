import { CheckOutlined, ClockCircleOutlined, StopOutlined, SyncOutlined } from '@ant-design/icons';
import { Button, Progress, Tag } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import type { ScheduleDemoProgress } from '../types/scheduleDemo';
import { formatElapsedTime } from '../utils/optimizationJobProgress';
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
  fallbackSearchBudgetSec?: number;
  fallbackMaxTimeSec?: number;
  totalOrderCount?: number;
  isCanceling?: boolean;
  pollFailed?: boolean;
  onCancel?: () => void;
}

export default function ScheduleDemoProgressCard({
  mode,
  day,
  progress,
  fallbackSearchBudgetSec = 126,
  fallbackMaxTimeSec = 200,
  totalOrderCount,
  isCanceling = false,
  pollFailed = false,
  onCancel,
}: ScheduleDemoProgressCardProps) {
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

  const computed = useMemo(() => {
    if (isCanceling) {
      return {
        stepIndex: progress?.step_index ?? 1,
        percent: progress?.progress_percent ?? 50,
        title: 'Đang dừng lượt tối ưu theo yêu cầu…',
        detail: 'Đang thu hồi luồng giải trên máy chủ tối ưu.',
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
    const percent =
      elapsedSec <= searchBudgetSec
        ? 14 + Math.round(62 * searchRatio)
        : 76 + Math.round(14 * Math.min(1, (elapsedSec - searchBudgetSec) / Math.max(1, maxTimeSec - searchBudgetSec)));

    return {
      stepIndex: elapsedSec <= searchBudgetSec ? 1 : 2,
      percent: Math.min(95, percent),
      title:
        mode === 'initial'
          ? `Bước 2/4 · Đang tối ưu ${totalOrderCount ? `${totalOrderCount} đơn` : 'các đơn'} và kiểm tra xếp dỡ 3D`
          : `Bước 2/4 · Đang chuẩn bị lịch điều phối cuốn chiếu Ngày ${day}`,
      detail: `Đang chạy Hybrid ALNS đa luồng seed & kiểm tra hình học 3D (ngân sách tìm kiếm ~${searchBudgetSec}s / trần ${maxTimeSec}s)…`,
    };
  }, [
    day,
    elapsedSec,
    isCanceling,
    maxTimeSec,
    mode,
    pollFailed,
    progress,
    searchBudgetSec,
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
            Tìm kiếm ~{searchBudgetSec}s · Trần {maxTimeSec}s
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

      {onCancel && (
        <div className="demo-live-progress__actions">
          <Button size="small" danger icon={<StopOutlined />} onClick={onCancel} disabled={isCanceling}>
            Dừng tính lịch ngày {day}
          </Button>
        </div>
      )}
    </div>
  );
}
