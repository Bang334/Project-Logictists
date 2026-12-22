import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { HubCommandService } from './hub-command.service';
import { HubOrdersService } from './hub-orders.service';
import { WarehousesService } from './warehouses.service';
import { HubExecutionService } from './hub-execution.service';
import { HubNetworkService } from './hub-network.service';
import { HubNetworkController } from './hub-network.controller';
import { HubDriverIncidentReportsController, HubExecutionController, HubIncidentsController, HubOrdersController, HubVehicleTypesController, WarehousesController } from './hub.controller';
import { HubIncidentsService } from './hub-incidents.service';
import { MapboxModule } from '../mapbox/mapbox.module';
import { PublicOrderTrackingController, PublicOrderTrackingService } from './public-order-tracking';
import { CounterOrdersController } from './counter-orders.controller';

@Module({ imports: [OrdersModule, MapboxModule], controllers: [HubOrdersController, WarehousesController, HubExecutionController, HubVehicleTypesController, HubNetworkController, HubIncidentsController, HubDriverIncidentReportsController, PublicOrderTrackingController, CounterOrdersController],
  providers: [HubCommandService, HubOrdersService, WarehousesService, HubExecutionService, HubNetworkService, HubIncidentsService, PublicOrderTrackingService],
  exports: [HubExecutionService] })
export class HubModule {}
