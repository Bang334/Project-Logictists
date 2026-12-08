import { TripStatus } from '@prisma/client';
import { approvedDriverRevision } from './published-plan';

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
