import { Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
export declare class CustomersService {
    private prisma;
    constructor(prisma: PrismaService);
    findAll(user: Principal, branchId?: string): Promise<({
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
    findOne(id: string, user: Principal): Promise<{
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
