import { Module } from '@nestjs/common';
import { RoutingController } from './routing.controller';
import { MapboxService } from './mapbox.service';

@Module({
  controllers: [RoutingController],
  providers: [MapboxService],
  exports: [MapboxService],
})
export class MapboxModule {}
