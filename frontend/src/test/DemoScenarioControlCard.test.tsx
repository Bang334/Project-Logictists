import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DemoScenarioControlCard } from '../components/DemoScenarioControlCard';
import { demoCases, demoScenarios } from '../demoScenarios';
import type { DemoCaseSummaryUI } from '../types';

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

const mockCases: DemoCaseSummaryUI[] = [
  {
    id: 'novel_1_mekong_hub_spoke',
    filename: 'novel_1_mekong_hub_spoke.json',
    name: 'Mê Kông 2 chiều (Star Topology)',
    category: 'NOVEL',
    category_name: 'Novel Nâng Cao',
    description: 'Tuyến mạng hình sao ĐBSCL',
    orders_count: 15,
    vehicles_count: 8,
    drivers_count: 8,
    total_weight_kg: 5000,
    total_volume_cbm: 12.5,
    suggested_time_limit_sec: 6.0,
  },
  {
    id: 'scenario_1_multi_item',
    filename: 'scenario_1_multi_item.json',
    name: 'Đa kiện hàng hóa',
    category: 'SCENARIO',
    category_name: 'Bài Toán Vận Tải Đặc Thù',
    description: 'Mỗi đơn nhiều kiện',
    orders_count: 10,
    vehicles_count: 6,
    drivers_count: 6,
    total_weight_kg: 3500,
    total_volume_cbm: 8.2,
    suggested_time_limit_sec: 5.0,
  },
];

describe('DemoScenarioControlCard', () => {
  it('hiển thị đúng tiêu đề, tóm tắt kịch bản và kích hoạt nút Chạy tối ưu Demo', () => {
    const handleRun = vi.fn();
    const handleSelect = vi.fn();

    render(
      <DemoScenarioControlCard
        cases={mockCases}
        loadingCases={false}
        selectedCaseId="novel_1_mekong_hub_spoke"
        onSelectCaseId={handleSelect}
        running={false}
        onRunDemo={handleRun}
        onClearDemo={vi.fn()}
        hasResult={false}
        isCustomUpload={false}
        onToggleCustomUpload={vi.fn()}
        onCustomJsonLoaded={vi.fn()}
      />,
    );

    expect(screen.getByText(/Thử Nghiệm Demo Kịch Bản Mẫu/)).toBeInTheDocument();
    expect(screen.getByText('Mê Kông 2 chiều (Star Topology)')).toBeInTheDocument();
    expect(screen.getByText('Tuyến mạng hình sao ĐBSCL')).toBeInTheDocument();
    expect(screen.getByText('15')).toBeInTheDocument();
    expect(screen.getByText('12,5 m³')).toBeInTheDocument();
    expect(screen.queryByText(/NGÂN SÁCH TÌM KIẾM/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Cho phép xếp chồng demo')).not.toBeInTheDocument();

    const runBtn = screen.getByRole('button', { name: /Chạy tối ưu Demo/i });
    expect(runBtn).toBeInTheDocument();
    fireEvent.click(runBtn);
    expect(handleRun).toHaveBeenCalledTimes(1);
  }, 15000);

  it('hiển thị thông báo khi có kết quả tối ưu demo', () => {
    render(
      <DemoScenarioControlCard
        cases={mockCases.map(c => ({ ...c, supports_stacking: c.id === 'novel_1_mekong_hub_spoke' }))}
        loadingCases={false}
        selectedCaseId="novel_1_mekong_hub_spoke"
        onSelectCaseId={vi.fn()}
        running={false}
        onRunDemo={vi.fn()}
        onClearDemo={vi.fn()}
        hasResult={true}
        transferComparison={{ directCostVnd: 51_000_000, selectedCostVnd: 46_000_000, handoffCount: 2, transferredPackageCount: 3 }}
        isCustomUpload={false}
        onToggleCustomUpload={vi.fn()}
        onCustomJsonLoaded={vi.fn()}
      />,
    );

    expect(
      screen.getByText('Đang hiển thị kết quả từ Chế độ Demo (Benchmark)'),
    ).toBeInTheDocument();
    expect(screen.getByText('So sánh giao thẳng và trung chuyển')).toBeInTheDocument();
    expect(screen.getByText(/2 đơn chuyển kho · 3 kiện/)).toBeInTheDocument();
  });

  it('hiển thị nút chạy và tên tệp khi tải JSON tùy chỉnh', () => {
    const handleRun = vi.fn();
    render(
      <DemoScenarioControlCard
        cases={mockCases}
        loadingCases={false}
        selectedCaseId="novel_1_mekong_hub_spoke"
        onSelectCaseId={vi.fn()}
        running={false}
        onRunDemo={handleRun}
        onClearDemo={vi.fn()}
        hasResult={false}
        isCustomUpload={true}
        onToggleCustomUpload={vi.fn()}
        customFileName="custom-demo.json"
        onCustomJsonLoaded={vi.fn()}
      />,
    );

    expect(screen.getByText(/custom-demo\.json/)).toBeInTheDocument();
    expect(screen.queryByText(/NGÂN SÁCH TÌM KIẾM/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Chạy tối ưu Demo/i }));
    expect(handleRun).toHaveBeenCalledTimes(1);
  }, 15000);

  it('nạp đúng 4 kịch bản Demo tinh gọn không khung giờ hẹn và chọn được kịch bản trung chuyển', async () => {
    expect(demoCases).toHaveLength(4);
    expect(demoCases.map((c) => c.id)).toEqual([
      'demo_3d_danang_complex',
      'demo_fleet_reuse_and_split',
      'demo_interprovincial_north_central',
      'transfer_workshop_60',
    ]);
    const [scenario, , , transfer] = demoCases;
    expect(scenario.id).toBe('demo_3d_danang_complex');
    expect(scenario.supports_stacking).toBe(true);
    expect(scenario.vehicles_count).toBe(1);
    expect(scenario.drivers_count).toBe(1);
    expect(scenario.total_weight_kg).toBeGreaterThan(10_000 * 0.8);
    expect(scenario.total_volume_cbm).toBeGreaterThan(28.8 * 0.8);
    expect(demoScenarios[0].request.demo_stacking).toBeTruthy();

    for (const demo of demoScenarios.filter((d) => !d.useServerCatalog)) {
      for (const order of demo.request.orders) {
        expect(order.pickup_window_start_sec).toBeUndefined();
        expect(order.pickup_window_end_sec).toBeUndefined();
        expect(order.delivery_window_start_sec).toBeUndefined();
        expect(order.delivery_window_end_sec).toBeUndefined();
      }
    }

    expect(transfer).toMatchObject({
      id: 'transfer_workshop_60',
      name: 'Trung chuyển 2 chặng qua kho Hub',
      orders_count: 60,
      vehicles_count: 12,
    });
    expect(demoScenarios[3].useServerCatalog).toBe(true);
    const select = vi.fn();
    render(
      <DemoScenarioControlCard
        cases={demoCases}
        loadingCases={false}
        selectedCaseId={scenario.id}
        onSelectCaseId={select}
        running={false}
        onRunDemo={vi.fn()}
        onClearDemo={vi.fn()}
        hasResult={false}
        isCustomUpload={false}
        onToggleCustomUpload={vi.fn()}
        onCustomJsonLoaded={vi.fn()}
      />,
    );
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Chọn kịch bản benchmark' }));
    const option = await screen.findByTitle('Trung chuyển 2 chặng qua kho Hub (60 đơn · 12 xe)');
    fireEvent.click(option);
    expect(select).toHaveBeenCalledWith(transfer.id);
  });
});
