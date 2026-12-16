export declare class CurfewWindowDto {
    startTime: string;
    endTime: string;
}
export declare class CreateLoadRestrictionZoneDto {
    branchId: string;
    name: string;
    description?: string;
    active?: boolean;
    maxPayloadKg: number;
    polygon: number[][][];
    curfewWindows: CurfewWindowDto[];
}
export declare class UpdateLoadRestrictionZoneDto {
    name?: string;
    description?: string;
    active?: boolean;
    maxPayloadKg?: number;
    polygon?: number[][][];
    curfewWindows?: CurfewWindowDto[];
}
