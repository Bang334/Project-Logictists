import { Prisma } from '@prisma/client';
import { CreateOrderDto } from './dto/create-order.dto';
export declare const orderInclude: {
    branch: {
        select: {
            id: true;
            code: true;
            name: true;
        };
    };
    customer: {
        select: {
            id: true;
            code: true;
            name: true;
            phone: true;
        };
    };
    stops: {
        orderBy: {
            sequence: "asc";
        };
    };
    items: {
        include: {
            packages: {
                orderBy: {
                    packageCode: "asc";
                };
                include: {
                    custodyLocation: {
                        select: {
                            id: true;
                            code: true;
                            name: true;
                            address: true;
                            latitude: true;
                            longitude: true;
                        };
                    };
                };
            };
        };
        orderBy: {
            createdAt: "asc";
        };
    };
    charges: {
        where: {
            chargeType: string;
            status: {
                in: string[];
            };
        };
        select: {
            id: true;
            amount: true;
            status: true;
        };
    };
};
export type OrderRecord = Prisma.OrderGetPayload<{
    include: typeof orderInclude;
}>;
export declare function orderFieldError(field: string, message: string): never;
export declare function validateOrderInput(dto: CreateOrderDto, _confirmed: boolean): void;
export declare function assertPackageManifest(order: {
    packageDataStatus: string;
    items: Array<{
        quantity: number;
        packages: Array<{
            lengthMm: number;
            widthMm: number;
            heightMm: number;
            weightG: bigint;
        }>;
    }>;
}): void;
export declare function assertDispatchableOrder(order: {
    orderType?: string;
    status: string;
    packageDataStatus: string;
    stops: Array<{
        type: string;
        windowBasis: string | null;
        windowStart: Date | null;
        windowEnd: Date | null;
        serviceDurationMinutes: number;
    }>;
    items: Array<{
        quantity: number;
        packages: Array<{
            status: string;
            lengthMm: number;
            widthMm: number;
            heightMm: number;
            weightG: bigint;
        }>;
    }>;
}): void;
export declare function serializeOrder(order: OrderRecord): {
    operationalTimezone: string;
    items: {
        packages: {
            weightG: string;
            orderId: string;
            pickupStopId: string | null | undefined;
            deliveryStopId: string | null | undefined;
            custodyLocation: {
                id: string;
                name: string;
                code: string;
                address: string;
                latitude: number;
                longitude: number;
            } | null;
            id: string;
            status: import(".prisma/client").$Enums.PackageStatus;
            createdAt: Date;
            updatedAt: Date;
            version: number;
            orderItemId: string | null;
            releasedAt: Date | null;
            packageCode: string;
            lengthMm: number;
            widthMm: number;
            heightMm: number;
            cargoKind: import(".prisma/client").$Enums.CargoKind;
            allowUpperTier: boolean;
            noTopLoadRequested: boolean;
            maxTopLoadG: number | null;
            allowedOrientations: Prisma.JsonValue | null;
            requiredTemperature: import(".prisma/client").$Enums.CargoTemperature | null;
            cargoGroup: string | null;
            incompatibleCargoGroups: string[];
            requiresLiftEquipment: boolean;
            measurementSource: string;
            measuredAt: Date | null;
            holdingSlot: string | null;
            arrivedAtPickupPointAt: Date | null;
            custodyLocationId: string | null;
            returnedToHubAt: Date | null;
            deliveryAttemptCount: number;
            fulfillmentGroupId: string | null;
            measuredByUserId: string | null;
        }[];
        id: string;
        createdAt: Date;
        orderId: string;
        sku: string | null;
        description: string;
        packageType: string;
        quantity: number;
        weightKg: number;
        lengthCm: number | null;
        widthCm: number | null;
        heightCm: number | null;
        volumeM3: number;
        skuId: string | null;
        unitPrice: Prisma.Decimal;
        lineTotal: Prisma.Decimal;
    }[];
    totalPackages: number;
    totalWeightG: string;
    totalVolumeMm3: string;
    protectionFeeVnd: number;
    customer: {
        id: string;
        phone: string;
        name: string;
        code: string;
    };
    branch: {
        id: string;
        name: string;
        code: string;
    };
    stops: {
        id: string;
        createdAt: Date;
        orderId: string;
        address: string;
        latitude: number;
        longitude: number;
        locationId: string | null;
        sequence: number;
        contactName: string;
        contactPhone: string;
        type: import(".prisma/client").$Enums.StopType;
        windowBasis: string | null;
        windowStart: Date | null;
        windowEnd: Date | null;
        serviceDurationMinutes: number;
    }[];
    id: string;
    status: import(".prisma/client").$Enums.OrderStatus;
    createdAt: Date;
    updatedAt: Date;
    orderNumber: string;
    customerId: string;
    branchId: string;
    totalWeightKg: number;
    totalVolumeM3: number;
    packageDataStatus: string;
    version: number;
    notes: string | null;
    orderType: import(".prisma/client").$Enums.OrderType;
    selectedPickupPointId: string | null;
    allocatedSourceId: string | null;
    paymentStatus: import(".prisma/client").$Enums.PaymentStatus;
    paymentMethod: string;
    subtotal: Prisma.Decimal;
    discountAmount: Prisma.Decimal;
    shippingFee: Prisma.Decimal;
    totalAmount: Prisma.Decimal;
    currency: string;
    orderedAt: Date;
    maxSourcesAllowed: number;
    maxDistanceBetweenSourcesKm: number;
    serviceZoneSnapshotId: string | null;
} | {
    operationalTimezone: string;
    items: {
        packages: {
            weightG: string;
            orderId: string;
            pickupStopId: string | null | undefined;
            deliveryStopId: string | null | undefined;
            custodyLocation: {
                id: string;
                name: string;
                code: string;
                address: string;
                latitude: number;
                longitude: number;
            } | null;
            id: string;
            status: import(".prisma/client").$Enums.PackageStatus;
            createdAt: Date;
            updatedAt: Date;
            version: number;
            orderItemId: string | null;
            releasedAt: Date | null;
            packageCode: string;
            lengthMm: number;
            widthMm: number;
            heightMm: number;
            cargoKind: import(".prisma/client").$Enums.CargoKind;
            allowUpperTier: boolean;
            noTopLoadRequested: boolean;
            maxTopLoadG: number | null;
            allowedOrientations: Prisma.JsonValue | null;
            requiredTemperature: import(".prisma/client").$Enums.CargoTemperature | null;
            cargoGroup: string | null;
            incompatibleCargoGroups: string[];
            requiresLiftEquipment: boolean;
            measurementSource: string;
            measuredAt: Date | null;
            holdingSlot: string | null;
            arrivedAtPickupPointAt: Date | null;
            custodyLocationId: string | null;
            returnedToHubAt: Date | null;
            deliveryAttemptCount: number;
            fulfillmentGroupId: string | null;
            measuredByUserId: string | null;
        }[];
        id: string;
        createdAt: Date;
        orderId: string;
        sku: string | null;
        description: string;
        packageType: string;
        quantity: number;
        weightKg: number;
        lengthCm: number | null;
        widthCm: number | null;
        heightCm: number | null;
        volumeM3: number;
        skuId: string | null;
        unitPrice: Prisma.Decimal;
        lineTotal: Prisma.Decimal;
    }[];
    totalWeightG: null;
    totalVolumeMm3: null;
    protectionFeeVnd: number;
    customer: {
        id: string;
        phone: string;
        name: string;
        code: string;
    };
    branch: {
        id: string;
        name: string;
        code: string;
    };
    stops: {
        id: string;
        createdAt: Date;
        orderId: string;
        address: string;
        latitude: number;
        longitude: number;
        locationId: string | null;
        sequence: number;
        contactName: string;
        contactPhone: string;
        type: import(".prisma/client").$Enums.StopType;
        windowBasis: string | null;
        windowStart: Date | null;
        windowEnd: Date | null;
        serviceDurationMinutes: number;
    }[];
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
    subtotal: Prisma.Decimal;
    discountAmount: Prisma.Decimal;
    shippingFee: Prisma.Decimal;
    totalAmount: Prisma.Decimal;
    currency: string;
    orderedAt: Date;
    maxSourcesAllowed: number;
    maxDistanceBetweenSourcesKm: number;
    serviceZoneSnapshotId: string | null;
};
