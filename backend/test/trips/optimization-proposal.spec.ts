import {
  OptimizationProposal,
  optimizationProposalExpiry,
  signOptimizationProposal,
  verifyOptimizationProposalSignature,
} from '../../src/trips/optimization-proposal';

const proposal = (): OptimizationProposal => ({
  branchId: 'branch-1',
  planningEpochIso: '2026-09-11T00:00:00.000Z',
  expiresAt: '2026-09-11T00:30:00.000Z',
  resources: {
    orders: [{ id: 'order-1', version: 2 }],
    vehicles: [{ id: 'vehicle-1', updatedAt: '2026-09-10T00:00:00.000Z', vehicleTypeUpdatedAt: '2026-09-10T00:00:00.000Z' }],
    drivers: [{ id: 'driver-1', updatedAt: '2026-09-10T00:00:00.000Z' }],
  },
  result: {
    job_id: 'request-1',
    status: 'SUCCESS',
    routes: [],
    unassigned_orders: [],
    total_distance_km: 0,
    total_duration_minutes: 0,
    total_cost_vnd: 0,
    diagnostics: [],
  },
});

describe('optimization proposal expiry', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('cho phép mở lại ngày 24 và hết hạn đúng chuyến đầu ngày 25 theo giờ Việt Nam', () => {
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-23T09:00:00+07:00'));
    const epoch = new Date('2026-11-24T00:00:00+07:00');
    const expiry = optimizationProposalExpiry(epoch, [
      { start_time_sec: 33 * 3600 },
      { start_time_sec: 30 * 3600 },
    ]);
    expect(Date.parse(expiry)).toBeGreaterThan(Date.parse('2026-11-24T20:00:00+07:00'));
    expect(Date.parse(expiry)).toBe(Date.parse('2026-11-25T06:00:00+07:00'));
    expect(optimizationProposalExpiry(epoch, [{ start_time_sec: 0 }])).toBe(epoch.toISOString());
  });

  it('giữ hạn 30 phút khi chỉ điều chỉnh chuyến đang chạy', () => {
    const now = Date.parse('2026-11-24T09:00:00Z');
    jest.spyOn(Date, 'now').mockReturnValue(now);
    expect(optimizationProposalExpiry(new Date(now), [])).toBe('2026-11-24T09:30:00.000Z');
  });
});

describe('optimization proposal signature', () => {
  it('xác nhận proposal nguyên vẹn mà không cần lưu database', () => {
    const value = proposal();
    const signature = signOptimizationProposal(value, 'test-secret');

    expect(
      verifyOptimizationProposalSignature(value, signature, 'test-secret'),
    ).toBe(true);
  });

  it('từ chối kết quả đã bị thay đổi ở client', () => {
    const value = proposal();
    const signature = signOptimizationProposal(value, 'test-secret');
    value.result.total_cost_vnd = 1;

    expect(
      verifyOptimizationProposalSignature(value, signature, 'test-secret'),
    ).toBe(false);
  });

  it('không phụ thuộc thứ tự key của object', () => {
    const value = proposal();
    const signature = signOptimizationProposal(value, 'test-secret');
    const reordered = JSON.parse(JSON.stringify(value)) as OptimizationProposal;

    expect(
      verifyOptimizationProposalSignature(reordered, signature, 'test-secret'),
    ).toBe(true);
  });
});
