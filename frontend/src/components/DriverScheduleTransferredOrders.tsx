import { memo, useMemo, useState } from 'react';
import { Button, Empty, Input, Tag } from 'antd';
import {
  ApartmentOutlined,
  ArrowRightOutlined,
  BankOutlined,
  EnvironmentOutlined,
  EyeOutlined,
  GlobalOutlined,
  NodeIndexOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import type {
  MultiTripOrderKind,
  TransferredOrderEntry,
  TransferredOrdersSummary,
} from '../utils/scheduleDemoTransfers';
import type { ScheduleDemoPlan } from '../types/scheduleDemo';
import DriverScheduleTransferMap from './DriverScheduleTransferMap';
import {
  clockTime,
  dayNumber,
  formatDayClock,
  formatDuration,
  formatVnd,
  shortLocation,
} from '../utils/scheduleDemoFormat';
import './DriverScheduleTransferredOrders.css';

const PAGE_SIZE = 10;

type FilterTab = 'ALL' | MultiTripOrderKind;

export interface DriverScheduleTransferredOrdersProps {
  summary: TransferredOrdersSummary;
  plan: ScheduleDemoPlan;
  dayLabel: string;
  focusedOrderId: string | null;
  onFocusOrder: (orderId: string | null) => void;
  selectedWarehouseId?: string | null;
  onSelectWarehouse?: (warehouseId: string | null) => void;
}

const KIND_BADGES: Record<MultiTripOrderKind, { label: string; color: string }> = {
  TRANSFER: { label: 'Trung chuyển qua kho', color: 'orange' },
  SPLIT: { label: 'Tách nhiều xe', color: 'purple' },
  REASSIGNED: { label: 'Đổi chuyến cuốn chiếu', color: 'geekblue' },
};

function matchesQuery(entry: TransferredOrderEntry, query: string): boolean {
  if (!query) return true;
  const haystacks: string[] = [entry.orderCode, entry.destination];
  if (entry.kind === 'TRANSFER') {
    haystacks.push(
      entry.inboundDriverName,
      entry.outboundDriverName,
      entry.handoff.warehouse_name,
      entry.inboundPlate ?? '',
      entry.outboundPlate ?? '',
    );
  } else if (entry.kind === 'SPLIT') {
    for (const leg of entry.legs) {
      haystacks.push(leg.driverName, leg.vehiclePlate ?? '');
    }
  } else {
    for (const tr of entry.transitions) {
      haystacks.push(tr.fromDriversLabel, tr.toDriversLabel);
    }
  }
  return haystacks.some(text => text.toLocaleLowerCase('vi').includes(query));
}

function DriverScheduleTransferredOrders({
  summary,
  plan,
  dayLabel,
  focusedOrderId,
  onFocusOrder,
  selectedWarehouseId,
  onSelectWarehouse,
}: DriverScheduleTransferredOrdersProps) {
  const [activeTab, setActiveTab] = useState<FilterTab>('ALL');
  const [internalWarehouseId, setInternalWarehouseId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [mappedTransfer, setMappedTransfer] = useState<{
    entry: Extract<TransferredOrderEntry, { kind: 'TRANSFER' }>;
    plan: ScheduleDemoPlan;
  } | null>(null);

  const activeWarehouseId = selectedWarehouseId !== undefined ? selectedWarehouseId : internalWarehouseId;
  const setWarehouseFilter = (warehouseId: string | null) => {
    if (onSelectWarehouse) onSelectWarehouse(warehouseId);
    else setInternalWarehouseId(warehouseId);
  };
  const effectiveTab: FilterTab = activeWarehouseId ? 'TRANSFER' : activeTab;

  const normalizedQuery = search.trim().toLocaleLowerCase('vi');

  const filteredEntries = useMemo(
    () =>
      summary.entries.filter(entry => {
        if (effectiveTab !== 'ALL' && entry.kind !== effectiveTab) return false;
        if (activeWarehouseId && (entry.kind !== 'TRANSFER' || entry.handoff.warehouse_id !== activeWarehouseId)) {
          return false;
        }
        return matchesQuery(entry, normalizedQuery);
      }),
    [summary.entries, effectiveTab, activeWarehouseId, normalizedQuery],
  );

  const displayedEntries = filteredEntries.slice(0, visibleCount);

  return (
    <section className="demo-panel demo-xfers" aria-labelledby="demo-xfers-heading">
      <header className="demo-xfers__head">
        <div className="demo-xfers__title-group">
          <h2 id="demo-xfers-heading">Đơn hàng chuyển chuyến &amp; trung chuyển qua kho đầu mối</h2>
          <p>
            Tổng hợp các đơn không đi thẳng một xe trong {dayLabel.toLocaleLowerCase('vi')}: bàn giao trung chuyển qua kho đầu mối (Chặng 1 vào kho → Kho đầu mối → Chặng 2 giao đích), tách kiện nhiều xe song song và đổi chuyến giữa các ngày.
          </p>
        </div>
        <div className="demo-xfers__kpis">
          <Tag color="orange" icon={<NodeIndexOutlined />}>
            {summary.counts.transfer} trung chuyển kho{summary.transferPackageCount > 0 ? ` (${summary.transferPackageCount} kiện)` : ''}
          </Tag>
          <Tag color="purple" icon={<ApartmentOutlined />}>
            {summary.counts.split} tách nhiều xe
          </Tag>
          <Tag color="geekblue" icon={<SwapOutlined />}>
            {summary.counts.reassigned} đổi chuyến qua ngày
          </Tag>
        </div>
      </header>

      {summary.counts.all > 0 && (
        <div className="demo-xfers__toolbar">
          <div className="demo-xfers__tabs" role="group" aria-label="Lọc nhóm chuyển chuyến">
            <Button
              size="small"
              type={effectiveTab === 'ALL' ? 'primary' : 'default'}
              onClick={() => {
                setActiveTab('ALL');
                setWarehouseFilter(null);
                setVisibleCount(PAGE_SIZE);
              }}
            >
              Tất cả ({summary.counts.all})
            </Button>
            <Button
              size="small"
              type={effectiveTab === 'TRANSFER' ? 'primary' : 'default'}
              icon={<NodeIndexOutlined />}
              onClick={() => {
                setActiveTab('TRANSFER');
                setVisibleCount(PAGE_SIZE);
              }}
            >
              Trung chuyển qua kho ({summary.counts.transfer})
            </Button>
            <Button
              size="small"
              type={effectiveTab === 'SPLIT' ? 'primary' : 'default'}
              icon={<ApartmentOutlined />}
              onClick={() => {
                setActiveTab('SPLIT');
                setWarehouseFilter(null);
                setVisibleCount(PAGE_SIZE);
              }}
            >
              Tách nhiều xe ({summary.counts.split})
            </Button>
            <Button
              size="small"
              type={effectiveTab === 'REASSIGNED' ? 'primary' : 'default'}
              icon={<SwapOutlined />}
              onClick={() => {
                setActiveTab('REASSIGNED');
                setWarehouseFilter(null);
                setVisibleCount(PAGE_SIZE);
              }}
            >
              Đổi chuyến giữa các ngày ({summary.counts.reassigned})
            </Button>
          </div>

          <Input
            allowClear
            className="demo-xfers__search"
            value={search}
            placeholder="Tìm mã đơn, tài xế, biển số, kho…"
            aria-label="Tìm đơn chuyển chuyến"
            onChange={event => {
              setSearch(event.target.value);
              setVisibleCount(PAGE_SIZE);
            }}
          />
        </div>
      )}

      {summary.hubSummaries.length > 0 && (
        <div className="demo-xfers__hubs" role="group" aria-label="Lọc theo kho đầu mối trung chuyển">
          <span className="demo-xfers__hubs-label">
            <BankOutlined /> Kho đầu mối trung chuyển:
          </span>
          {summary.hubSummaries.map(hub => {
            const selected = activeWarehouseId === hub.warehouseId;
            return (
              <Button
                key={hub.warehouseId}
                size="small"
                type={selected ? 'primary' : 'default'}
                aria-pressed={selected}
                onClick={() => {
                  const next = selected ? null : hub.warehouseId;
                  setWarehouseFilter(next);
                  setActiveTab('TRANSFER');
                  setVisibleCount(PAGE_SIZE);
                }}
              >
                {shortLocation(hub.warehouseName)} · {hub.orderCount} đơn ({hub.packageCount} kiện)
              </Button>
            );
          })}
          {activeWarehouseId && (
            <Button
              size="small"
              type="link"
              onClick={() => setWarehouseFilter(null)}
            >
              Xem mọi kho
            </Button>
          )}
        </div>
      )}

      {filteredEntries.length === 0 ? (
        <div className="demo-xfers__empty">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              summary.counts.all === 0
                ? 'Trong phiên bản lịch này mọi đơn đang đi thẳng trên một xe duy nhất.'
                : effectiveTab === 'TRANSFER' && summary.counts.transfer === 0
                  ? 'Chưa có đơn trung chuyển qua kho đầu mối trong phiên bản lịch này.'
                  : 'Không có đơn chuyển chuyến nào khớp bộ lọc hiện tại.'
            }
          >
            {effectiveTab === 'SPLIT' && summary.counts.split === 0 && (
              <span className="demo-xfers__empty-hint">
                Mẹo: Ở bước Thêm đơn từ Ngày 2, chọn mẫu lô lớn <strong>MOI-05</strong> (16,8 tấn &gt; tải tối đa 15 tấn của 1 xe) để xem bộ giải tự động tách kiện qua nhiều xe song song.
              </span>
            )}
          </Empty>
        </div>
      ) : (
        <>
          <ul className="demo-xfers__list" aria-label="Danh sách đơn chuyển chuyến">
            {displayedEntries.map((entry, idx) => {
              const badge = KIND_BADGES[entry.kind];
              const isFocused = focusedOrderId === entry.orderId;
              const entryKey =
                entry.kind === 'TRANSFER'
                  ? `TRANSFER-${entry.orderId}-${entry.handoff.inbound_route_id}-${entry.handoff.outbound_route_id}-${idx}`
                  : `${entry.kind}-${entry.orderId}`;
              return (
                <li
                  key={entryKey}
                  className={`demo-xfers__item ${isFocused ? 'is-focused' : ''}`}
                >
                  <div className="demo-xfers__order">
                    <div className="demo-xfers__order-top">
                      <strong>{entry.orderCode}</strong>
                      <Tag color={badge.color}>
                        {badge.label}
                      </Tag>
                    </div>
                    <span className="demo-xfers__order-dest">
                      <EnvironmentOutlined /> Đích: {shortLocation(entry.destination)}
                    </span>
                    <small>{entry.packageCount} kiện</small>
                  </div>

                  {entry.kind === 'TRANSFER' && (
                    <div className="demo-xfers__flow">
                      <div className="demo-xfers__step">
                        <span className="demo-xfers__step-label">Chặng 1 · Xe giao vào kho</span>
                        <strong>
                          {entry.inboundDriverName}
                          {entry.inboundPlate ? ` · ${entry.inboundPlate}` : ''}
                        </strong>
                        {entry.originLocationName && (
                          <span className="demo-xfers__step-place">
                            Lấy: {shortLocation(entry.originLocationName)}
                          </span>
                        )}
                        <small>
                          {entry.originPickupSec !== undefined
                            ? `Lấy ${formatDayClock(entry.originPickupSec)} → `
                            : ''}
                          Hạ kho {formatDayClock(entry.handoff.received_sec)}
                        </small>
                      </div>
                      <span className="demo-xfers__arrow" aria-hidden="true">
                        <ArrowRightOutlined />
                      </span>
                      <div className="demo-xfers__step is-hub">
                        <span className="demo-xfers__step-label">Kho đầu mối trung chuyển</span>
                        <strong>{shortLocation(entry.handoff.warehouse_name)}</strong>
                        <small>
                          Sẵn sàng{' '}
                          {dayNumber(entry.handoff.ready_sec) !== dayNumber(entry.handoff.received_sec)
                            ? formatDayClock(entry.handoff.ready_sec)
                            : clockTime(entry.handoff.ready_sec)}{' '}
                          · Chờ {formatDuration(entry.waitSeconds)}
                          {entry.handoff.fee_vnd ? ` · Phí ${formatVnd(entry.handoff.fee_vnd)}` : ''}
                        </small>
                      </div>
                      <span className="demo-xfers__arrow" aria-hidden="true">
                        <ArrowRightOutlined />
                      </span>
                      <div className="demo-xfers__step is-outbound">
                        <span className="demo-xfers__step-label">Chặng 2 · Xe nhận giao đích</span>
                        <strong>
                          {entry.outboundDriverName}
                          {entry.outboundPlate ? ` · ${entry.outboundPlate}` : ''}
                        </strong>
                        <span className="demo-xfers__step-place">
                          Giao: {shortLocation(entry.destination)}
                        </span>
                        <small>
                          Nhận {formatDayClock(entry.handoff.outbound_pickup_sec)} → Giao xong{' '}
                          {formatDayClock(entry.handoff.delivered_sec)}
                        </small>
                      </div>
                    </div>
                  )}

                  {entry.kind === 'SPLIT' && (
                    <div className="demo-xfers__flow">
                      {entry.legs.map((leg, index) => (
                        <div key={`${leg.shiftId}-${index}`} className="demo-xfers__step is-split">
                          <span className="demo-xfers__step-label">
                            Xe #{index + 1} · {leg.packageCount}/{entry.packageCount} kiện
                          </span>
                          <strong>
                            {leg.driverName}
                            {leg.vehiclePlate ? ` · ${leg.vehiclePlate}` : ''}
                          </strong>
                          <small>
                            {leg.pickupSec !== undefined ? `Lấy ${formatDayClock(leg.pickupSec)} · ` : ''}
                            Giao xong {formatDayClock(leg.deliveryFinishedSec)}
                          </small>
                        </div>
                      ))}
                    </div>
                  )}

                  {entry.kind === 'REASSIGNED' && (
                    <div className="demo-xfers__flow">
                      <div className="demo-xfers__step">
                        <span className="demo-xfers__step-label">
                          Lịch ngày {entry.latestTransition.fromDay} (trước khi bốc)
                        </span>
                        <strong>{entry.latestTransition.fromDriversLabel}</strong>
                        <small>Dự kiến giao {formatDayClock(entry.latestTransition.fromDeliverySec)}</small>
                      </div>
                      <span className="demo-xfers__arrow" aria-hidden="true">
                        <ArrowRightOutlined />
                      </span>
                      <div className="demo-xfers__step is-reassigned-after">
                        <span className="demo-xfers__step-label">
                          {entry.latestTransition.isPreview
                            ? `Đề xuất ngày ${entry.latestTransition.toDay}`
                            : `Chuyển sang ở ngày ${entry.latestTransition.toDay}`}
                        </span>
                        <strong>{entry.latestTransition.toDriversLabel}</strong>
                        <small>
                          Dự kiến giao {formatDayClock(entry.latestTransition.toDeliverySec)}
                          {entry.transitions.length > 1 ? ` · ${entry.transitions.length} lần đổi chuyến` : ''}
                        </small>
                      </div>
                    </div>
                  )}

                  <div className="demo-xfers__actions">
                    {entry.kind === 'TRANSFER' ? (
                      <Button size="small" icon={<GlobalOutlined />} onClick={() => setMappedTransfer({ entry, plan })}>
                        Xem trên bản đồ
                      </Button>
                    ) : <Button
                      size="small"
                      type={isFocused ? 'primary' : 'default'}
                      icon={<EyeOutlined />}
                      onClick={() => onFocusOrder(isFocused ? null : entry.orderId)}
                    >
                      {isFocused ? 'Bỏ đánh dấu' : 'Xem trên sơ đồ'}
                    </Button>}
                  </div>
                </li>
              );
            })}
          </ul>

          {filteredEntries.length > visibleCount && (
            <div className="demo-xfers__footer">
              <div className="demo-xfers__footer-actions">
                <Button size="small" onClick={() => setVisibleCount(count => count + PAGE_SIZE)}>
                  Xem thêm đơn
                </Button>
                <Button size="small" type="link" onClick={() => setVisibleCount(filteredEntries.length)}>
                  Xem tất cả ({filteredEntries.length})
                </Button>
              </div>
              <small>
                Đang hiển thị {displayedEntries.length}/{filteredEntries.length} đơn
              </small>
            </div>
          )}
        </>
      )}
      {mappedTransfer && (
        <DriverScheduleTransferMap
          entry={mappedTransfer.entry}
          plan={mappedTransfer.plan}
          onClose={() => setMappedTransfer(null)}
          onFocusOrder={() => {
            onFocusOrder(mappedTransfer.entry.orderId);
            setMappedTransfer(null);
          }}
        />
      )}
    </section>
  );
}

export default memo(DriverScheduleTransferredOrders);
