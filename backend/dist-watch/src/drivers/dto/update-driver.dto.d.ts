import { DriverStatus } from '@prisma/client';
export declare class UpdateDriverDto {
    fullName?: string;
    citizenId?: string;
    phone?: string;
    licenseNumber?: string;
    licenseClass?: string;
    licenseExpiry?: string;
    homeBranchId?: string;
    homeLocationId?: string | null;
    homeProvinceCode?: string | null;
    strictHomeLocation?: boolean;
    allowsOvernight?: boolean;
    status?: DriverStatus;
    fixedSalaryMonthly?: number;
    tripBasePay?: number;
    perKmPay?: number;
}
