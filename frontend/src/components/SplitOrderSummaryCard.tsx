import React, { useMemo, useState } from 'react';
import {
  ArrowRightOutlined,
  BranchesOutlined,
  CarOutlined,
  ClockCircleOutlined,
  EnvironmentOutlined,
  InboxOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { Button, Card, Empty, Input, Space, Table, Tag, Tooltip, Typography } from 'antd';
import type { SplitOrderPart, SplitOrderSummary } from '../utils/splitOrderSummary';
import { formatDurationVi, formatOrderScheduleTime } from '../utils/orderDeliverySchedule';

const { Text } = Typography;

export interface SplitOrderSummaryCardProps {
  splitOrders: readonly SplitOrderSummary[];
  planningEpochIso?: string | null;
  totalSplitFeeVnd?: number;
  onSelectRoute?: (routeKey: string, stepIndex?: number) => void;
}

function formatWeightKg(weightKg: number | null, estimated: boolean): string | null {
  if (weightKg === null || !Number.isFinite(weightKg)) return null;
  const formatted = weightKg >= 100
    ? Math.round(weightKg).toLocaleString('vi-VN')
    : weightKg.toLocaleString('vi-VN', { maximumFractionDigits: 1 });
  return `${estimated ? '~' : ''}${formatted} kg`;
}

function formatPackageCodesTooltip(codes: readonly string[]): string {
  if (codes.length === 0) return 'Chưa có danh sách mã kiện';
  const preview = codes.slice(0, 10).join(', ');
  return codes.length > 10
    ? `Mã kiện: ${preview} (+${codes.length - 10} kiện nữa)`
    : `Mã kiện: ${preview}`;
}

export const SplitOrderSummaryCard: React.FC<SplitOrderSummaryCardProps> = ({
  splitOrders,
  planningEpochIso,
  totalSplitFeeVnd,
  onSelectRoute,
}) => {
  const [searchQuery, setSearchQuery] = useState('');

  const epochMs = planningEpochIso ? Date.parse(planningEpochIso) : NaN;
  const formatSec = (sec: number) => formatOrderScheduleTime(sec, epochMs);

  const totalParts = useMemo(
    () => splitOrders.reduce((sum, item) => sum + item.partCount, 0),
    [splitOrders],
  );
  const lateSplitCount = useMemo(
    () => splitOrders.filter((item) => item.lateSeconds > 0).length,
    [splitOrders],
  );

  const filteredOrders = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase('vi');
    if (!query) return [...splitOrders];
    return splitOrders.filter((order) => {
      const fields = [
        order.orderNumber,
        order.orderId,
        order.originName,
        order.destinationName,
        ...order.parts.flatMap((part) => [
          part.plateNumber,
          part.driverName ?? '',
          part.pickupLocationName,
          part.deliveryLocationName,
          part.viaHubWarehouseName ?? '',
        ]),
      ];
      return fields.some((field) => field.toLocaleLowerCase('vi').includes(query));
    });
  }, [splitOrders, searchQuery]);

  if (splitOrders.length === 0) {
    return null;
  }

  return (
    <Card
      size="small"
      style={{
        marginBottom: 16,
        borderColor: '#ddd6fe',
        background: 'linear-gradient(180deg, #faf5ff 0%, #ffffff 42px)',
        borderRadius: 10,
      }}
      styles={{ body: { padding: '12px 16px' } }}
      title={
        <Space wrap size={8}>
          <BranchesOutlined style={{ color: '#7c3aed' }} />
          <span>Chi tiết đơn hàng tách chuyến (Chia xe / tách phần)</span>
          <Tag color="purple" style={{ margin: 0 }}>
            {splitOrders.length} đơn · {totalParts} phần hàng
          </Tag>
          {typeof totalSplitFeeVnd === 'number' && totalSplitFeeVnd > 0 && (
            <Tag color="magenta" style={{ margin: 0 }}>
              Phí tách đơn: {totalSplitFeeVnd.toLocaleString('vi-VN')} đ
            </Tag>
          )}
          {lateSplitCount > 0 && (
            <Tag color="error" style={{ margin: 0 }}>
              {lateSplitCount} đơn trễ ở phần giao cuối
            </Tag>
          )}
        </Space>
      }
      extra={
        splitOrders.length > 1 ? (
          <Input
            size="small"
            allowClear
            prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
            placeholder="Tìm mã đơn, biển số, điểm đến..."
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            style={{ width: 240 }}
            aria-label="Tìm đơn tách chuyến"
          />
        ) : undefined
      }
    >
      <Text type="secondary" style={{ display: 'block', marginBottom: 10, fontSize: 12 }}>
        Hiển thị từng phần kiện đã tách, xe/tài xế chở, lộ trình lấy → giao của mỗi phần và mốc{' '}
        <strong>Giao cuối</strong> (mốc dùng để tính phạt giao trễ của cả đơn).
      </Text>

      <Table<SplitOrderSummary>
        size="small"
        rowKey="orderId"
        dataSource={filteredOrders}
        pagination={filteredOrders.length > 8 ? { pageSize: 8, showSizeChanger: false } : false}
        scroll={{ x: 'max-content' }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="Không tìm thấy đơn tách chuyến khớp bộ lọc."
            />
          ),
        }}
        columns={[
          {
            title: 'Đơn hàng & Tổng quan tách',
            key: 'order',
            width: 240,
            render: (_: unknown, record: SplitOrderSummary) => {
              const weightLabel = formatWeightKg(record.totalWeightKg, record.weightEstimated);
              return (
                <Space direction="vertical" size={4} style={{ width: '100%' }}>
                  <Space size={6} wrap>
                    <Tag color="geekblue" style={{ margin: 0, fontWeight: 700 }}>
                      {record.orderNumber}
                    </Tag>
                    <Tag color="purple" style={{ margin: 0 }}>
                      {record.partCount} phần · {record.distinctVehicleCount} xe
                    </Tag>
                  </Space>
                  <Text style={{ fontSize: 12 }}>
                    <InboxOutlined style={{ color: '#64748b', marginRight: 4 }} />
                    <strong>
                      {record.totalPackagesPlanned}
                      {record.orderTotalPackages &&
                      record.orderTotalPackages !== record.totalPackagesPlanned
                        ? `/${record.orderTotalPackages}`
                        : ''}{' '}
                      kiện
                    </strong>
                    {weightLabel ? ` · ${weightLabel}` : ''}
                  </Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    <EnvironmentOutlined style={{ marginRight: 4 }} />
                    {record.originName} <ArrowRightOutlined style={{ fontSize: 10 }} />{' '}
                    {record.destinationName}
                  </Text>
                  <Text type="secondary" style={{ fontSize: 11 }}>
                    <ClockCircleOutlined style={{ marginRight: 4 }} />
                    Giao xong toàn đơn: <strong>{formatSec(record.finalDeliverySec)}</strong>
                  </Text>
                  {record.lateSeconds > 0 && (
                    <Tag color="error" style={{ margin: 0, width: 'fit-content' }}>
                      Trễ {formatDurationVi(record.lateSeconds)} (tính ở phần giao cuối)
                    </Tag>
                  )}
                </Space>
              );
            },
          },
          {
            title: 'Tách ra sao & Tách đi đâu (theo thứ tự giao xong)',
            key: 'parts',
            render: (_: unknown, record: SplitOrderSummary) => (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {record.parts.map((part: SplitOrderPart) => {
                  const weightLabel = formatWeightKg(part.weightKg, part.weightEstimated);
                  const isFinalLate = part.isFinalDelivery && record.lateSeconds > 0;
                  return (
                    <div
                      key={part.key}
                      style={{
                        border: part.isFinalDelivery
                          ? isFinalLate
                            ? '1px solid #fca5a5'
                            : '1px solid #a5f3fc'
                          : '1px solid #e2e8f0',
                        backgroundColor: part.isFinalDelivery
                          ? isFinalLate
                            ? '#fef2f2'
                            : '#f0fdfa'
                          : '#f8fafc',
                        borderRadius: 8,
                        padding: '8px 10px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: 6,
                        }}
                      >
                        <Space size={6} wrap>
                          <Tag color="purple" style={{ margin: 0, fontWeight: 600 }}>
                            Phần {part.partIndex}/{part.partTotal}
                          </Tag>
                          <Tooltip title={formatPackageCodesTooltip(part.packageCodes)}>
                            <Tag color="blue" style={{ margin: 0 }}>
                              {part.packageCount} kiện
                              {part.packageSharePercent !== null ? ` (${part.packageSharePercent}%)` : ''}
                              {weightLabel ? ` · ${weightLabel}` : ''}
                            </Tag>
                          </Tooltip>
                          <Text strong style={{ fontSize: 12 }}>
                            <CarOutlined style={{ color: '#2563eb', marginRight: 4 }} />
                            {part.plateNumber}
                          </Text>
                          {part.driverName && (
                            <Text type="secondary" style={{ fontSize: 12 }}>
                              · {part.driverName}
                            </Text>
                          )}
                          <Tag style={{ margin: 0, fontSize: 11 }}>
                            Ngày {part.serviceDayIndex + 1}
                          </Tag>
                          {part.viaHubWarehouseName && (
                            <Tag color="orange" style={{ margin: 0, fontSize: 11 }}>
                              Qua kho {part.viaHubWarehouseName}
                            </Tag>
                          )}
                          {part.isFinalDelivery && (
                            <Tag
                              color={isFinalLate ? 'error' : 'cyan'}
                              style={{ margin: 0, fontWeight: 600 }}
                            >
                              {isFinalLate ? 'Giao cuối · Mốc tính trễ' : 'Giao cuối'}
                            </Tag>
                          )}
                        </Space>

                        {onSelectRoute && (
                          <Space size={4}>
                            {part.pickupStopIndex !== undefined && (
                              <Button
                                type="link"
                                size="small"
                                style={{ padding: '0 4px', height: 'auto', fontSize: 11 }}
                                onClick={() =>
                                  onSelectRoute(part.pickupRouteKey, part.pickupStopIndex! + 1)
                                }
                              >
                                Xem lấy
                              </Button>
                            )}
                            <Button
                              type="link"
                              size="small"
                              style={{ padding: '0 4px', height: 'auto', fontSize: 11 }}
                              onClick={() =>
                                onSelectRoute(part.routeKey, part.deliveryStopIndex + 1)
                              }
                            >
                              Xem tuyến giao
                            </Button>
                          </Space>
                        )}
                      </div>

                      <Text type="secondary" style={{ fontSize: 12 }}>
                        Lấy: <strong>{part.pickupLocationName}</strong>
                        {part.pickupTimeSec !== undefined ? ` (${formatSec(part.pickupTimeSec)})` : ''}
                        {' '}
                        <ArrowRightOutlined style={{ fontSize: 10 }} />{' '}
                        {part.viaHubWarehouseName ? (
                          <>
                            Kho <strong>{part.viaHubWarehouseName}</strong>{' '}
                            <ArrowRightOutlined style={{ fontSize: 10 }} />{' '}
                          </>
                        ) : null}
                        Giao: <strong>{part.deliveryLocationName}</strong>{' '}
                        ({formatSec(part.deliveryArrivalSec)}
                        {part.deliveryDepartureSec > part.deliveryArrivalSec
                          ? ` → ${formatSec(part.deliveryDepartureSec)}`
                          : ''}
                        )
                      </Text>
                    </div>
                  );
                })}
              </div>
            ),
          },
        ]}
      />
    </Card>
  );
};
