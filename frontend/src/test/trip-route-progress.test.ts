import { expect, it } from 'vitest';
import { buildRouteProfile } from '../utils/geoSimulation';
import { tripRouteProgress } from '../utils/tripRouteProgress';

const point = { longitude:106.01, latitude:10, measuredAt:'2026-12-18T10:00:00Z' };
const route = buildRouteProfile([[106,10],[106.02,10]]);
it('uses length along the segment and rejects uncertain or distant fixes',()=>{
  const match = tripRouteProgress(route,point,[]);
  expect(match.km).toBeCloseTo(route.totalDistanceKm/2);
  expect(match.percent).toBe(50);
  expect(tripRouteProgress(route,{...point,latitude:10.02},[]).percent).toBeUndefined();
  expect(tripRouteProgress(route,{...point,accuracyM:45},[]).percent).toBeUndefined();
  expect(tripRouteProgress(buildRouteProfile([[106,10],[106,10]]),point,[]).percent).toBeUndefined();
});
it('uses actual departure times to distinguish outward and return legs',()=>{
  const roundTrip = buildRouteProfile([[106,10],[106.02,10],[106,10]]);
  const stops = [106,106.02,106].map((longitude,i)=>({sequence:i+1,longitude,latitude:10,status:'PENDING',
    actualArrivalTime:null,actualDepartureTime:i===0?'2026-12-18T09:00:00Z':i===1?'2026-12-18T10:10:00Z':null}));
  expect(tripRouteProgress(roundTrip,point,[]).percent).toBeUndefined();
  expect(tripRouteProgress(roundTrip,point,stops).percent).toBe(25);
  expect(tripRouteProgress(roundTrip,{...point,measuredAt:'2026-12-18T10:15:00Z'},stops).percent).toBe(75);
});
