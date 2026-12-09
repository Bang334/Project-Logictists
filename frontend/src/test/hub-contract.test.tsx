import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { parseHubPage, parseHubReadyOrder, parseReceipt, parseWarehousePackage } from '../types/hub';
import { useHubMutation } from '../utils/useHubResource';

describe('hub response contracts', () => {
  it('rejects invalid package measurements and preserves unknown declared measurements', () => {
    expect(parseWarehousePackage({ id: 'p', packageCode: 'P', declaredWeightG: null }).declaredWeightG).toBeNull();
    for (const weightG of ['0', '-1', '1.5', 1000]) expect(() => parseWarehousePackage({ id: 'p', packageCode: 'P', weightG })).toThrow();
    expect(() => parseWarehousePackage({ id: 'p', packageCode: 'P', lengthMm: 0 })).toThrow();
    expect(() => parseHubPage({ items: [], total: 1, page: 0, pageSize: 25 }, parseWarehousePackage)).toThrow();
  });
  it('does not replace unmeasured receipt items with declared measurements', () => {
    const receipt = parseReceipt({ id: 'r', receiptNumber: 'R', version: 1, status: 'DRAFT', receiptType: 'FROM_SHIPPER', items: [{ packageId: 'p', result: 'PENDING', measuredWeightG: null }] });
    expect(receipt.items[0].measuredWeightG).toBeNull();
    expect(() => parseReceipt({ ...receipt, items: [{ packageId: 'p', result: 'DELIVERED' }] })).toThrow();
  });
  it('keeps only planning fields in READY data, including nullable time windows', () => {
    const stop = { sequence: 1, locationId: 'w', warehouseCode: 'WH-TEST', warehouseName: 'Kho thử', address: 'Kho thử',
      latitude: 10, longitude: 106, windowStart: null, windowEnd: null, serviceDurationMinutes: 0 };
    const payload = { id: 'order', orderNumber: 'HUB-1', branchId: 'source-branch', totalPackages: 1, totalWeightKg: 1, totalVolumeM3: 0.001,
      customer: { phone: 'test-phone' }, notes: 'test-note',
      stops: [{ ...stop, id: 'p', type: 'PICKUP', contactName: 'test-contact' }, { ...stop, id: 'd', type: 'DELIVERY', sequence: 2 }],
      packages: [{ id: 'package', packageCode: 'P1', lengthMm: 100, widthMm: 100, heightMm: 100, weightG: '1000', notes: 'test-note' }] };
    const parsed = parseHubReadyOrder(payload);
    expect(parsed.stops[0]).toMatchObject({ windowStart: null, warehouseName: 'Kho thử' });
    expect(parsed.packages[0].weightG).toBe('1000');
    expect(JSON.stringify(parsed)).not.toContain('test-');
    expect(() => parseHubReadyOrder({ ...payload, packages: [{ ...payload.packages[0], weightG: 1000 }] })).toThrow();
  });
});

describe('hub command retries', () => {
  it('retains a failed command key across another command and creates a new key after success', async () => {
    const { result } = renderHook(() => useHubMutation());
    const keys: string[] = [];
    await act(async () => { await result.current.run('confirm', { id: 'r', version: 1 }, async key => { keys.push(key); throw new Error('Connection lost'); }); });
    expect(result.current.error).toBe('Không xử lý được yêu cầu. Vui lòng thử lại.');
    await act(async () => { await result.current.run('read', { id: 'r' }, async () => 'draft'); });
    await act(async () => { await result.current.run('confirm', { id: 'r', version: 1 }, async key => { keys.push(key); return 'confirmed'; }); });
    await act(async () => { await result.current.run('confirm', { id: 'r', version: 1 }, async key => { keys.push(key); return 'confirmed'; }); });
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
  });
});
