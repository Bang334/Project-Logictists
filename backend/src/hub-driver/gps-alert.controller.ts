import {Body,Controller,Get,Header,Headers,HttpCode,HttpException,Param,ParseUUIDPipe,Post,Req,Res} from '@nestjs/common';
import {IsIn,IsInt,Min} from 'class-validator';
import type {Response} from 'express';
import {AuthRequest,RequirePermission} from '../auth/access';
import {GpsAlerts} from '../trip-monitoring/gps-alerts';

class Seen {
  @IsInt() @Min(1) version!:number;
}
class DispatchAction extends Seen {
  @IsIn(['ACK','REMIND']) action!:'ACK'|'REMIND';
}

@Controller()
export class GpsAlertController {
  constructor(private readonly alerts:GpsAlerts) {}

  @Get('hub/driver/assignments/:tripId/gps-alert')
  @RequirePermission('authenticated') @Header('Cache-Control','private, no-store')
  read(@Req() req:AuthRequest,@Param('tripId',ParseUUIDPipe) tripId:string) {
    return this.alerts.read(req.user,tripId);
  }

  @Post('hub/driver/assignments/:tripId/gps-alerts/:alertId/seen')
  @HttpCode(200) @RequirePermission('authenticated')
  seen(@Req() req:AuthRequest,@Param('tripId',ParseUUIDPipe) tripId:string,@Param('alertId',ParseUUIDPipe) alertId:string,
    @Body() dto:Seen,@Headers('idempotency-key') key?:string) {
    return this.alerts.act(req.user,tripId,alertId,'SEEN',dto.version,key);
  }

  @Post('trip-monitoring/:tripId/gps-alerts/:alertId/actions')
  @HttpCode(200) @RequirePermission('trips.publish')
  async dispatch(@Req() req:AuthRequest,@Param('tripId',ParseUUIDPipe) tripId:string,@Param('alertId',ParseUUIDPipe) alertId:string,
    @Body() dto:DispatchAction,@Res({passthrough:true}) res:Response,@Headers('idempotency-key') key?:string) {
    try {return await this.alerts.act(req.user,tripId,alertId,dto.action,dto.version,key);}
    catch(error) {
      if(error instanceof HttpException && error.getStatus()===429) {
        const body=error.getResponse();
        if(typeof body==='object' && 'retryAfterSeconds' in body) res.setHeader('Retry-After',String(body.retryAfterSeconds));
      }
      throw error;
    }
  }
}
