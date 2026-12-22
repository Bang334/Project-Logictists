import { extractLocationConstraintFields } from '../../src/trips/interprovincial-policy';

const legacy = {
  id: 'warehouse',
  operatingWindows: [{ start_sec: 21600, end_sec: 72000 }],
  transferReceivingProfile: { opensAt: '06:00', closesAt: '20:00', handlingMinutes: 15, feeVndPerHandoff: 2000 },
};

it('keeps warehouse service and handoffs open all day without losing handling or fees', () => {
  expect(extractLocationConstraintFields({ ...legacy, type: 'CENTRAL_WAREHOUSE' })).toMatchObject({
    operating_windows: [{ start_sec: 0, end_sec: 86400 }],
    transfer_receiving_profile: {
      opens_at_sec: 0, closes_at_sec: 86400, handling_seconds: 900, fee_vnd_per_handoff: 2000,
    },
  });
});

it('preserves the calendar of a non-warehouse location', () => {
  expect(extractLocationConstraintFields({ ...legacy, type: 'CUSTOMER' }).operating_windows)
    .toEqual(legacy.operatingWindows);
});
