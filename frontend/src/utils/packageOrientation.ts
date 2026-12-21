export type FloorOrientation = 'LWH' | 'WLH';

/** LWH-only packaging locks a 90° rotated placement on the truck floor (WLH forbidden). */
export function isFloorRotationLocked(
  allowedOrientations?: readonly string[] | null,
): boolean {
  if (!Array.isArray(allowedOrientations)) return false;
  const tokens = allowedOrientations
    .map((entry) => String(entry).trim().toUpperCase())
    .filter((entry) => entry === 'LWH' || entry === 'WLH');
  return tokens.includes('LWH') && !tokens.includes('WLH');
}
