import { describe, expect, it } from 'vitest';
import { isFloorRotationLocked } from '../utils/packageOrientation';

describe('packageOrientation utilities', () => {
  it('detects floor rotation lock only when LWH is allowed without WLH', () => {
    expect(isFloorRotationLocked(null)).toBe(false);
    expect(isFloorRotationLocked(undefined)).toBe(false);
    expect(isFloorRotationLocked([])).toBe(false);
    expect(isFloorRotationLocked(['DEFAULT'])).toBe(false);
    expect(isFloorRotationLocked(['LWH', 'WLH'])).toBe(false);
    expect(isFloorRotationLocked(['WLH'])).toBe(false);

    expect(isFloorRotationLocked(['LWH'])).toBe(true);
    expect(isFloorRotationLocked(['lwh'])).toBe(true);
    expect(isFloorRotationLocked(['LWH', 'DEFAULT'])).toBe(true);
  });
});
