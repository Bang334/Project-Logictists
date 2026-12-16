import { TripEndpointDto } from './create-trip.dto';
export declare class UpdateTripPlanDto {
    expectedVersion: number;
    vehicleId: string;
    driverId: string;
    plannedStartTime: string;
    plannedEndTime: string;
    startLocation: TripEndpointDto;
    endLocation: TripEndpointDto;
    orderedStopIds: string[];
    notes?: string;
}
