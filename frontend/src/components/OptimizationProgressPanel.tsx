import { CheckOutlined, PauseCircleOutlined, StopOutlined, SyncOutlined } from '@ant-design/icons';
import { Button, Progress, Tooltip } from 'antd';
import type { ReactNode } from 'react';
import './DemoProgressCard.css';

interface ProgressPanelProps {
  title: string;
  detail?: string;
  step: number;
  steps?: string[];
  context?: ReactNode;
  percent?: number;
  stale?: boolean;
  verified: boolean;
  stopping: boolean;
  canceling: boolean;
  onStop?: () => void;
  onCancel?: () => void;
  cancelLabel?: string;
  demo?: boolean;
  children?: ReactNode;
}

const phases = ['Chuẩn bị', 'Dựng phương án', 'Cải thiện', 'Hoàn tất'];

export function OptimizationProgressPanel({
  title, detail, step, steps = phases, context, percent, stale, verified,
  stopping, canceling, onStop, onCancel, cancelLabel = 'Hủy tối ưu', demo, children,
}: ProgressPanelProps) {
  return (
    <section className="run-panel" aria-label="Tiến độ tối ưu">
      <header className="run-panel__head">
        <div className="run-panel__intro">
          <span className="run-panel__icon"><SyncOutlined spin={!stale} aria-hidden="true" /></span>
          <div>
            <strong role="status">{title}</strong>
            {detail && <p>{detail}</p>}
          </div>
        </div>
        {(onStop || onCancel) && (
          <div className="run-panel__actions">
            {onStop && (
              <Tooltip title={stale ? 'Chờ cập nhật lại tiến độ' : !verified ? 'Chờ phương án đã kiểm chứng' : undefined}>
                <span>
                  <Button type="primary" icon={<PauseCircleOutlined aria-hidden="true" />}
                    disabled={!verified || stale || stopping || canceling} loading={stopping} onClick={onStop}>
                    {stopping ? 'Đang chốt phương án…' : demo ? 'Dừng & lấy phương án tốt nhất' : 'Dừng và lấy phương án'}
                  </Button>
                </span>
              </Tooltip>
            )}
            {onCancel && (
              <Button danger icon={<StopOutlined aria-hidden="true" />} loading={canceling}
                disabled={canceling} onClick={onCancel}>{cancelLabel}</Button>
            )}
          </div>
        )}
      </header>
      <ol className="run-panel__steps" aria-label={demo ? 'Các bước tiến trình tối ưu demo' : 'Các bước tiến trình tối ưu'}>
        {steps.map((label, i) => (
          <li key={label} className={i < step ? 'is-done' : i === step ? 'is-active' : 'is-pending'}
            aria-current={i === step ? 'step' : undefined}>
            <span aria-hidden="true">{i < step ? <CheckOutlined /> : i + 1}</span>{label}
          </li>
        ))}
      </ol>
      {percent != null && <Progress percent={percent} strokeColor="#0f5593" size="small" />}
      {children}
      {context && <div className="run-panel__context">{context}</div>}
    </section>
  );
}
