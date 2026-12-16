import { ServiceUnavailableException } from '@nestjs/common';
import type { Queue } from 'bullmq';
export declare class MapboxMatrixRateLimitException extends ServiceUnavailableException {
    constructor();
}
export type MapboxRequestOptions = {
    signal?: AbortSignal;
};
export interface GeocodeResult {
    address: string;
    latitude: number;
    longitude: number;
    placeName: string;
}
export interface DirectionsResult {
    distanceKm: number;
    durationMinutes: number;
    geometry: any;
    waypoints: {
        location: [number, number];
        name: string;
    }[];
}
export interface RoadMatrixResult {
    distancesMeters: number[][];
    durationsSeconds: number[][];
}
export declare class MapboxService {
    private readonly redisQueue?;
    private readonly logger;
    private readonly valhalla;
    get routingSource(): {
        provider: 'VALHALLA' | 'MAPBOX';
        profile: string;
    };
    private readonly accessToken;
    private readonly baseUrl;
    private matrixQueue;
    private nextMatrixRequestAt;
    private readonly localMatrixCache;
    constructor(redisQueue?: Queue | undefined);
    private matrixGet;
    private coordCacheKey;
    private getRedisMatrixClient;
    private setLocalMatrixEntry;
    private populateCachedMatrixPairs;
    private persistMatrixPairs;
    geocode(query: string): Promise<GeocodeResult[]>;
    getRoute(coordinates: [number, number][], options?: MapboxRequestOptions): Promise<DirectionsResult>;
    getRoadMatrix(coordinates: [number, number][], options?: MapboxRequestOptions): Promise<RoadMatrixResult>;
    extendRoadMatrix(baseCoordinates: [number, number][], extraCoordinates: [number, number][], base: RoadMatrixResult, options?: MapboxRequestOptions): Promise<RoadMatrixResult>;
    private assertCoordinates;
    private assertMatrixShape;
}
