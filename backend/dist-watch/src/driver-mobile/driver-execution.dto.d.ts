import { FailedDeliveryDto } from './driver-mobile.dto';
export declare const DELIVERY_FAILURE_CATEGORIES: readonly ["CUSTOMER_BUSY", "UNREACHABLE", "REFUSED", "OTHER"];
export type DeliveryFailureCategory = (typeof DELIVERY_FAILURE_CATEGORIES)[number];
export declare class EnhancedFailedDeliveryDto extends FailedDeliveryDto {
    failureCategory?: DeliveryFailureCategory;
    requestedRedeliveryAt?: string;
}
export declare class StartStopDto {
    expectedVersion: number;
    expectedTripVersion: number;
}
export declare class ConfirmTaskDto extends StartStopDto {
    occurredAt?: string;
    notes?: string;
}
export declare class ReturnToHubDto {
    expectedVersion: number;
    expectedTripVersion: number;
    hubLocationId?: string;
    occurredAt?: string;
    notes?: string;
}
