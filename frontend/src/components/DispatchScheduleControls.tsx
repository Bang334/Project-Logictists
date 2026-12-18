import { useState } from 'react';
import { Segmented, Space } from 'antd';
import type { DemoTransferScheduleUI, FleetOptimizationResultUI } from '../types';
import type { OrderScheduleInput } from '../utils/orderDeliverySchedule';
import { DriverScheduleOverview } from './DriverScheduleOverview';
import { OrderDeliverySchedule } from './OrderDeliverySchedule';

interface Props {
  result: FleetOptimizationResultUI;
  orders: readonly OrderScheduleInput[];
  planningEpochIso?: string | null;
  deliveryGraceDays?: number | null;
  planLabel: string;
  transferSchedule?: DemoTransferScheduleUI;
}

export function DispatchScheduleControls({
  result,
  orders,
  planningEpochIso,
  deliveryGraceDays,
  planLabel,
  transferSchedule,
}: Props) {
  const [view, setView] = useState<'base' | 'transfer'>(transferSchedule ? 'transfer' : 'base');
  const transfer = view === 'transfer' ? transferSchedule : undefined;
  const plan = transfer?.plan ?? result;
  const label = transfer ? 'Demo có trung chuyển' : planLabel;
  const handoffs = transfer?.handoffs ?? plan.transfer_handoffs;
  return (
    <Space wrap>
      {transferSchedule && (
        <Segmented
          aria-label="Phương án dùng để xem lịch"
          options={[{ label: planLabel, value: 'base' }, { label: 'Demo có trung chuyển', value: 'transfer' }]}
          value={view}
          onChange={setView}
        />
      )}
      {plan.routes.length > 0 && (
        <DriverScheduleOverview
          key={`driver:${view}`}
          routes={plan.routes}
          orders={orders}
          planningEpochIso={planningEpochIso}
          planLabel={label}
          handoffs={handoffs}
        />
      )}
      <OrderDeliverySchedule
        key={`order:${view}`}
        result={plan}
        orders={orders}
        planningEpochIso={planningEpochIso}
        deliveryGraceDays={deliveryGraceDays}
        planLabel={label}
        handoffs={handoffs ?? []}
      />
    </Space>
  );
}
