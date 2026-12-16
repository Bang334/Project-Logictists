declare class DrivingLimitsDto {
    enabled: boolean;
    maxContinuousDrivingSec: number;
    shortRestDurationSec: number;
    maxDailyDrivingSec: number;
    dailyRestDurationSec: number;
    maxWeeklyDrivingSec: number;
    minInterTripRestSec: number;
    overnightAllowanceVnd: number;
    restAllowanceDuringService: boolean;
}
export declare class WorkPolicyInputDto {
    code: string;
    revision: number;
    effectiveFrom: string;
    effectiveTo?: string | null;
    approvalReference?: string | null;
    limits: DrivingLimitsDto;
}
export declare class TollCorridorInputDto {
    fromProvinceCode: string;
    toProvinceCode: string;
    highwayName?: string | null;
    baseTollVnd: number;
    distanceHintKm?: number | null;
    active: boolean;
}
export {};
