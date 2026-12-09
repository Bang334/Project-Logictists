import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { HubOrderQueryDto, UpdateServiceRouteDto } from './hub.dto';
import { hubOrderQuery } from './hub-order-query';

describe('hub order filters', () => {
  it('combines pickup and delivery independently without losing the status predicate', () => {
    const result = hubOrderQuery({ page: 1, pageSize: 25, status: 'CONFIRMED', sourceLocationId: 'source', destinationLocationId: 'dest', search: ' Shop ' });
    expect(result.status).toBe('CONFIRMED');
    expect(result.AND).toEqual(expect.arrayContaining([
      { stops: { some: { type: 'PICKUP', locationId: 'source' } } },
      { stops: { some: { type: 'DELIVERY', locationId: 'dest' } } },
    ]));
    expect(JSON.stringify(result)).toContain('Shop');
  });
  it('uses an exclusive upper date boundary and rejects reversed or oversized ranges', () => {
    const result = hubOrderQuery({ page: 1, pageSize: 25, createdFrom: '2026-12-01T00:00:00+07:00', createdTo: '2026-12-02T00:00:00+07:00' });
    expect(result.createdAt).toEqual({ gte: new Date('2026-11-30T17:00:00Z'), lt: new Date('2026-12-01T17:00:00Z') });
    for (const end of ['2026-11-30T00:00:00Z', '2028-12-01T00:00:00Z']) expect(() => hubOrderQuery({ page: 1, pageSize: 25, createdFrom: '2026-12-01T00:00:00Z', createdTo: end })).toThrow();
  });
  it('searches READY by order number and rejects filtering by customer identity', () => {
    const query = { page: 1, pageSize: 25, search: 'HUB-123' };
    expect(hubOrderQuery(query, 'READY').AND).toEqual([
      { orderNumber: { contains: 'HUB-123', mode: 'insensitive' } },
    ]);
    expect(() => hubOrderQuery({ ...query, customerId: 'customer' }, 'READY')).toThrow();
  });
  it('validates query enums, IDs, timezone, paging and route reasons at the API boundary', async () => {
    expect(await validate(plainToInstance(HubOrderQueryDto, { status: 'WRONG', customerId: 'bad', createdFrom: '2026-12-01', pageSize: 200 }))).toHaveLength(4);
    expect(await validate(plainToInstance(UpdateServiceRouteDto, { expectedUpdatedAt: '2026-12-01T00:00:00Z', active: false, reason: ' ' }))).not.toHaveLength(0);
    expect(await validate(plainToInstance(UpdateServiceRouteDto, { expectedUpdatedAt: '2026-12-01T00:00:00Z', active: false, reason: 'Đóng tuyến thử' }))).toHaveLength(0);
  });
});
