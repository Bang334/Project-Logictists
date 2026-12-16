import { CustomersService } from './customers.service';
import { AuthRequest } from '../auth/access';
export declare class CustomersController {
    private readonly service;
    constructor(service: CustomersService);
    findAll(req: AuthRequest, branchId?: string): Promise<({
        _count: {
            orders: number;
        };
    } & {
        id: string;
        createdAt: Date;
        updatedAt: Date;
        userId: string | null;
        phone: string;
        name: string;
        code: string;
        address: string | null;
        email: string | null;
        taxCode: string | null;
        contactPerson: string | null;
    })[]>;
    findOne(req: AuthRequest, id: string): Promise<{
        orders: {
            id: string;
            status: import(".prisma/client").$Enums.OrderStatus;
            createdAt: Date;
            updatedAt: Date;
            orderNumber: string;
            customerId: string;
            branchId: string;
            totalWeightKg: number;
            totalVolumeM3: number;
            totalPackages: number;
            packageDataStatus: string;
            version: number;
            notes: string | null;
            orderType: import(".prisma/client").$Enums.OrderType;
            selectedPickupPointId: string | null;
            allocatedSourceId: string | null;
            paymentStatus: import(".prisma/client").$Enums.PaymentStatus;
            paymentMethod: string;
            subtotal: import("@prisma/client/runtime/library").Decimal;
            discountAmount: import("@prisma/client/runtime/library").Decimal;
            shippingFee: import("@prisma/client/runtime/library").Decimal;
            totalAmount: import("@prisma/client/runtime/library").Decimal;
            currency: string;
            orderedAt: Date;
            maxSourcesAllowed: number;
            maxDistanceBetweenSourcesKm: number;
            serviceZoneSnapshotId: string | null;
        }[];
    } & {
        id: string;
        createdAt: Date;
        updatedAt: Date;
        userId: string | null;
        phone: string;
        name: string;
        code: string;
        address: string | null;
        email: string | null;
        taxCode: string | null;
        contactPerson: string | null;
    }>;
}
