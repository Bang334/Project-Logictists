import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { HubCommandService } from './hub-command.service';
import { HubOrdersService } from './hub-orders.service';
import { WarehousesService } from './warehouses.service';
import { HubExecutionService } from './hub-execution.service';
import { HubNetworkService } from './hub-network.service';
import { HubNetworkController } from './hub-network.controller';
import { HubExecutionController, HubOrdersController, HubVehicleTypesController, WarehousesController } from './hub.controller';

@Module({ imports: [OrdersModule], controllers: [HubOrdersController, WarehousesController, HubExecutionController, HubVehicleTypesController, HubNetworkController],
  providers: [HubCommandService, HubOrdersService, WarehousesService, HubExecutionService, HubNetworkService] })
export class HubModule {}
