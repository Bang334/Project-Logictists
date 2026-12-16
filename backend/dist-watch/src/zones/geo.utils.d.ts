export interface CurfewWindowConfig {
    startTime: string;
    endTime: string;
}
export interface ZoneCurfewRecord {
    id: string;
    name: string;
    active: boolean;
    maxPayloadKg: number;
    polygon: unknown;
    curfewWindows: unknown;
}
export interface OptimizerCurfewWindow {
    max_payload_kg: number;
    start_sec: number;
    end_sec: number;
}
export declare function parseTimeToMinutes(value: string): number;
export declare function isPointInPolygon(lng: number, lat: number, polygon: unknown): boolean;
export declare function expandZoneCurfewsRelativeToEpoch(zones: readonly ZoneCurfewRecord[], lat: number, lng: number, planningEpoch: Date, totalDays: number, timeZone?: string): OptimizerCurfewWindow[];
