import { isDriverCompatibleWithVehicleSlot } from './interprovincial-policy';
type Point = {
    latitude: number;
    longitude: number;
};
type Crew = Parameters<typeof isDriverCompatibleWithVehicleSlot>[0];
type Vehicle = Crew['vehicle'] & {
    depot: Crew['vehicle']['depot'] & Point;
    end_depot?: Point;
    available_start_sec: number;
    available_end_sec: number;
};
type Driver = Crew['driver'] & {
    available_end_sec: number;
    allows_overnight?: boolean;
    initial_weekly_driving_sec?: number;
};
type Order = {
    id: string;
    source_order_id?: string;
    ordered_at_sec?: number;
    order_value_vnd?: number;
    pickup_window_start_sec?: number;
    pickup_window_end_sec?: number;
    delivery_window_end_sec?: number;
    pickup_location: Point;
    delivery_location: Point;
    pickup_service_time_sec: number;
    delivery_service_time_sec: number;
    items?: readonly {
        weight_kg: number;
    }[];
};
export type RollingDispatchSizingOptions = {
    maxPackages?: number;
    hubClusterRadiusKm?: number;
    shiftEndSec?: number;
    nextDispatchSec?: number;
    maxDailyDrivingSec?: number;
    maxWeeklyDrivingSec?: number | null;
    deliveryGraceDays?: number;
    lateDeliveryPenaltyMode?: string;
    lateDeliveryPenaltyValue?: number;
    urgentOrderIds?: ReadonlySet<string>;
};
export declare const ROLLING_CANDIDATE_MULTIPLIER = 2;
export declare const MAX_ROLLING_CANDIDATES = 500;
export declare const MAX_ROLLING_PACKAGES = 4000;
export declare function sizeRollingDispatch(orders: readonly Order[], vehicles: readonly Vehicle[], drivers: readonly Driver[], requiredOrderIds?: ReadonlySet<string>, options?: RollingDispatchSizingOptions): {
    estimatedOrderCount: number;
    orderIds: string[];
};
export {};
