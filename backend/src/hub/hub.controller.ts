import { Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { AuthRequest, RequirePermission } from '../auth/access';
import { HubOrdersService } from './hub-orders.service';
import { WarehousesService } from './warehouses.service';
import { HubExecutionService } from './hub-execution.service';
import { HubBreakdownReport, HubIncidentCommand, HubIncidentQuery, HubIncidentsService } from './hub-incidents.service';
import { ConfirmHubServiceDto, ConfirmWarehouseReceiptDto, CreateHubOrderDto, CreateServiceRouteDto, CreateWarehouseDto,
  CreateWarehouseReceiptDto, HubCancelDto, HubOrderQueryDto, HubPageDto, HubRouteQueryDto, HubTimestampDto, HubVehicleDoorDto, HubVersionDto, LoadWarehouseStopDto, ReviewHubOrderDto, UpdateHubOrderDto, UpdateServiceRouteDto, UpdateWarehouseDto, UpdateWarehouseReceiptDto, VehicleCheckInDto, WarehouseVehicleLookupDto, WarehouseVehiclesQueryDto, WarehouseStopsQueryDto, WarehouseReceiptsQueryDto } from './hub.dto';
import { ConfirmSourceDamageDto, ConfirmWarehousePaymentDto, HubWarehouseQuoteDto, IntakeDecisionDto, IntakeQuoteDto, WarehouseDestinationOrderQueryDto, WarehouseDestinationOrdersQueryDto, WarehouseFreightTariffDto, WarehouseInboundQueryDto, WarehouseInventoryQueryDto, WarehouseQueryDto, WarehouseReceivingDto } from './hub.dto';

@Controller('hub/driver-incident-reports')
export class HubDriverIncidentReportsController {
  constructor(private readonly service: HubIncidentsService) {}

  @Get() @RequirePermission('trips.read') @Header('Cache-Control', 'private, no-store')
  list(@Req() req: AuthRequest, @Query() query: HubPageDto) {
    return this.service.driverReports(req.user, query);
  }
}

@Controller('hub/trips/:tripId/incidents')
export class HubIncidentsController {
  constructor(private readonly service: HubIncidentsService) {}
  @Post('breakdown') @RequirePermission('trips.publish')
  breakdown(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string, @Body() dto: HubBreakdownReport, @Headers('idempotency-key') key?: string) {
    return this.service.reportBreakdown(req.user, tripId, dto, key);
  }
  @Get() @RequirePermission('trips.read') @Header('Cache-Control', 'private, no-store')
  list(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string, @Query() query: HubIncidentQuery) {
    return this.service.list(req.user, tripId, query);
  }
  @Get(':id') @RequirePermission('trips.read') @Header('Cache-Control', 'private, no-store')
  detail(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.detail(req.user, tripId, id);
  }
  @Get(':id/events') @RequirePermission('trips.read') @Header('Cache-Control', 'private, no-store')
  events(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string, @Param('id', ParseUUIDPipe) id: string, @Query() query: HubPageDto) {
    return this.service.history(req.user, tripId, id, query);
  }
  @Post(':id/actions') @RequirePermission('trips.read')
  change(@Req() req: AuthRequest, @Param('tripId', ParseUUIDPipe) tripId: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubIncidentCommand, @Headers('idempotency-key') key?: string) {
    return this.service.change(req.user, tripId, id, dto, key);
  }
}

@Controller('hub/orders')
export class HubOrdersController {
  constructor(private readonly service: HubOrdersService) {}
  @Get() @RequirePermission('authenticated') list(@Req() req: AuthRequest, @Query() query: HubOrderQueryDto) { return this.service.list(req.user, query); }
  @Get('ready') @RequirePermission('trips.plan') ready(@Req() req: AuthRequest, @Query() query: HubOrderQueryDto) { return this.service.readyQueue(req.user, query); }
  @Post() @RequirePermission('authenticated') create(@Req() req: AuthRequest, @Body() dto: CreateHubOrderDto, @Headers('idempotency-key') key?: string) { return this.service.create(req.user, dto, key); }
  @Get(':id') @RequirePermission('authenticated') detail(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) { return this.service.get(req.user, id); }
  @Get(':id/warehouse-options') @RequirePermission('orders.write')
  warehouseOptions(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) { return this.service.warehouseOptions(req.user, id); }
  @Post(':id/warehouse-quote') @RequirePermission('orders.write')
  warehouseQuote(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubWarehouseQuoteDto) {
    return this.service.warehouseQuote(req.user, id, dto);
  }
  @Post(':id/cancel') @RequirePermission('authenticated') cancel(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubCancelDto, @Headers('idempotency-key') key?: string) { return this.service.cancel(req.user, id, dto, key); }
  @Get(':id/tracking') @Header('Cache-Control', 'private, no-store') @RequirePermission('authenticated') tracking(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) { return this.service.tracking(req.user, id); }
  @Patch(':id') @RequirePermission('authenticated') update(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateHubOrderDto, @Headers('idempotency-key') key?: string) { return this.service.update(req.user, id, dto, key); }
  @Post(':id/submit') @RequirePermission('authenticated') submit(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubVersionDto, @Headers('idempotency-key') key?: string) { return this.service.submit(req.user, id, dto.version, key); }
  @Post(':id/review') @RequirePermission('orders.write') review(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewHubOrderDto, @Headers('idempotency-key') key?: string) { return this.service.review(req.user, id, dto, key); }
  @Post(':id/confirm-service') @RequirePermission('authenticated') confirm(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ConfirmHubServiceDto, @Headers('idempotency-key') key?: string) { return this.service.confirm(req.user, id, dto, key); }
  @Post(':id/intake/quote') @RequirePermission('orders.write') quoteIntake(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: IntakeQuoteDto, @Headers('idempotency-key') key?: string) { return this.service.quoteIntake(req.user, id, dto, key); }
  @Post(':id/intake/decision') @RequirePermission('authenticated') resolveIntake(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: IntakeDecisionDto, @Headers('idempotency-key') key?: string) { return this.service.resolveIntake(req.user, id, dto, key); }
}

@Controller('warehouses')
export class WarehousesController {
  constructor(private readonly service: WarehousesService, private readonly execution: HubExecutionService, private readonly orders: HubOrdersService) {}
  @Get() @RequirePermission('warehouses.read') list(@Req() req: AuthRequest, @Query() query: WarehouseQueryDto) { return this.service.list(req.user, query); }
  @Get('network') @RequirePermission('authenticated') network(@Req() req: AuthRequest, @Query() query: HubPageDto) { return this.service.network(req.user, query); }
  @Get('service-routes') @RequirePermission('authenticated') routes(@Req() req: AuthRequest, @Query() query: HubRouteQueryDto) { return this.service.routes(req.user, query); }
  @Post() @RequirePermission('warehouses.manage') create(@Req() req: AuthRequest, @Body() dto: CreateWarehouseDto, @Headers('idempotency-key') key?: string) { return this.service.create(req.user, dto, key); }
  @Get(':id/receiving-status') @RequirePermission('warehouses.read')
  receivingStatus(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.receivingStatus(req.user, id);
  }
  @Patch(':id/receiving-status') @RequirePermission('warehouses.receive')
  setReceivingStatus(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: WarehouseReceivingDto, @Headers('idempotency-key') key?: string) {
    return this.service.setReceivingStatus(req.user, id, dto, key);
  }
  @Patch(':id') @RequirePermission('warehouses.manage')
  update(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateWarehouseDto, @Headers('idempotency-key') key?: string) {
    return this.service.update(req.user, id, dto, key);
  }
  @Patch(':id/deactivate') @RequirePermission('warehouses.manage')
  deactivate(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubTimestampDto, @Headers('idempotency-key') key?: string) {
    return this.service.deactivate(req.user, id, dto, key);
  }
  @Post('service-routes') @RequirePermission('warehouses.manage') route(@Req() req: AuthRequest, @Body() dto: CreateServiceRouteDto, @Headers('idempotency-key') key?: string) { return this.service.createRoute(req.user, dto, key); }
  @Patch('service-routes/:routeId') @RequirePermission('warehouses.manage') updateRoute(@Req() req: AuthRequest, @Param('routeId', ParseUUIDPipe) routeId: string, @Body() dto: UpdateServiceRouteDto, @Headers('idempotency-key') key?: string) { return this.service.updateRoute(req.user, routeId, dto, key); }
  @Patch('service-routes/:routeId/freight-tariff') @RequirePermission('warehouses.manage')
  setFreightTariff(@Req() req: AuthRequest, @Param('routeId', ParseUUIDPipe) routeId: string, @Body() dto: WarehouseFreightTariffDto, @Headers('idempotency-key') key?: string) {
    return this.service.setFreightTariff(req.user, routeId, dto, key);
  }
  @Get(':id/packages') @RequirePermission('warehouses.read') inventory(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() query: WarehouseInventoryQueryDto) { return this.service.inventory(req.user, id, query); }
  @Get(':id/destination-order') @RequirePermission('warehouses.read') @Header('Cache-Control', 'private, no-store')
  destinationOrder(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() query: WarehouseDestinationOrderQueryDto) {
    return this.service.destinationOrder(req.user, id, query.orderNumber, query.view);
  }
  @Get(':id/destination-orders') @RequirePermission('warehouses.read') @Header('Cache-Control', 'private, no-store')
  destinationOrders(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() query: WarehouseDestinationOrdersQueryDto) {
    return this.service.destinationOrders(req.user, id, query);
  }
  @Post(':id/destination-orders/:orderId/confirm-collection') @RequirePermission('warehouses.release')
  confirmDestinationCollection(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: HubVersionDto, @Headers('idempotency-key') key?: string) {
    return this.service.confirmDestinationCollection(req.user, id, orderId, dto, key);
  }
  @Post(':id/packages/:packageId/intake-return') @RequirePermission('warehouses.receive')
  returnIntakePackage(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('packageId', ParseUUIDPipe) packageId: string, @Body() dto: HubCancelDto, @Headers('idempotency-key') key?: string) {
    return this.service.returnIntakePackage(req.user, id, packageId, dto, key);
  }
  @Get(':id/inbound-orders') @RequirePermission('warehouses.read') inbound(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() query: WarehouseInboundQueryDto) { return this.service.inbound(req.user, id, query); }
  @Post(':id/inbound-orders/:orderId/cancel') @RequirePermission('warehouses.receive')
  cancelSourceIntake(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: HubCancelDto, @Headers('idempotency-key') key?: string) {
    return this.service.cancelSourceIntake(req.user, id, orderId, dto, key);
  }
  @Post(':id/inbound-orders/:orderId/accept-remaining') @RequirePermission('warehouses.receive')
  acceptRemainingSourceIntake(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: ConfirmSourceDamageDto, @Headers('idempotency-key') key?: string) {
    return this.orders.acceptRemainingAtWarehouse(req.user, id, orderId, dto, key);
  }
  @Get(':id/intake-bills') @RequirePermission('warehouses.receive')
  intakeBills(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() query: HubPageDto) {
    return this.service.intakeBills(req.user, id, query);
  }
  @Get(':id/intake-invoices') @RequirePermission('warehouses.receive')
  intakeInvoices(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() query: HubPageDto) {
    return this.service.intakeInvoices(req.user, id, query);
  }
  @Post(':id/intake-bills/:orderId/confirm-payment') @RequirePermission('warehouses.receive')
  confirmPayment(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: ConfirmWarehousePaymentDto, @Headers('idempotency-key') key?: string) {
    return this.service.confirmPayment(req.user, id, orderId, dto, key);
  }
  @Get(':id/vehicles') @RequirePermission('warehouses.read') vehicles(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() query: WarehouseVehiclesQueryDto) { return this.service.vehicles(req.user, id, query); }
  @Get(':id/vehicles/lookup') @RequirePermission('trips.plan') vehicleLookup(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() query: WarehouseVehicleLookupDto) { return this.service.lookupVehicle(req.user, id, query.plateNumber); }
  @Get(':id/stops') @RequirePermission('warehouses.read') stops(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() query: WarehouseStopsQueryDto) { return this.service.stops(req.user, id, query); }
  @Get(':id/receipts') @RequirePermission('warehouses.read') receipts(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Query() query: WarehouseReceiptsQueryDto) { return this.service.receipts(req.user, id, query); }
  @Get(':id/receipts/:receiptId') @RequirePermission('warehouses.read') receipt(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('receiptId', ParseUUIDPipe) receiptId: string) { return this.service.receipt(req.user, id, receiptId); }
  @Post(':id/receipts') @RequirePermission('warehouses.receive') createReceipt(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateWarehouseReceiptDto, @Headers('idempotency-key') key?: string) { return this.service.createReceipt(req.user, id, dto, key); }
  @Post(':id/receipts/:receiptId/confirm') @RequirePermission('warehouses.receive') confirmReceipt(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('receiptId', ParseUUIDPipe) receiptId: string, @Body() dto: ConfirmWarehouseReceiptDto, @Headers('idempotency-key') key?: string) { return this.service.confirmReceipt(req.user, id, receiptId, dto.version, key); }
  @Patch(':id/receipts/:receiptId') @RequirePermission('warehouses.receive') updateReceipt(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('receiptId', ParseUUIDPipe) receiptId: string, @Body() dto: UpdateWarehouseReceiptDto, @Headers('idempotency-key') key?: string) { return this.service.updateReceipt(req.user, id, receiptId, dto, key); }
  @Post(':id/receipts/:receiptId/cancel') @RequirePermission('warehouses.receive') cancelReceipt(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('receiptId', ParseUUIDPipe) receiptId: string, @Body() dto: HubCancelDto, @Headers('idempotency-key') key?: string) { return this.service.cancelReceipt(req.user, id, receiptId, dto, key); }
  @Post(':id/vehicles/:vehicleId/check-in') @RequirePermission('trips.plan') checkIn(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('vehicleId', ParseUUIDPipe) vehicleId: string, @Body() dto: VehicleCheckInDto, @Headers('idempotency-key') key?: string) { return this.service.checkInVehicle(req.user, id, vehicleId, dto, key); }
  @Post(':id/vehicles/:vehicleId/check-out') @RequirePermission('trips.plan') checkOut(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('vehicleId', ParseUUIDPipe) vehicleId: string, @Body() dto: VehicleCheckInDto, @Headers('idempotency-key') key?: string) { return this.service.checkOutVehicle(req.user, id, vehicleId, dto, key); }
  @Post(':id/stops/:stopId/load') @RequirePermission('warehouses.release') load(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('stopId', ParseUUIDPipe) stopId: string, @Body() dto: LoadWarehouseStopDto, @Headers('idempotency-key') key?: string) { return this.execution.load(req.user, id, stopId, dto.expectedTripVersion, key, dto.visit, dto.checkedTaskIds); }
  @Post(':id/stops/:stopId/orders/:orderId/cancellation-unload') @RequirePermission('warehouses.receive')
  confirmCancellationUnload(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Param('stopId', ParseUUIDPipe) stopId: string, @Param('orderId', ParseUUIDPipe) orderId: string, @Body() dto: HubVersionDto, @Headers('idempotency-key') key?: string) {
    return this.orders.confirmCancellationUnload(req.user, id, stopId, orderId, dto.version, key);
  }
}

@Controller('hub/trips')
export class HubExecutionController {
  constructor(private readonly service: HubExecutionService) {}
  @Get() @RequirePermission('driver.assignments.read') list(@Req() req: AuthRequest, @Query() query: HubPageDto) { return this.service.list(req.user, query); }
  @Get(':id') @RequirePermission('driver.trips.execute') detail(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) { return this.service.detail(req.user, id); }
  @Post(':id/accept') @RequirePermission('driver.assignments.respond')
  accept(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubVersionDto, @Headers('idempotency-key') key?: string) {
    return this.service.acceptAssignment(req.user, id, dto.version, key);
  }
  @Post(':id/finish') @RequirePermission('driver.trips.execute') finish(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubVersionDto, @Headers('idempotency-key') key?: string) { return this.service.finish(req.user, id, dto.version, key); }
  @Post(':id/complete')
  @RequirePermission('trips.publish')
  complete(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubVersionDto, @Headers('idempotency-key') key?: string) {
    return this.service.finish(req.user, id, dto.version, key, 'dispatcher');
  }
  @Post(':id/cancel') @RequirePermission('trips.publish')
  cancel(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubCancelDto, @Headers('idempotency-key') key?: string) {
    return this.service.cancel(req.user, id, dto, key);
  }
}

@Controller('hub/vehicle-types')
export class HubVehicleTypesController {
  constructor(private readonly service: WarehousesService) {}
  @Patch(':id/door') @RequirePermission('warehouses.manage') setDoor(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HubVehicleDoorDto, @Headers('idempotency-key') key?: string) { return this.service.setVehicleDoor(req.user, id, dto, key); }
}
