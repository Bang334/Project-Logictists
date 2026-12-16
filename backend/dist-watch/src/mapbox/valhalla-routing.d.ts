import type { DirectionsResult, RoadMatrixResult } from './mapbox.service';
export declare const VALHALLA_AUTO_TOP_SPEED_KPH = 100;
export declare const VALHALLA_AUTO_COSTING_OPTIONS: {
    readonly auto: {
        readonly top_speed: 100;
    };
};
type Coordinate = [number, number];
export declare function simplifyLegCoordinates(points: Coordinate[], toleranceDeg?: number): Coordinate[];
export declare class ValhallaRouting {
    private readonly baseUrl;
    readonly profile = "auto";
    constructor(baseUrl: string);
    private post;
    route(points: Coordinate[], signal?: AbortSignal): Promise<DirectionsResult>;
    matrix(points: Coordinate[], signal?: AbortSignal, base?: RoadMatrixResult): Promise<RoadMatrixResult>;
}
export {};
