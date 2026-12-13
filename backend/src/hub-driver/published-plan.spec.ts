import { createHash } from 'node:crypto';
import { TripStatus } from '@prisma/client';
import { approvedDriverRevision, publishedRoute } from './published-plan';
import { driverLoadPlanDetails } from './load-plan-details';

it('requires the latest valid plan to bind to the approved version and published trip', () => {
  const trip = { status: TripStatus.DISPATCHED, approvedPlanVersion: 3 };
  const plan = { id: 'published', sourceTripVersion: 3, validationStatus: 'VALID' };
  expect(approvedDriverRevision(trip, plan, 'published')).toBe(true);
  expect(approvedDriverRevision({ ...trip, status: 'PLANNED' }, plan, 'published')).toBe(false);
  expect(approvedDriverRevision(trip, plan, null)).toBe(false);
  expect(approvedDriverRevision(trip, { ...plan, id: 'new-valid' }, 'published')).toBe(false);
  expect(approvedDriverRevision(trip, { ...plan, sourceTripVersion: 4 }, 'published')).toBe(false);
  expect(approvedDriverRevision(trip, { ...plan, sourceTripVersion: null }, 'published')).toBe(false);
  expect(approvedDriverRevision(trip, { ...plan, validationStatus: 'INVALID' }, 'published')).toBe(false);
});

it('only projects the stable GeoJSON route of the published revision', () => {
  const encode = (value: unknown) => JSON.stringify({ type: 'LineString', coordinates: value });
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const valid = encode([[106.77, 10.84], [106.83, 10.94]]);
  expect(publishedRoute(valid, hash(valid))).toEqual(JSON.parse(valid));
  expect(publishedRoute(valid, null)).toBeNull();
  expect(publishedRoute(valid + ' ', hash(valid))).toBeNull();
  const wrongAxis = encode([[10.84, 106.77], [10.94, 106.83]]);
  expect(publishedRoute(wrongAxis, hash(wrongAxis))).toBeNull();
});

it('projects unload paths in physical package order with millimeters and planned balance', () => {
  const path = (id: string, z: number) => ({
    item_id: id, is_clear: true, points: [{ x: 12.34, y: 0, z }], blocker_item_ids: [],
  });
  const data = {
    unload_sequence: ['top', 'base'],
    unload_paths: [path('top', 80.1), path('base', 0)],
    weight_balance: { status: 'MODERATE', cg_x_cm: 125.7, cg_y_cm: 35.5,
      lateral_imbalance_percent: 24, longitudinal_imbalance_percent: 10, total_weight_kg: 125 },
  };
  const ids = new Set(['top', 'base']);
  const result = driverLoadPlanDetails(data, [
    { item_id: 'base', is_clear: false, points: [], blocker_item_ids: ['top'] },
    path('outside-trip', 0),
  ], ids);
  expect(result.accessPaths).toEqual([{ packageId: 'base', isClear: false, points: [], blockerPackageIds: ['top'] }]);
  expect(result.unloadPaths.map(item => [item.packageId, item.points[0]])).toEqual([
    ['top', { xMm: 123, yMm: 0, zMm: 801 }], ['base', { xMm: 123, yMm: 0, zMm: 0 }],
  ]);
  expect(result.weightBalance).toMatchObject({ status: 'MODERATE', cgXMm: 1257, cgYMm: 355 });
  expect(driverLoadPlanDetails({ ...data, unload_paths: [...data.unload_paths].reverse() }, [], ids).unloadPaths).toEqual([]);
});
