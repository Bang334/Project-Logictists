export type WarehouseRoleCode = 'HUB' | 'WAREHOUSE' | 'TRANSIT';
export type TemperatureModeCode = 'DRY' | 'CHILLED' | 'FROZEN' | 'ISOTHERMAL' | 'HAZMAT';
export type CargoTemperatureCode = 'DRY' | 'CHILLED' | 'FROZEN' | 'HAZMAT';
export interface WarehouseOperatingWindowPayload {
    start_sec: number;
    end_sec: number;
}
export interface TransferReceivingProfilePayload {
    opens_at_sec: number;
    closes_at_sec: number;
    handling_seconds: number;
    fee_vnd_per_handoff: number;
}
export interface InterprovincialLocationPayload {
    warehouse_location_id?: string;
    province_code?: string;
    province_name?: string;
    warehouse_role?: WarehouseRoleCode;
    docking_time_sec?: number;
    max_vehicle_payload_kg?: number;
    max_vehicle_length_cm?: number;
    has_forklift?: boolean;
    allows_hazmat?: boolean;
    operating_windows?: WarehouseOperatingWindowPayload[];
    handling_sec_per_ton?: number;
    handling_sec_per_package?: number;
    transfer_receiving_profile?: TransferReceivingProfilePayload;
}
export interface LocationConstraintSource {
    id: string;
    name?: string | null;
    address?: string | null;
    provinceCode?: string | null;
    provinceName?: string | null;
    warehouseRole?: WarehouseRoleCode | string | null;
    dockingTimeSec?: number | null;
    maxVehiclePayloadKg?: number | null;
    maxVehicleLengthCm?: number | null;
    hasForklift?: boolean | null;
    operatingWindows?: unknown;
    handlingSecPerTon?: number | null;
    handlingSecPerPackage?: number | null;
    capabilities?: unknown;
    transferReceivingProfile?: unknown;
}
export interface DrivingRestPolicyPayload {
    policy_code: string;
    effective_from: string;
    jurisdiction: string;
    enabled: boolean;
    max_continuous_driving_sec: number;
    short_rest_duration_sec: number;
    max_daily_driving_sec: number;
    daily_rest_duration_sec: number;
    max_weekly_driving_sec?: number;
    min_inter_trip_rest_sec: number;
    overnight_allowance_vnd: number;
    rest_allowance_during_service: boolean;
    night_rest_window_start_sec?: number | null;
    night_rest_window_end_sec?: number | null;
}
export interface WorkPolicyRow {
    code: string;
    revision: number;
    effectiveFrom: Date;
    effectiveTo?: Date | null;
    jurisdiction: string;
    limits: unknown;
}
export interface TollCorridorRecord {
    fromProvinceCode: string;
    toProvinceCode: string;
    baseTollVnd: number;
    active?: boolean;
}
export declare const DEFAULT_VN_2024_DRIVING_REST_POLICY: DrivingRestPolicyPayload;
export declare function parseClockToSeconds(clock: string): number | null;
export declare function parseOperatingWindows(raw: unknown): WarehouseOperatingWindowPayload[];
export declare function extractLocationConstraintFields(location: LocationConstraintSource | null | undefined): InterprovincialLocationPayload;
export declare function parseWorkPolicyToDrivingRest(policy: WorkPolicyRow | null | undefined): DrivingRestPolicyPayload | null;
export declare function resolveVietnamDrivingRestPolicy(policies: readonly WorkPolicyRow[], at: Date): DrivingRestPolicyPayload;
export declare function buildInterprovincialTollMatrix(nodeProvinceCodes: Array<string | null | undefined>, distanceMatrixMeters: number[][], corridors: readonly TollCorridorRecord[]): number[][] | undefined;
export declare function expectedWarehouseStopServiceSec(params: {
    baseServiceSec: number;
    location: LocationConstraintSource | null | undefined;
    previousLocationKey: string | null;
    totalWeightKg: number;
    packageCount: number;
}): {
    expectedSec: number;
    locationKey: string | null;
};
export declare function findMatchingWarehouseLocation<T extends LocationConstraintSource & {
    latitude: number;
    longitude: number;
}>(latitude: number, longitude: number, locations: readonly T[]): T | null;
export declare function estimateAssignmentDrivingSeconds(assignment: {
    startTime: Date;
    endTime: Date;
    trip?: {
        stops: Array<{
            actualArrivalTime: Date | null;
            actualDepartureTime: Date | null;
        }>;
    };
}, fromMs: number, toMs: number): number;
export declare function startOfWeekInTimeZone(epoch: Date, timeZone?: string): Date;
export declare function canDriverDriveVehicle(licenseClass: string, payloadLimitKg: number, vehicleType?: string): boolean;
export declare function isDriverCompatibleWithVehicleSlot(params: {
    driver: {
        crew_branch_id?: string | null;
        license_class: string;
        home_location_id?: string | null;
        home_province_code?: string | null;
        strict_home_location?: boolean;
    };
    vehicle: {
        crew_branch_id?: string | null;
        payload_limit_kg: number;
        vehicle_type?: string | null;
        model?: string | null;
        depot: {
            source_location_id?: string | null;
            warehouse_location_id?: string | null;
            id: string;
            province_code?: string | null;
        };
    };
}): boolean;
