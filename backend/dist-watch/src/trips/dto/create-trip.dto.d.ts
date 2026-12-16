export declare class TripEndpointDto {
    address: string;
    latitude: number;
    longitude: number;
}
export declare class TripStopInputDto {
    orderId: string;
    orderStopId: string;
}
export declare class CreateTripDto {
    branchId?: string;
    idempotencyKey: string;
    vehicleId: string;
    driverId: string;
    plannedStartTime: string;
    plannedEndTime: string;
    startLocation: TripEndpointDto;
    endLocation: TripEndpointDto;
    orderIds: string[];
    orderedStopIds?: string[];
    notes?: string;
}
