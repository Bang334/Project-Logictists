import { createHash } from 'node:crypto';
import { TripStatus } from '@prisma/client';
import { approvedDriverRevision, publishedRoute } from './published-plan';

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
