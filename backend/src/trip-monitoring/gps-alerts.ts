import { monitoringScope } from './monitoring-scope';
import { ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { GpsAlert, Prisma } from '@prisma/client';
import { Principal, tripFilter } from '../auth/access';
import { HubCommandService, hubJson } from '../hub/hub-command.service';
import { hubExecutionTripFilter } from '../hub/hub-access';
import { driverIdentity, hubTripWhere } from '../hub-driver/driver.scope';
import { PrismaService, READ_REPEATABLE_TX_OPTIONS } from '../prisma/prisma.service';
import { activeOwner, closeReason, gpsHealthFor, gpsReadings } from './gps-health';

const select = {
  id:true,status:true,vehicle:{select:{id:true}},
  assignments:{where:{role:'PRIMARY'},select:{id:true,status:true,role:true,actualEndTime:true,respondedAt:true,driver:{select:{id:true}}}},
} satisfies Prisma.TripSelect;
type Tx = Prisma.TransactionClient;
type Action = 'ACK'|'REMIND'|'SEEN';

async function record(db:Tx, alert:GpsAlert, action:Action|'AUTO_REMIND'|'ESCALATE'|'CLOSE', occurredAt:Date, actorId?:string) {
  await db.gpsAlertEvent.create({data:{ alertId:alert.id, version:alert.version, action,
    occurredAt, actorId, level:alert.level, reason:alert.closeReason ?? alert.reason }});
}

// Serialize the worker and commands without taking an exclusive lock on operational trip data.
async function lock(db:Tx,id:string) {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(4278, hashtext(${id}))`;
  await db.$queryRaw`SELECT id FROM trips WHERE id=${id} FOR SHARE`;
}

export async function scanGpsAlerts(prisma:PrismaService) {
  const candidates = await prisma.trip.findMany({ where:{OR:[
    {status:'IN_PROGRESS',AND:[hubExecutionTripFilter]}, {gpsAlerts:{some:{closedAt:null}}},
  ]},select:{id:true},orderBy:{id:'asc'} });
  for (let i=0;i<candidates.length;i+=40) {
    const batch = candidates.slice(i,i+40).map(t=>t.id);
    await prisma.$transaction(async db=>{
      // Bound orphaned worker transactions at PostgreSQL, even if the client disappears.
      await db.$executeRaw`SET LOCAL idle_in_transaction_session_timeout = '5s'`;
      await db.$executeRaw`SET LOCAL lock_timeout = '750ms'`;
      await db.$executeRaw`SET LOCAL statement_timeout = '5s'`;
      const [guard] = await db.$queryRaw<{ok:boolean}[]>`SELECT pg_try_advisory_xact_lock(4278,0) AS ok`;
      if (!guard.ok) return;
      // Give operational commands priority. Never process skipped trips as missing or closed.
      const locked = await db.$queryRaw<{id:string}[]>`
        SELECT id FROM trips WHERE id IN (${Prisma.join(batch)})
          AND pg_try_advisory_xact_lock(4278,hashtext(id))
        ORDER BY id FOR SHARE SKIP LOCKED`;
      if (!locked.length) return;
      const ids = locked.map(t=>t.id);
      const trips = await db.trip.findMany({where:{id:{in:ids}},select});
      const eligible = await db.trip.findMany({where:{id:{in:ids},AND:[hubExecutionTripFilter]},select:{id:true}});
      const states = await gpsReadings(db,trips.filter(t=>eligible.some(e=>e.id===t.id)));
      const opened = await db.gpsAlert.findMany({where:{tripId:{in:ids},closedAt:null}});
      for(const t of trips) {
        const state = states.get(t.id);
        const now = state?.asOf ?? new Date();
        const existing = opened.find(a=>a.tripId===t.id);
        if(existing) {
          const reason = closeReason(t,state,existing);
          if(reason) {
            const closed = await db.gpsAlert.update({where:{id:existing.id},data:{
              version:{increment:1},closedAt:now,closeReason:reason}});
            await record(db,closed,'CLOSE',now);
          } else {
            if(state && 'ageSec' in state && state.level==='HIGH' && existing.level==='WARNING') {
              const next = await db.gpsAlert.update({where:{id:existing.id},data:{
                version:{increment:1},level:'HIGH',reason:state.reason ?? existing.reason}});
              await record(db,next,'ESCALATE',now);
            }
            continue;
          }
        }
        const owner = activeOwner(t);
        if(!owner || !state || !('ageSec' in state) || !['WARNING','HIGH'].includes(state.level)) continue;
        const alert = await db.gpsAlert.create({data:{tripId:t.id,assignmentId:owner.id,vehicleId:t.vehicle.id,
          legStartedAt:state.legStartedAt,openedAt:now,lastReminderAt:now,level:state.level,reason:state.reason ?? 'NO_RECENT_SAMPLE'}});
        await record(db,alert,'AUTO_REMIND',now);
      }
    },{timeout:25000});
  }
}

async function scoped(db:Tx,user:Principal,id:string,driver:boolean) {
  const identity = driver ? await driverIdentity(db,user) : null;
  const branches = user.grants.flatMap(g=>g.role==='TRANSPORT_DISPATCHER' && g.scopeType==='BRANCH' &&
    g.permissions.includes('trips.publish') && g.branchId ? [g.branchId] : []);
  if(!identity && !branches.length) throw new ForbiddenException();
  const where = identity ? hubTripWhere(user,id) : {id,managingBranchId:{in:branches},AND:[tripFilter(user,'trips.publish'),monitoringScope(user),hubExecutionTripFilter]};
  const trip = await db.trip.findFirst({where,select});
  if(!trip || (identity && activeOwner(trip)?.driver.id!==identity.id)) throw new NotFoundException({code:'TRIP_NOT_FOUND'});
  return trip;
}

@Injectable()
export class GpsAlerts implements OnModuleInit,OnModuleDestroy {
  private timer?:NodeJS.Timeout;
  private stopped=false;
  private readonly logger=new Logger(GpsAlerts.name);
  constructor(private readonly prisma:PrismaService,private readonly commands:HubCommandService){}
  onModuleInit(){
    const flag=process.env.TMS_GPS_ALERT_WORKER ?? 'false';
    if(!['true','false'].includes(flag)) throw new Error('Invalid TMS_GPS_ALERT_WORKER');
    if(flag==='true') void this.tick();
  }
  onModuleDestroy(){this.stopped=true;clearTimeout(this.timer);}
  private async tick(){
    const start=Date.now();
    try {await scanGpsAlerts(this.prisma);}
    catch(error){this.logger.error('GPS alert scan failed: '+(error instanceof Error ? error.name : 'unknown'));}
    if(!this.stopped) this.timer=setTimeout(()=>void this.tick(),Math.max(1000,30000-(Date.now()-start)));
  }
  read(user:Principal,tripId:string){
    return this.prisma.$transaction(async db=>{
      const trip=await scoped(db,user,tripId,true);
      const h=(await gpsHealthFor(db,[trip])).get(tripId);
      if(!h || !('alertId' in h) || !h.alertId) return {alert:null};
      const {alertId,version,level,reason,ageSec,lastReminderAt,driverSeenAt}=h;
      return {alert:{alertId,version,level,reason,ageSec,lastReminderAt,driverSeenAt}};
    },READ_REPEATABLE_TX_OPTIONS);
  }
  act(user:Principal,tripId:string,alertId:string,action:Action,version:number,key?:string){
    const driver=action==='SEEN';
    return this.commands.run(user,'GPS_ALERT_ACTION',key,{tripId,alertId,action,version},
      async(db,current)=>{await scoped(db,current,tripId,driver);},
      async(db,_command,current)=>{
        await lock(db,tripId);
        const trip=await scoped(db,current,tripId,driver);
        const prior=await db.gpsAlert.findFirst({where:{id:alertId,tripId}});
        if(!prior || (driver && prior.assignmentId!==activeOwner(trip)?.id)) throw new NotFoundException({code:'ALERT_NOT_FOUND'});
        const state=(await gpsReadings(db,[trip])).get(tripId);
        if(prior.closedAt || closeReason(trip,state,prior)) throw new ConflictException({code:'ALERT_CLOSED'});
        if(prior.version!==version) throw new ConflictException({code:'VERSION_CONFLICT'});
        const now=new Date();
        const remaining=Math.ceil((+prior.lastReminderAt+300000-+now)/1000);
        if(action==='REMIND' && remaining>0) throw new HttpException({code:'REMINDER_COOLDOWN',retryAfterSeconds:remaining},429);
        const existing=action==='ACK'?prior.dispatcherAckAt:action==='SEEN'?prior.driverSeenAt:null;
        if(existing) return hubJson({alertId,version,action,occurredAt:existing});
        const changes=action==='REMIND'?{lastReminderAt:now,driverSeenAt:null}:action==='ACK'?{dispatcherAckAt:now}:{driverSeenAt:now};
        const next=await db.gpsAlert.update({where:{id:alertId},data:{...changes,version:{increment:1}}});
        await record(db,next,action,now,current.id);
        return hubJson({alertId,version:next.version,action,occurredAt:now});
      });
  }
}
