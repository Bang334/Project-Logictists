import { AuthRequest } from '../auth/access';
import { MapboxService } from './mapbox.service';
export declare class RoutingController {
    private readonly routing;
    constructor(routing: MapboxService);
    route(req: AuthRequest, coordinates: unknown): Promise<import("./mapbox.service").DirectionsResult>;
}
