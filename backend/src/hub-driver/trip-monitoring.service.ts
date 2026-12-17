import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Principal, tripFilter } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { HubCommandService, hubJson } from '../hub/hub-command.service';
import { hubExecutionTripFilter } from '../hub/hub-access';
import { monitoringScope } from '../trip-monitoring/monitoring-scope';
import { publishHubTripUpdate } from '../hub/hub-trip-updates';
import { OutboxService } from '../common/services/outbox.service';
import { PrivateDriverProofStorage } from './private-proof-storage';
import { verifyPhoto } from './photo-validation';
import { maxDriverPhotoBytes } from './driver.dto';
import { incidentPage, IncidentPage, ProofQuery, ReportInboxQuery, TripIncidentAction } from './trip-incidents';

const snapshot = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead } as const;
const missing = () => new NotFoundException({ code:'DRIVER_PROOF_NOT_FOUND' });

async function trip(tx: Prisma.TransactionClient, user: Principal, id: string, write = false) {
  const access = write ? tripFilter(user, 'trips.publish') : monitoringScope(user);
  const result = await tx.trip.findFirst({ where:{ id, AND:[access, hubExecutionTripFilter] }, select:{id:true,version:true} });
  if (!result) throw new NotFoundException({code:'TRIP_NOT_FOUND'});
  return result;
}

function proofs(tripId: string, q?: ProofQuery, historical = false): Prisma.DriverPackageProofWhereInput {
  return { uploadStatus:'UPLOADED', executionSession:{tripId}, allocation:{tripId},
    stopTaskId:q?.taskId, packageId:q?.packageId,
    package:{packageCode:q?.packageCode ? {contains:q.packageCode, mode:'insensitive'} : undefined},
    stopTask:{tripStop:{tripId},tripStopId:q?.stopId,action:q?.action},
    purpose:q?.purpose,
    AND: [{OR:[{purpose:'HANDOVER'}, {purpose:'INCIDENT',incidentEvents:{some:{action:'DRIVER_REPORTED',incident:{stop:{tripId}}}}}]}],
    ...(historical || q?.view === 'HISTORY' ? {} : q ? {replacement:null} : { OR:[{replacement:null},{incidentEvents:{some:{action:'DRIVER_REPORTED',incident:{stop:{tripId}}}}}] }) };
}
const relations = {
  stopTask:{select:{tripStopId:true, action:true, packageId:true, allocationId:true, tripStop:{select:{sequence:true}}}},
  allocation:{select:{packageId:true}},
} satisfies Prisma.DriverPackageProofSelect;
function validate(row: Prisma.DriverPackageProofGetPayload<{select:typeof relations}> & {packageId:string; allocationId:string}) {
  if (row.stopTask.allocationId !== row.allocationId || row.allocation.packageId !== row.packageId ||
    (row.stopTask.packageId !== null && row.stopTask.packageId !== row.packageId)) throw missing();
}

@Injectable()
export class TripMonitoringService {
  constructor(private readonly db: PrismaService, private readonly commands: HubCommandService,
    private readonly outbox: OutboxService, private readonly storage: PrivateDriverProofStorage) {}

  photos(user: Principal, tripId: string, q: ProofQuery) {
    return this.db.$transaction(async tx => {
      await trip(tx,user,tripId);
      const where = proofs(tripId,q);
      const total = await tx.driverPackageProof.count({where});
      const rows = await tx.driverPackageProof.findMany({where, orderBy:[{uploadedAt:'desc'},{id:'desc'}],
        skip:(q.page-1)*q.pageSize, take:q.pageSize, select:{...relations, id:true, stopTaskId:true, packageId:true, purpose:true, replacement:{select:{id:true}},
          executionSession:{select:{assignment:{select:{driver:{select:{fullName:true}}}}}},
          incidentEvents:{where:{action:'DRIVER_REPORTED',incident:{stop:{tripId}}},orderBy:{occurredAt:'asc'},
            select:{id:true,note:true,observedAt:true,occurredAt:true}},
          package:{select:{packageCode:true}}, allocationId:true, mediaType:true, sizeBytes:true, capturedAt:true, uploadedAt:true} });
      return {page:q.page,pageSize:q.pageSize,total,items:rows.map(row=>{
        validate(row);
        const {stopTask,package:pkg,mediaType,id,stopTaskId,packageId,allocationId,sizeBytes,capturedAt,uploadedAt} = row;
        return {id,stopTaskId,packageId,allocationId,sizeBytes,capturedAt,uploadedAt,tripId, purpose:row.purpose, driverName:row.executionSession.assignment.driver.fullName,
          incidentEvents:row.incidentEvents, stopId:stopTask.tripStopId, sequence:stopTask.tripStop.sequence, action:stopTask.action,
          packageCode:pkg.packageCode,mime:mediaType,isCurrent:!row.replacement};
      })};
    }, snapshot);
  }

  async content(user: Principal, tripId: string, id: string, historical = false) {
    const row = await this.db.$transaction(async tx => {
      await trip(tx,user,tripId);
      const photo = await tx.driverPackageProof.findFirst({where:{...proofs(tripId,undefined,historical),id},
        select:{...relations, packageId:true, allocationId:true, storageKey:true, mediaType:true, sizeBytes:true, sha256:true,
          replacement:{select:{id:true}}, incidentEvents:{where:{action:'DRIVER_REPORTED'},select:{incident:{select:{stopId:true,packageId:true}}}}}});
      if (!photo) throw missing();
      validate(photo);
      if (!historical && photo.replacement && !photo.incidentEvents.some(({incident})=>incident.stopId===photo.stopTask.tripStopId &&
        incident.packageId===photo.packageId)) throw missing();
      return photo;
    },snapshot);
    try {
      const bytes = await this.storage.read(row.storageKey);
      verifyPhoto(bytes,{size:row.sizeBytes,mime:row.mediaType,sha256:row.sha256},maxDriverPhotoBytes);
      return {bytes,mime:row.mediaType};
    } catch { throw new ServiceUnavailableException({code:'DRIVER_PROOF_UNAVAILABLE'}); }
  }

  inbox(user: Principal, q: ReportInboxQuery) {
    return this.db.$transaction(async tx => {
      const text = q.search?.trim();
      const match = {contains: text, mode: 'insensitive'} as const;
      const scope: Prisma.TripIncidentWhereInput = {
        trip: { AND: [monitoringScope(user, q.branchId), hubExecutionTripFilter] },
        ...(text ? { OR: [{trip:{tripNumber:match}}, {vehicle:{plateNumber:match}},
          {assignment:{driver:{fullName:match}}}] } : {}),
        kind: q.kind,
      };
      const totals = await tx.tripIncident.groupBy({
        by: ['status', 'kind', 'continuation'], where: scope, _count: true,
      });
      const counts = { open: 0, acknowledged: 0, resolved: 0, urgent: 0 };
      for (const group of totals) {
        if (group.status === 'OPEN') counts.open += group._count;
        if (group.status === 'ACKNOWLEDGED') counts.acknowledged += group._count;
        if (group.status === 'RESOLVED') counts.resolved += group._count;
        if (group.status !== 'RESOLVED' && (group.kind === 'ACCIDENT' || group.continuation === 'STOP_REQUIRED')) {
          counts.urgent += group._count;
        }
      }
      const AND: Prisma.TripIncidentWhereInput[] = [scope];
      if (q.priority) AND.push({status: {in: ['OPEN', 'ACKNOWLEDGED']}});
      if (q.priority === 'URGENT') AND.push({OR: [{kind:'ACCIDENT'}, {continuation:'STOP_REQUIRED'}]});
      return { ...await incidentPage(tx, { AND }, q, true), counts };
    }, snapshot);
  }

  reports(user: Principal, tripId: string, q: IncidentPage) {
    return this.db.$transaction(async tx=>{
      await trip(tx,user,tripId);
      return incidentPage(tx,{tripId},q,true);
    },snapshot);
  }

  respond(user: Principal, tripId: string, id: string, dto: TripIncidentAction, key?: string) {
    return this.commands.run(user,'TRIP_INCIDENT_ACTION',key,{tripId,id,...dto},
      async (tx,current)=>{ await trip(tx,current,tripId,true); },
      async (tx,commandId,current)=>{
        await tx.$queryRaw`SELECT id FROM trips WHERE id=${tripId} FOR SHARE`;
        const scoped = await trip(tx,current,tripId,true);
        const ack = dto.action==='ACKNOWLEDGE';
        const now = new Date();
        const changed = await tx.tripIncident.updateMany({where:{id,tripId,version:dto.version,status:ack?'OPEN':'ACKNOWLEDGED'},
          data:{version:{increment:1},...(ack?{status:'ACKNOWLEDGED',acknowledgedAt:now}:{status:'RESOLVED',resolvedAt:now})}});
        if (!changed.count) {
          if (!await tx.tripIncident.findFirst({where:{id,tripId},select:{id:true}})) throw new NotFoundException();
          throw new ConflictException({code:'VERSION_CONFLICT'});
        }
        const event = await tx.tripIncidentEvent.create({data:{incidentId:id,commandId,actorId:current.id,version:dto.version+1,
          action:dto.action,driverMessage:dto.driverMessage.trim(),occurredAt:now},
          select:{id:true,incident:{select:{id:true,status:true,version:true,acknowledgedAt:true,resolvedAt:true}}}});
        await publishHubTripUpdate(this.outbox,tx,scoped,false);
        return hubJson({...event.incident,eventId:event.id,commandId});
      });
  }
}
