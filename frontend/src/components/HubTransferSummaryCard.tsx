import React, { useMemo } from 'react';
import { Button, Card, Space, Table, Tag, Typography } from 'antd';
import { ArrowRightOutlined, BankOutlined, CarOutlined, SwapOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import type { DemoTransferHandoffUI, OptimizedRouteUI, Order } from '../types';

const { Text } = Typography;
const currency = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });

interface HubTransferSummaryCardProps {
  handoffs: DemoTransferHandoffUI[];
  routes: OptimizedRouteUI[];
  orders: readonly Pick<Order, 'id' | 'orderNumber'>[];
  planningEpochIso?: string | null;
  onSelectRoute?: (routeKey: string, stepIndex?: number) => void;
}

const formatRelativeSec = (seconds: number): string => {
  const rounded = Math.max(0, Math.round(seconds));
  const dayOffset = Math.floor(rounded / 86_400);
  const tod = rounded % 86_400;
  const hh = String(Math.floor(tod / 3600)).padStart(2, '0');
  const mm = String(Math.floor((tod % 3600) / 60)).padStart(2, '0');
  return dayOffset > 0 ? `Ngày ${dayOffset + 1} · ${hh}:${mm}` : `${hh}:${mm}`;
};

export const HubTransferSummaryCard: React.FC<HubTransferSummaryCardProps> = ({
  handoffs,
  routes,
  orders,
  planningEpochIso,
  onSelectRoute,
}) => {
  const orderNumberById = useMemo(
    () => new Map(orders.map((order) => [order.id, order.orderNumber])),
    [orders],
  );
  const routeById = useMemo(
    () => new Map(routes.map((route) => [route.route_id, route])),
    [routes],
  );

  const formatSec = (seconds?: number) => {
    if (seconds === undefined || !Number.isFinite(seconds)) return '—';
    if (planningEpochIso) {
      const parsed = dayjs(planningEpochIso);
      if (parsed.isValid()) {
        return parsed.add(seconds, 'second').format('DD/MM HH:mm');
      }
    }
    return formatRelativeSec(seconds);
  };

  if (handoffs.length === 0) return null;

  const totalPackages = handoffs.reduce(
    (sum, item) => sum + (item.package_count ?? item.package_ids.length),
    0,
  );
  const totalFeeVnd = handoffs.reduce((sum, item) => sum + (item.fee_vnd ?? 0), 0);

  return (
    <Card
      size="small"
      className="card-elevation"
      style={{
        marginBottom: 16,
        borderColor: '#fed7aa',
        background: 'linear-gradient(180deg, #fffbeb 0%, #ffffff 48px)',
      }}
      title={
        <Space wrap size={8}>
          <SwapOutlined style={{ color: '#d97706', fontSize: 16 }} />
          <span>Điều phối trung chuyển 2 chặng qua kho Hub</span>
          <Tag color="orange" style={{ margin: 0, fontWeight: 700 }}>
            {handoffs.length} đơn · {totalPackages} kiện
          </Tag>
          {totalFeeVnd > 0 && (
            <Tag color="gold" style={{ margin: 0 }}>
              Phí bốc xếp kho: {currency.format(totalFeeVnd)}
            </Tag>
          )}
        </Space>
      }
    >
      <Table
        size="small"
        pagination={handoffs.length > 8 ? { pageSize: 8, size: 'small' } : false}
        scroll={{ x: 860 }}
        rowKey={(record) => `${record.inbound_allocation_id}:${record.outbound_allocation_id}`}
        dataSource={handoffs}
        columns={[
          {
            title: 'Đơn hàng',
            key: 'order',
            width: 140,
            render: (_, handoff) => {
              const orderCode =
                orderNumberById.get(handoff.order_id) ??
                (handoff.order_id.length > 10
                  ? `DH-${handoff.order_id.slice(-6).toUpperCase()}`
                  : handoff.order_id);
              const pkgCount = handoff.package_count ?? handoff.package_ids.length;
              return (
                <Space direction="vertical" size={2}>
                  <Tag color="geekblue" style={{ margin: 0, fontWeight: 600 }}>
                    {orderCode}
                  </Tag>
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    {pkgCount} kiện bàn giao
                  </Text>
                </Space>
              );
            },
          },
          {
            title: 'Chặng 1 (Gom về kho Hub)',
            key: 'inbound',
            render: (_, handoff) => {
              const inboundRoute = handoff.inbound_route_id
                ? routeById.get(handoff.inbound_route_id)
                : routes.find((r) =>
                    r.stops.some((s) => s.allocation_id === handoff.inbound_allocation_id),
                  );
              const stopIdx = inboundRoute?.stops.findIndex(
                (s) =>
                  s.allocation_id === handoff.inbound_allocation_id &&
                  s.stop_type === 'DELIVERY',
              );
              return (
                <Space direction="vertical" size={2}>
                  <Space size={6} wrap>
                    <CarOutlined style={{ color: '#2563eb' }} />
                    <Text strong>
                      {handoff.inbound_vehicle_plate || inboundRoute?.plate_number || 'Xe chặng 1'}
                    </Text>
                    {(inboundRoute?.driver_name || handoff.inbound_driver_id) && (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        · {inboundRoute?.driver_name || handoff.inbound_driver_id}
                      </Text>
                    )}
                    {inboundRoute && onSelectRoute && (
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0, height: 'auto', fontSize: 11 }}
                        onClick={() =>
                          onSelectRoute(
                            inboundRoute.route_id,
                            stopIdx !== undefined && stopIdx >= 0 ? stopIdx + 1 : undefined,
                          )
                        }
                      >
                        Xem tuyến
                      </Button>
                    )}
                  </Space>
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    Hạ kho lúc: <b>{formatSec(handoff.received_sec)}</b>
                  </Text>
                </Space>
              );
            },
          },
          {
            title: 'Kho trung chuyển Hub',
            key: 'hub',
            render: (_, handoff) => {
              const waitMinutes = Math.max(
                0,
                Math.round((handoff.outbound_pickup_sec - handoff.received_sec) / 60),
              );
              return (
                <Space direction="vertical" size={2}>
                  <Space size={6}>
                    <BankOutlined style={{ color: '#d97706' }} />
                    <Text strong style={{ color: '#b45309' }}>
                      {handoff.warehouse_name || handoff.warehouse_id}
                    </Text>
                  </Space>
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    Sẵn sàng xuất: <b>{formatSec(handoff.ready_sec)}</b> · Lưu kho {waitMinutes}p
                  </Text>
                </Space>
              );
            },
          },
          {
            title: 'Chặng 2 (Xuất kho giao khách)',
            key: 'outbound',
            render: (_, handoff) => {
              const outboundRoute = handoff.outbound_route_id
                ? routeById.get(handoff.outbound_route_id)
                : routes.find((r) =>
                    r.stops.some((s) => s.allocation_id === handoff.outbound_allocation_id),
                  );
              const stopIdx = outboundRoute?.stops.findIndex(
                (s) =>
                  s.allocation_id === handoff.outbound_allocation_id &&
                  s.stop_type === 'PICKUP',
              );
              return (
                <Space direction="vertical" size={2}>
                  <Space size={6} wrap>
                    <ArrowRightOutlined style={{ color: '#16a34a' }} />
                    <Text strong>
                      {handoff.outbound_vehicle_plate || outboundRoute?.plate_number || 'Xe chặng 2'}
                    </Text>
                    {(outboundRoute?.driver_name || handoff.outbound_driver_id) && (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        · {outboundRoute?.driver_name || handoff.outbound_driver_id}
                      </Text>
                    )}
                    {outboundRoute && onSelectRoute && (
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0, height: 'auto', fontSize: 11 }}
                        onClick={() =>
                          onSelectRoute(
                            outboundRoute.route_id,
                            stopIdx !== undefined && stopIdx >= 0 ? stopIdx + 1 : undefined,
                          )
                        }
                      >
                        Xem tuyến
                      </Button>
                    )}
                  </Space>
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    Nhận từ kho: <b>{formatSec(handoff.outbound_pickup_sec)}</b>
                    {handoff.delivered_sec ? (
                      <>
                        {' '}
                        · Giao khách: <b>{formatSec(handoff.delivered_sec)}</b>
                      </>
                    ) : null}
                  </Text>
                </Space>
              );
            },
          },
          {
            title: 'Phí kho',
            key: 'fee',
            width: 110,
            align: 'right',
            render: (_, handoff) => (
              <Text strong={Boolean(handoff.fee_vnd)}>
                {currency.format(handoff.fee_vnd ?? 0)}
              </Text>
            ),
          },
        ]}
      />
    </Card>
  );
};
