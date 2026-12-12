interface StopTimingSource {
  status: string;
  plannedArrivalTime: Date | null;
  plannedDepartureTime: Date | null;
  actualArrivalTime: Date | null;
  actualDepartureTime: Date | null;
}

export interface StopRestBreak {
  startAt: Date;
  endAt: Date;
  durationSec: number;
}

/** Forecast from the last confirmed departure and the remaining planned time (including scheduled rest breaks). */
export function hubStopTimings(
  stops: readonly StopTimingSource[],
  tripStatus: string,
  now: Date,
  restBreaks: readonly StopRestBreak[] = [],
) {
  let departure: { actual: Date; planned: Date } | null = null;
  return stops.map(stop => {
    const planned = stop.plannedArrivalTime;
    if (stop.status === 'SKIPPED' || tripStatus === 'CANCELLED') return null;
    const arrival = stop.actualArrivalTime;
    if (arrival || stop.actualDepartureTime) {
      departure = stop.actualDepartureTime && stop.plannedDepartureTime && stop.actualDepartureTime <= now
        ? { actual: stop.actualDepartureTime, planned: stop.plannedDepartureTime } : null;
    }
    if (!planned) { departure = null; return null; }
    if (arrival) return { status: arrival > planned ? 'LATE' : 'ON_TIME', eta: null, basedOnDepartureAt: null };
    if (stop.actualDepartureTime || !['DISPATCHED', 'IN_PROGRESS'].includes(tripStatus)) return null;
    const forecast = tripStatus === 'IN_PROGRESS' && departure && planned >= departure.planned
      ? new Date(+departure.actual + (+planned - +departure.planned)) : null;
    if (forecast && forecast < now) departure = null;
    const eta = forecast && departure ? forecast : null;
    const includedRestSec = eta && departure
      ? restBreaks.reduce((sum, br) => {
          const overlapStart = Math.max(+departure!.planned, +br.startAt);
          const overlapEnd = Math.min(+planned, +br.endAt);
          return overlapEnd > overlapStart ? sum + Math.round((overlapEnd - overlapStart) / 1000) : sum;
        }, 0)
      : 0;
    const status = eta && eta > planned ? 'AT_RISK' : now > planned ? 'ARRIVAL_UNCONFIRMED' : 'AWAITING_ARRIVAL';
    return {
      status,
      eta,
      basedOnDepartureAt: eta ? departure?.actual ?? null : null,
      ...(includedRestSec > 0 ? { includedRestSec } : {}),
    };
  });
}
