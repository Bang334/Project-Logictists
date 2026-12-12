import { hubStopTimings } from './hub-stop-timing';

const at = (hour: string) => new Date(`2026-12-06T${hour}:00Z`);
const stop = (arrival: string, departure: string) => ({
  status: 'PENDING', plannedArrivalTime: at(arrival), plannedDepartureTime: at(departure),
  actualArrivalTime: null, actualDepartureTime: null,
});

describe('warehouse stop timing', () => {
  const source = { ...stop('08:30', '09:00'), status: 'COMPLETED', actualArrivalTime: at('08:30'), actualDepartureTime: at('09:30') };
  const target = stop('10:00', '10:15');

  it('propagates delay from a confirmed departure and expires an unconfirmed ETA', () => {
    expect(hubStopTimings([source, target], 'IN_PROGRESS', at('09:45'))[1]).toEqual({
      status: 'AT_RISK', eta: at('10:30'), basedOnDepartureAt: at('09:30'),
    });
    expect(hubStopTimings([source, target, stop('11:00', '11:15')], 'IN_PROGRESS', at('10:31')).slice(1)).toEqual([
      { status: 'ARRIVAL_UNCONFIRMED', eta: null, basedOnDepartureAt: null },
      { status: 'AWAITING_ARRIVAL', eta: null, basedOnDepartureAt: null },
    ]);
  });

  it('uses actual arrival as evidence and waits for a fresh departure before forecasting the next stop', () => {
    const arrived = { ...target, status: 'ARRIVED', actualArrivalTime: at('10:20') };
    expect(hubStopTimings([source, arrived, stop('11:00', '11:15')], 'IN_PROGRESS', at('10:25')).slice(1)).toEqual([
      { status: 'LATE', eta: null, basedOnDepartureAt: null },
      { status: 'AWAITING_ARRIVAL', eta: null, basedOnDepartureAt: null },
    ]);
    expect(hubStopTimings([{ ...arrived, actualArrivalTime: at('10:00') }], 'COMPLETED', at('11:00'))[0]?.status).toBe('ON_TIME');
    expect(hubStopTimings([arrived], 'CANCELLED', at('11:00'))).toEqual([null]);
    expect(hubStopTimings([{ ...arrived, status: 'SKIPPED' }], 'IN_PROGRESS', at('11:00'))).toEqual([null]);
  });

  it('reports included scheduled rest duration in ETA forecast', () => {
    const restBreaks = [{ startAt: at('09:15'), endAt: at('09:45'), durationSec: 1800 }];
    expect(hubStopTimings([source, target], 'IN_PROGRESS', at('09:45'), restBreaks)[1]).toEqual({
      status: 'AT_RISK',
      eta: at('10:30'),
      basedOnDepartureAt: at('09:30'),
      includedRestSec: 1800,
    });
  });
});
