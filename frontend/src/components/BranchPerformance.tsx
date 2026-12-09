import { useState } from 'react';
import { ArrowLeftOutlined, ArrowRightOutlined, BankOutlined, InboxOutlined, WalletOutlined } from '@ant-design/icons';
import { Button, Select, Typography } from 'antd';
import { branchOrderStatusLabels, type BranchPerformance as PerformanceReport } from '../api/dashboard';
import { formatCurrencyAmount } from '../utils/format';

type Metrics = PerformanceReport['totals'];
type MoneyTotal = Metrics['finance']['budget'][number];

const financeLabels = {
  budget: { title: 'Dự toán tối ưu', note: 'Phiên bản hiện hành, theo ngày duyệt trong kỳ.', color: '#2563eb' },
  expenses: { title: 'Chi phí thực tế', note: 'Khoản chi đã duyệt, theo ngày phát sinh.', color: '#b45309' },
  receipts: { title: 'Tiền thực thu', note: 'Giao dịch hoàn tất đã phân bổ, theo ngày thanh toán.', color: '#087b65' },
};
const moneyKinds = ['budget', 'expenses', 'receipts'] as const;
const statusColors: Record<string, string> = {
  DRAFT: '#64748b', CONFIRMED: '#7c3aed', ASSIGNED: '#2563eb',
  IN_TRANSIT: '#0e7490', COMPLETED: '#087b65', CANCELLED: '#be3747',
};
const number = new Intl.NumberFormat('vi-VN');
const percent = new Intl.NumberFormat('vi-VN', { style: 'percent', maximumFractionDigits: 1 });

function Amounts({ rows }: { rows: MoneyTotal[] }) {
  return rows.length ? rows.map(row => <span key={row.currency}>{formatCurrencyAmount(row.amount, row.currency)}</span>) :
    <span className="dashboard-no-amount">Chưa có dữ liệu</span>;
}

function Bar({ ratio, color, centered = false }: { ratio: number; color: string; centered?: boolean }) {
  const size = Math.min(1, Math.abs(ratio)) * (centered ? 50 : 100);
  const start = centered ? 50 - (ratio < 0 ? size : 0) : 0;
  return <span className={`dashboard-bar${centered ? ' dashboard-bar--centered' : ''}`} aria-hidden="true">
    <span style={{ width: `${size}%`, left: `${start}%`, backgroundColor: color }} />
  </span>;
}

function StatusChart({ orders }: { orders: Metrics['orders'] }) {
  return <figure className="dashboard-panel" aria-labelledby="dashboard-order-chart">
    <figcaption>
      <h4 id="dashboard-order-chart">Đơn theo trạng thái</h4>
      <p>Trạng thái hiện tại của các đơn đặt trong kỳ.</p>
    </figcaption>
    {orders.total ? <ul className="dashboard-order-bars">{orders.byStatus.map(row => {
      const ratio = row.count / orders.total;
      const color = statusColors[row.status] ?? '#64748b';
      return <li key={row.status}>
        <div className="dashboard-bar-label">
          <span><i style={{ backgroundColor: color }} aria-hidden="true" />{branchOrderStatusLabels[row.status] ?? row.status}</span>
          <strong>{number.format(row.count)} <small>· {percent.format(ratio)}</small></strong>
        </div>
        <Bar ratio={ratio} color={color} />
      </li>;
    })}</ul> : <p className="dashboard-chart-empty">Chưa có đơn vận tải trong kỳ này.</p>}
  </figure>;
}

function FinanceChart({ finance }: { finance: Metrics['finance'] }) {
  const [preferredCurrency, setCurrency] = useState('VND');
  const currencies = [...new Set(moneyKinds.flatMap(kind => finance[kind].map(row => row.currency)))].sort();
  const currency = currencies.includes(preferredCurrency) ? preferredCurrency : currencies[0];
  const rows = moneyKinds.map(kind => ({
    ...financeLabels[kind], kind, total: finance[kind].find(row => row.currency === currency),
  }));
  // Chart lengths are relative. The labels continue to use the original decimal strings.
  const scale = Math.max(0, ...rows.map(row => Math.abs(Number(row.total?.amount ?? 0))));
  const centered = rows.some(row => Number(row.total?.amount ?? 0) < 0);
  return <figure className="dashboard-panel" aria-labelledby="dashboard-finance-chart">
    <figcaption className="dashboard-chart-heading">
      <div><h4 id="dashboard-finance-chart">Dự toán và thu chi</h4><p>So sánh các khoản trong kỳ theo cùng loại tiền.</p></div>
      {currencies.length > 1 && <Select aria-label="Loại tiền biểu đồ" size="small" value={currency} onChange={setCurrency}
        options={currencies.map(value => ({ value, label: value }))} />}
      {currencies.length === 1 && <span className="dashboard-currency">{currency}</span>}
    </figcaption>
    {currency ? <ul className="dashboard-finance-bars">{rows.map(row => <li key={row.kind}>
      <div className="dashboard-bar-label">
        <span><i style={{ backgroundColor: row.color }} aria-hidden="true" />{row.title}</span>
        <strong>{row.total ? formatCurrencyAmount(row.total.amount, currency) : 'Chưa có dữ liệu'}</strong>
      </div>
      {row.total && <Bar ratio={scale ? Number(row.total.amount) / scale : 0} color={row.color} centered={centered} />}
      <p>{row.note}</p>
    </li>)}</ul> : <p className="dashboard-chart-empty">Chưa có dự toán hoặc khoản thu chi phù hợp trong kỳ.</p>}
    <div className="dashboard-variance">
      <span>Chênh lệch chi phí và dự toán</span>
      {finance.variance.length ? finance.variance.map(row => <div key={row.currency}>
        <strong>{formatCurrencyAmount(row.amount, row.currency)}</strong>
        <small> · {number.format(row.records)} chuyến có đối chiếu</small>
      </div>) : <strong className="dashboard-no-amount">Chưa có dữ liệu</strong>}
      <small>Chi phí VND đã duyệt trừ dự toán trên các chuyến có cả hai số liệu trong kỳ.</small>
    </div>
  </figure>;
}

export default function BranchPerformance({ report, onOpenBranch, onBack }: {
  report: PerformanceReport;
  onOpenBranch?: (branchId: string) => void;
  onBack?: () => void;
}) {
  const branch = report.branches.find(row => row.id === report.branchId);
  const metrics = branch ?? report.totals;
  const completed = metrics.orders.byStatus.find(row => row.status === 'COMPLETED')?.count ?? 0;
  const financeTiles = [
    { kind: 'budget', icon: <BankOutlined aria-hidden="true" />, title: 'Dự toán tối ưu đã duyệt' },
    { kind: 'expenses', icon: <WalletOutlined aria-hidden="true" />, title: 'Chi phí thực tế đã duyệt' },
    { kind: 'receipts', icon: <BankOutlined aria-hidden="true" />, title: 'Tiền thực thu' },
  ] as const;

  return <section aria-label={branch ? 'Thống kê chi nhánh' : 'Tổng quan công ty'} className="dashboard-performance">
    <div className="dashboard-report-heading">
      <div>
        <Typography.Title level={3}>{branch?.name ?? 'Tổng quan công ty'}</Typography.Title>
        {!branch && <span>{number.format(report.branches.length)} chi nhánh đang hoạt động</span>}
      </div>
      {branch && onBack && <Button icon={<ArrowLeftOutlined />} onClick={onBack}>Về tổng quan công ty</Button>}
    </div>
    <dl className="dashboard-kpis">
      <div className="dashboard-kpi dashboard-kpi--orders">
        <dt><InboxOutlined aria-hidden="true" /> Đơn vận tải trong kỳ</dt>
        <dd>{number.format(metrics.orders.total)}<small>{number.format(completed)} đơn đã giao</small></dd>
      </div>
      {financeTiles.map(tile => <div key={tile.kind} className={`dashboard-kpi dashboard-kpi--${tile.kind}`}>
        <dt>{tile.icon} {tile.title}</dt>
        <dd><Amounts rows={metrics.finance[tile.kind]} /></dd>
      </div>)}
    </dl>
    <div className="dashboard-charts">
      <StatusChart orders={metrics.orders} />
      <FinanceChart finance={metrics.finance} />
    </div>
    {report.branchId === null && <div className="dashboard-branch-list">
      <div className="dashboard-report-heading">
        <div><Typography.Title level={4}>Các chi nhánh</Typography.Title><span>So sánh theo cùng kỳ thống kê.</span></div>
      </div>
      {report.branches.length ? <div className="dashboard-branch-grid">{report.branches.map(row => {
        const share = report.totals.orders.total ? row.orders.total / report.totals.orders.total : 0;
        return <article key={row.id} className="dashboard-branch-card">
          <div className="dashboard-branch-heading">
            <h5>{row.name}</h5>
            <span>{row.code}</span>
          </div>
          <div className="dashboard-branch-orders">
            <strong>{number.format(row.orders.total)}</strong><span>đơn trong kỳ</span>
          </div>
          <Bar ratio={share} color="#2563eb" />
          <p className="dashboard-branch-share">{percent.format(share)} tổng đơn công ty</p>
          <dl>
            {moneyKinds.map(kind => <div key={kind}><dt>{financeLabels[kind].title}</dt><dd><Amounts rows={row.finance[kind]} /></dd></div>)}
          </dl>
          {onOpenBranch && <Button type="link" className="dashboard-branch-link" onClick={() => onOpenBranch(row.id)} aria-label={`Xem chi tiết ${row.name}`}>
            Xem chi tiết <ArrowRightOutlined />
          </Button>}
        </article>;
      })}</div> : <p className="dashboard-chart-empty">Chưa có chi nhánh đang hoạt động.</p>}
    </div>}
  </section>;
}
