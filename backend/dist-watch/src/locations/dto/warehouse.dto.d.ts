export declare class TransferReceivingProfileDto {
    opensAt: string;
    closesAt: string;
    handlingMinutes: number;
    feeVndPerHandoff: number;
}
declare class WarehouseTransferSettingsDto {
    transferReceivingProfile?: TransferReceivingProfileDto | null;
}
export declare class CreateWarehouseDto extends WarehouseTransferSettingsDto {
    code: string;
    name: string;
    address: string;
    latitude: number;
    longitude: number;
    managingBranchId: string;
    active?: boolean;
}
export declare class UpdateWarehouseDto extends WarehouseTransferSettingsDto {
    name?: string;
    address?: string;
    latitude?: number;
    longitude?: number;
    active?: boolean;
    managingBranchId?: string;
}
export {};
