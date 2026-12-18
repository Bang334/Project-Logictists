import {
  BankOutlined, BranchesOutlined, CalculatorOutlined, CarOutlined, ClockCircleOutlined, DashboardOutlined,
  DollarOutlined, FieldTimeOutlined, InboxOutlined, MoonOutlined, SwapOutlined,
  ThunderboltOutlined, WalletOutlined,
} from '@ant-design/icons';
import { Card, Table, Typography } from 'antd';
import type { FleetOptimizationResultUI, PlanningObjectiveBreakdownUI, RouteCostBreakdownUI } from '../types';
import { formatCurrency } from '../utils/format';
import './DispatchPlanCostTable.css';

type Props = {
  result: FleetOptimizationResultUI;
  objective: PlanningObjectiveBreakdownUI | null;
};

type CostRow = {
  label: string;
  amount: number | undefined;
  icon: typeof CalculatorOutlined;
  tone: string;
  summary?: "subtotal" | "total";
};

export function DispatchPlanCostTable({ result, objective }: Props) {
  const sumRouteCost = (field: keyof RouteCostBreakdownUI) => {
    const optional = field === 'split_fee_vnd' || field === 'transfer_fee_vnd';
    if (!result.routes.length || result.routes.some(route =>
      !route.cost || !(Number.isFinite(route.cost[field]) || (optional && route.cost[field] === undefined)))) {
      return undefined;
    }
    return result.routes.reduce((total, route) => total + (route.cost?.[field] ?? 0), 0);
  };
  const optimized = result.benchmarks?.or_tools;
  const salaryInRouteCost = sumRouteCost('driver_fixed_salary_allocation_vnd') ??
    (objective ? Math.max(0, objective.driver_calendar_salary_vnd - objective.driver_idle_salary_allocation_vnd) : undefined);
  const rows: CostRow[] = [
    { label: 'Nhiên liệu xăng dầu', icon: ThunderboltOutlined, tone: 'amber', amount: sumRouteCost('fuel_cost_vnd') ?? optimized?.fuel_cost_vnd },
    { label: 'Khấu hao & phí cố định xe', icon: CarOutlined, tone: 'blue', amount: sumRouteCost('vehicle_fixed_cost_vnd') ?? optimized?.vehicle_fixed_cost_vnd },
    { label: 'Lương chạy chuyến', icon: WalletOutlined, tone: 'violet', amount: sumRouteCost('driver_trip_pay_vnd') ??
      (optimized && salaryInRouteCost !== undefined ? Math.max(0, optimized.driver_cost_vnd - salaryInRouteCost) : undefined) },
    { label: 'Chi phí lưu hàng trên xe', icon: InboxOutlined, tone: 'teal', amount: sumRouteCost('cargo_holding_cost_vnd') ?? optimized?.cargo_holding_cost_vnd },
    { label: 'Phụ cấp qua đêm', icon: MoonOutlined, tone: 'violet', amount: sumRouteCost('overnight_allowance_vnd') },
    { label: 'Phạt lệch tải', icon: DashboardOutlined, tone: 'amber', amount: sumRouteCost('weight_balance_penalty_vnd') },
  ];
  const lateOrderCount = objective?.estimated_late_order_count;
  const lateOrderPrefix = lateOrderCount == null ? '' : `${lateOrderCount} đơn dự kiến trễ · `;
  const routeLatePenalty = sumRouteCost('late_delivery_penalty_vnd') ?? 0;
  for (const [field, label, icon] of [
    ['toll_cost_vnd', 'Phí đường bộ', CarOutlined],
    ['transfer_fee_vnd', 'Phí trung chuyển', SwapOutlined],
    ['split_fee_vnd', 'Phí tách đơn', BranchesOutlined],
    ['late_delivery_penalty_vnd', `${routeLatePenalty > 0 ? lateOrderPrefix : ''}Phạt giao trễ tính vào chuyến`, ClockCircleOutlined],
  ] as const) {
    const amount = sumRouteCost(field);
    if (amount) rows.push({ label, amount, icon, tone: 'blue' });
  }

  if (objective && salaryInRouteCost !== undefined) {
    rows.push({
      label: 'Tổng chi phí vận hành trực tiếp các chuyến',
      amount: Math.max(0, result.total_cost_vnd - Math.min(salaryInRouteCost, objective.driver_calendar_salary_vnd)),
      icon: CalculatorOutlined, tone: 'blue', summary: 'subtotal',
    });
  } else {
    rows.push({ label: 'Tổng chi phí chạy chuyến', amount: result.total_cost_vnd, icon: CalculatorOutlined, tone: 'teal', summary: 'total' });
  }
  if (objective) {
    rows.push({ label: `Lương cứng (${objective.planning_span_days} ngày)`, amount: objective.driver_calendar_salary_vnd, icon: BankOutlined, tone: 'violet' });
    const penalty = objective.operational_late_penalty_vnd;
    const count = lateOrderCount;
    const lateLabel = lateOrderPrefix;
    if (penalty > 0) {
      rows.push({
        label: 'Chi phí toàn đội trước phạt quy đổi',
        amount: objective.selection_score_vnd - penalty, icon: CalculatorOutlined, tone: 'blue', summary: 'subtotal',
      }, {
        label: `${lateLabel}Phạt trễ quy đổi (đã tính vào điểm xếp hạng)`,
        amount: penalty, icon: FieldTimeOutlined, tone: 'amber',
      });
    } else if (routeLatePenalty <= 0 && count != null && objective.estimated_late_penalty_vnd != null) {
      rows.push({
        label: `${lateLabel}Phạt quy đổi tham khảo (không cộng vào tổng)`,
        amount: objective.estimated_late_penalty_vnd, icon: FieldTimeOutlined, tone: 'amber',
      });
    } else if (!routeLatePenalty && result.rolling_dispatch) {
      rows.push({ label: 'Kết quả cũ chưa lưu thống kê trễ', amount: undefined, icon: FieldTimeOutlined, tone: 'amber' });
    }
    rows.push({ label: 'Tổng chi phí toàn đội (Điểm xếp hạng)', amount: objective.selection_score_vnd, icon: DollarOutlined, tone: 'teal', summary: 'total' });
  }

  return (
    <Card
      className="dispatch-plan-cost"
      title={<span className="dispatch-plan-cost__heading">
        <CalculatorOutlined aria-hidden="true" />
        Chi tiết chi phí phương án tốt nhất
      </span>}
    >
      {objective?.departure_day_work_sec != null && objective.departure_day_driver_count != null && (
        <Typography.Paragraph>
          <Typography.Text strong>
            Ngày đầu · {objective.departure_day_driver_count} tài xế · {Math.floor(objective.departure_day_work_sec / 3600)} giờ {Math.floor(objective.departure_day_work_sec % 3600 / 60)} phút
          </Typography.Text>
          <br />
          <Typography.Text type="secondary">Tổng thời gian lái và bốc dỡ của cả đội, đã loại giờ chờ và nghỉ.</Typography.Text>
        </Typography.Paragraph>
      )}
      {objective?.estimated_late_order_count != null && objective.departure_day_deliveries != null && (
        <Typography.Paragraph>Giao xong ngày đầu dự kiến {objective.departure_day_deliveries} đơn</Typography.Paragraph>
      )}
      <Table
        size="small"
        pagination={false}
        rowKey="label"
        dataSource={rows}
        rowClassName={row => row.summary ? `dispatch-plan-cost__${row.summary}` : ''}
        columns={[
          {
            title: 'Khoản mục chi phí',
            dataIndex: 'label',
            render: (label: string, { icon: Icon, tone, summary }: CostRow) => (
              <span className="dispatch-plan-cost__label">
                <span className={`dispatch-plan-cost__icon is-${tone}`} aria-hidden="true"><Icon /></span>
                <Typography.Text strong={Boolean(summary)}>{label}</Typography.Text>
              </span>
            ),
          },
          {
            title: 'Phương án #1',
            dataIndex: 'amount',
            align: 'right',
            render: (amount: number | undefined, row: CostRow) => (
              <Typography.Text strong={Boolean(row.summary)} className="dispatch-plan-cost__amount">
                {amount === undefined ? '—' : formatCurrency(amount)}
              </Typography.Text>
            ),
          },
        ]}
      />
    </Card>
  );
}
