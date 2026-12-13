import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Logger } from '@nestjs/common';
import axios from 'axios';
import { AuthService } from '../../src/auth/auth.service';
import { hasPermission } from '../../src/auth/access';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MapboxService } from '../../src/mapbox/mapbox.service';
import { RoutingController } from '../../src/mapbox/routing.controller';
import { LandmarkSearch } from '../../src/mapbox/landmark-search';

const old = process.env.TMS_SHOP_GEOCODING;
beforeEach(() => { process.env.TMS_SHOP_GEOCODING = 'public-landmarks'; });
afterEach(() => {
  jest.restoreAllMocks();
  if (old === undefined) delete process.env.TMS_SHOP_GEOCODING;
  else process.env.TMS_SHOP_GEOCODING = old;
});
const session = { userId: 's', id: 'sid', user: { id: 's', role: 'CUSTOMER', active: true },
  expiresAt: new Date(Date.now() + 60000), revokedAt: null };
const db = { authSession: { findUnique: jest.fn(async () => session) },
  customer: { findFirst: jest.fn(async () => ({ id: 'bound' })) } };
const auth = new AuthService(db as unknown as PrismaService, new JwtService(), new ConfigService({ JWT_SECRET: 'x'.repeat(36) }));
const payload = { sub: 's', sid: 'sid' };

it('rejects missing sessions and customers with no current binding before routing', async () => {
  await expect(auth.authenticatePayload(null)).rejects.toMatchObject({ status: 401 });
  db.customer.findFirst.mockResolvedValueOnce(null as never);
  await expect(auth.authenticatePayload(payload)).rejects.toMatchObject({ status: 401 });
  expect(db.customer.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { OR: [
    { userId: 's' }, { userAccounts: { some: { userId: 's', active: true } } },
  ] } }));
});

it('limits customer lookup to public IDs, reuses results and does not grant route or reverse', async () => {
  const user = await auth.authenticatePayload(payload);
  const req = { user, headers: {} };
  expect(hasPermission(user, 'orders.read')).toBe(false);
  expect(user.grants).toEqual([]);
  const service = new MapboxService();
  const lookup = jest.spyOn(service, 'geocode').mockResolvedValue([10.1, 10.2].map(latitude => ({
    address: 'Market', placeName: 'Market', latitude, longitude: 106,
  })));
  const c = new RoutingController(service);
  expect(() => c.route(req, [])).toThrow();
  await expect(c.reverseGeocode(req, '106', '10')).rejects.toMatchObject({ status: 403 });
  await expect(c.geocode(req, 'private input')).rejects.toMatchObject({ status: 400 });
  expect(lookup).not.toHaveBeenCalled();
  const places = await c.geocode(req, 'ben-thanh');
  expect(places[0].placeName).not.toBe(places[1].placeName);
  await c.geocode(req, 'ben-thanh');
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(lookup).toHaveBeenCalledWith('Chợ Bến Thành', true);
  delete process.env.TMS_SHOP_GEOCODING;
  await expect(c.geocode(req, 'ben-thanh')).rejects.toMatchObject({ status: 503 });
});

it('bounds concurrent and repeated requests', async () => {
  const gate = new LandmarkSearch<number>();
  const read = async () => 42;
  const first = gate.find('x', 'da-lat', read);
  await expect(gate.find('y', 'da-lat', read)).rejects.toMatchObject({ status: 429 });
  await first;
  for (let i = 0; i < 9; i++) await gate.find('x', 'da-lat', read);
  await expect(gate.find('x', 'da-lat', read)).rejects.toMatchObject({ status: 429 });
});

it('contains provider errors without echoing query details or forwarding Shop data to Mapbox', async () => {
  const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  const get = jest.spyOn(axios, 'get').mockRejectedValue(Error('sensitive-test-value'));
  await expect(new MapboxService().geocode('Chợ Đà Lạt', true)).rejects.toMatchObject({ status: 503 });
  expect(get).toHaveBeenCalledTimes(1);
  await new MapboxService().geocode('sensitive-test-value');
  expect(JSON.stringify([log.mock.calls, warn.mock.calls])).not.toContain('sensitive-test-value');
});
