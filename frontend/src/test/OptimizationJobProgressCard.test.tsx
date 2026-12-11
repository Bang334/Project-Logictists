import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { OptimizationJobProgressCard } from '../components/OptimizationJobProgressCard';
import type { AutomaticOptimizationResponseUI } from '../types';

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      media: '',
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
});

afterEach(cleanup);

function makeRunningJob(
  overrides: Partial<AutomaticOptimizationResponseUI> = {},
): AutomaticOptimizationResponseUI {
  return {
    id: 'c245c767-0000-4000-8000-000000000001',
    branchId: 'branch-1',
    status: 'RUNNING',
    schemaVersion: '2',
    planningEpochIso: '2026-12-11T08:00:00.000Z',
    scheduleMode: 'CURRENT_TIME',
    searchBudgetSeconds: 120,
    progress: {
      stage: 'LOADING_INPUT',
      updatedAt: '2026-12-11T09:00:00.000Z',
      details: {},
    },
    result: null,
    candidates: [],
    error: null,
    attemptCount: 1,
    startedAt: '2026-12-11T08:59:58.000Z',
    completedAt: null,
    createdAt: '2026-12-11T08:59:58.000Z',
    updatedAt: '2026-12-11T09:00:00.000Z',
    ...overrides,
  };
}

describe('OptimizationJobProgressCard', () => {
  it('hiển thị đủ 5 bước tiến trình với lớp 5 cột', () => {
    render(<OptimizationJobProgressCard job={makeRunningJob()} />);

    expect(screen.getByText(/Bước 1\/5 · Đang đọc dữ liệu điều phối/)).toBeInTheDocument();

    const stepList = screen.getByLabelText('Các bước tiến trình tối ưu');
    expect(stepList).toHaveClass('demo-live-steps', 'demo-live-steps--5');

    const items = Array.from(stepList.querySelectorAll('li'));
    expect(items).toHaveLength(5);
    expect(items.map((item) => item.textContent)).toEqual([
      '1Dữ liệu',
      '2Ma trận đường',
      '3Tìm phương án',
      '4Dựng lộ trình',
      '5Lưu kết quả',
    ]);
    expect(items[0]).toHaveClass('is-active');
    expect(items[4]).toHaveClass('is-pending');
  });

  it('cập nhật trạng thái đã xong và đang chạy đúng theo stage', () => {
    render(
      <OptimizationJobProgressCard
        job={makeRunningJob({
          progress: {
            stage: 'BUILDING_ROUTE_GEOMETRY',
            updatedAt: '2026-12-11T09:01:00.000Z',
            details: { candidateCount: 3, routingProvider: 'VALHALLA' },
          },
        })}
      />,
    );

    const stepList = screen.getByLabelText('Các bước tiến trình tối ưu');
    const items = Array.from(stepList.querySelectorAll('li'));
    expect(items[0]).toHaveClass('is-done');
    expect(items[1]).toHaveClass('is-done');
    expect(items[2]).toHaveClass('is-done');
    expect(items[3]).toHaveClass('is-active');
    expect(items[4]).toHaveClass('is-pending');
  });
});
