import { driverDay } from "../../driver-readonly/model";
import type { LiveDetail } from "./task-first";
type Stop = LiveDetail["stops"][number];
type Visit = { id: string; day: string; stops: Stop[] };
export function groupVisits(stops: Stop[]) {
  const visits: Visit[] = [];
  for (const stop of [...stops].sort((a,b) => a.sequence - b.sequence)) {
    const at = stop.plannedArrivalTime ?? stop.plannedDepartureTime ?? stop.arrivedAt ?? stop.departedAt;
    const day = at ? driverDay(new Date(at)) : "";
    const last = visits.at(-1);
    if (last && last.day === day && stop.locationId && last.stops[0].locationId === stop.locationId &&
      stop.stopType !== "DEPOT_END" && stop.stopType !== "DEPOT_START") last.stops.push(stop);
    else visits.push({ id: stop.id, day, stops: [stop] });
  }
  return visits;
}
