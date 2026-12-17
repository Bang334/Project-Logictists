import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { DriverVersionDto } from './driver.dto';

const kinds = ['VEHICLE_BREAKDOWN', 'ROAD_BLOCKED', 'ACCIDENT', 'DRIVER_ASSISTANCE', 'OTHER'];
export class ReportTripIncident extends DriverVersionDto {
  @IsIn(kinds) kind!: string;
  @IsIn(['CAN_CONTINUE', 'STOP_REQUIRED', 'UNKNOWN']) continuation!: string;
  @IsString() @MaxLength(2000) @Matches(/\S/) note!: string;
  @IsOptional() @IsString() @MaxLength(250) locationNote?: string;
  @IsISO8601({strict:true, strictSeparator:true}) @Matches(/(Z|[+-]\d\d:\d\d)$/) observedAt!: string;
}

export class TripIncidentAction {
  @IsIn(['ACKNOWLEDGE', 'RESOLVE']) action!: 'ACKNOWLEDGE' | 'RESOLVE';
  @IsInt() @Min(1) @Max(3) version!: number;
  @IsString() @MaxLength(2000) @Matches(/\S/) driverMessage!: string;
}

class Page {
  @Type(() => Number) @IsInt() @Min(1) @Max(100000) page = 1;
  @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 20;
}
export class ProofQuery extends Page {
  @IsOptional() @IsIn(['HISTORY']) view?: 'HISTORY';
  @IsOptional() @IsIn(['HANDOVER','INCIDENT']) purpose?: 'HANDOVER' | 'INCIDENT';
  @IsOptional() @IsUUID() stopId?: string;
  @IsOptional() @IsUUID() taskId?: string;
  @IsOptional() @IsUUID() packageId?: string;
  @IsOptional() @IsString() @MaxLength(100) packageCode?: string;
  @IsOptional() @IsIn(['LOAD','UNLOAD']) action?: 'LOAD' | 'UNLOAD';
}
export class IncidentPage extends Page {
  @IsOptional() @IsIn(['OPEN','ACKNOWLEDGED','RESOLVED']) status?: string;
  @IsOptional() @IsIn(kinds) kind?: string;
}

export class ReportInboxQuery extends IncidentPage {
  @IsOptional() @IsUUID() branchId?: string;
  @IsOptional() @IsIn(['ACTIVE', 'URGENT']) priority?: 'ACTIVE' | 'URGENT';
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}

export async function incidentPage(tx: Prisma.TransactionClient, scope: Prisma.TripIncidentWhereInput, q: IncidentPage, web = false) {
  const where = { ...scope, status: q.status, kind: q.kind };
  const total = await tx.tripIncident.count({ where });
  const rows = await tx.tripIncident.findMany({ where, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    orderBy: [{receivedAt:'desc'}, {id:'desc'}],
    select: { id:true, tripId:true, kind:true, continuation:true, note:true, locationNote:true, observedAt:true,
      receivedAt:true, status:true, version:true, acknowledgedAt:true, resolvedAt:true,
      ...(web ? { vehicle:{ select:{ plateNumber:true } }, assignment:{ select:{ driver:{select:{fullName:true}} } },
        trip:{ select:{tripNumber:true, managingBranchId:true, managingBranch:{select:{name:true}}} } } : {}),
      events:{ orderBy:{ version:'desc' }, take:1, select:{ driverMessage:true } } } });
  return { page:q.page, pageSize:q.pageSize, total, items: rows.map(({events,...row}) =>
    ({...row, latestDriverMessage: events[0]?.driverMessage ?? null})) };
}

export function incidentTime(value: string, started: Date, now: Date, tolerance: number) {
  const time = new Date(value);
  if (!Number.isFinite(+time) || time < started || +time > +now + tolerance)
    throw new BadRequestException({code:'INVALID_INCIDENT_TIME'});
  return time;
}
