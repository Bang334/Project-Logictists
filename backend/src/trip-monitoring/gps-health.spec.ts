import { health, legStart } from './gps-health';

const now = new Date('2026-12-18T10:30:00Z');
const ago = (s: number) => new Date(+now - 1000*s);
const sample = { tripId:'t', receivedAt:now, active:true, revoked:false, validSampleSession:true };
const from = { sequence:1, locationId:'a', stopType:'LOAD', status:'COMPLETED', actualArrivalTime:ago(900), actualDepartureTime:ago(700) };
const to = { ...from, sequence:3, locationId:'b', status:'PENDING', actualArrivalTime:null, actualDepartureTime:null };
it.each([[120,'OK'],[121,'WATCH'],[299,'WATCH'],[300,'WARNING'],[599,'WARNING'],[600,'HIGH']] as const)(
  'uses measurement age %i even if uploaded now', (age,level) => {
    expect(health(now,ago(900),{...sample,measuredAt:ago(age)}).level).toBe(level);
  });
it('does not restart grace period on renewal, backfill or impossible times',()=>{
  for (const measuredAt of [null,ago(-30),ago(990)]) {
    expect(health(now,ago(600),{...sample,measuredAt})).toMatchObject({level:'HIGH',ageSec:600,lastMeasuredAt:null});
  }
  expect(health(now,ago(299),{...sample,measuredAt:null}).level).toBe('WATCH');
  expect(health(now,ago(300),{...sample,measuredAt:null}).level).toBe('WARNING');
  expect(health(now,ago(800),{...sample,measuredAt:ago(90),active:false})).toMatchObject({level:'WATCH',sessionState:'EXPIRED'});
});
it('uses actual physical visits, not schedule or the first internal task',()=>{
  expect(legStart([from,{...from,sequence:2},to],ago(800),now)).toEqual(ago(700));
  expect(legStart([from,to],ago(50),now)).toEqual(ago(50));
  expect(legStart([from,{...to,actualArrivalTime:ago(10)}],ago(800),now)).toBe('INACTIVE');
  expect(legStart([{...from,actualDepartureTime:null},to],ago(800),now)).toBe('INACTIVE');
  expect(legStart([from,{...to,locationId:'a'}],ago(800),now)).toBe('UNKNOWN');
});
