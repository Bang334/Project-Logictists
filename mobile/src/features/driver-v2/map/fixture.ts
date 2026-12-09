import type { MapScope, PublishedRoute } from "./model";
import type { RouteGeometry } from "./route-geometry";

// Explicit synthetic published geometry for the existing DV3 fixture. No routing service is involved.
const initialRoute: RouteGeometry = {
  type: "MultiLineString",
  coordinates: [
    [[105.78, 21.07], [105.99, 20.94], [106.05, 19.82], [105.86, 18.67], [107.59, 16.47], [108.15, 16.01]],
    [[108.15, 16.01], [108.76, 15.12], [109.23, 13.77], [109.19, 12.26], [108.12, 10.94], [106.7, 10.9]],
  ],
};
const revisedRoute: RouteGeometry = {
  type: "MultiLineString",
  coordinates: [initialRoute.coordinates[0], [[108.15, 16.01], [108.76, 15.12], [108.99, 13.81],
    [108.31, 12.32], [107.71, 11.21], [106.7, 10.9]]],
};

export function publishedRouteFixture(scope: MapScope, seedAt: number, now: number): {
  revision: number; snapshot?: PublishedRoute;
} {
  const revision = now >= seedAt + 120_000 ? 2 : 1;
  if (!["DV1-TRIP-plan-dv3", "DV1-TRIP-plan-dv3-stale"].includes(scope.tripId)) return { revision };
  return {
    revision,
    snapshot: {
      ...scope, publication: "PUBLISHED", routeId: scope.tripId + "-ROUTE", revision,
      snapshotAt: seedAt + (revision - 1) * 120_000,
      geometry: scope.tripId === "DV1-TRIP-plan-dv3-stale"
        ? { type: "LineString", coordinates: [[21.07, 105.78], [106.7, 10.9]] }
        : revision === 1 ? initialRoute : revisedRoute,
    },
  };
}
