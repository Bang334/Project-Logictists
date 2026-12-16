export type FloorOrientation = 'LWH' | 'WLH';
export declare function parseAllowedOrientationsInput(input: unknown): FloorOrientation[] | null;
export declare function normalizeAllowedOrientations(value: unknown): FloorOrientation[] | null;
export declare function isFloorRotationLocked(value: unknown): boolean;
