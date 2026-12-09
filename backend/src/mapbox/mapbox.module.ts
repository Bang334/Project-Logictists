import { Module } from '@nestjs/common';
import { MapboxService } from './mapbox.service';
import { RoutingController } from './routing.controller';

@Module({
  controllers: [RoutingController],
  providers: [MapboxService],
  exports: [MapboxService],
})
export class MapboxModule {}
