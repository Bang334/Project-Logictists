import { Body, Controller, Get, Header, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { AuthRequest, RequirePermission } from '../auth/access';
import { ConfirmCounterOrderDto, CounterCustomerQueryDto, CounterIntakeDecisionDto, CreateCounterOrderDto } from './counter-order.dto';
import { HubOrdersService } from './hub-orders.service';
import { HubCancelDto, HubPageDto, HubRequestedPointDto } from './hub.dto';

@Controller('warehouses/:locationId/counter')
@RequirePermission('warehouses.receive')
export class CounterOrdersController {
  constructor(private readonly orders: HubOrdersService) {}

  @Post('customers/lookup')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  customers(@Req() req: AuthRequest, @Param('locationId', ParseUUIDPipe) locationId: string, @Body() input: CounterCustomerQueryDto) {
    return this.orders.counterCustomers(req.user, locationId, input.phone);
  }

  @Post('destination')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  destination(@Req() req: AuthRequest, @Param('locationId', ParseUUIDPipe) locationId: string, @Body() point: HubRequestedPointDto) {
    return this.orders.counterDestination(req.user, locationId, point);
  }

  @Get('orders')
  @Header('Cache-Control', 'private, no-store')
  drafts(@Req() req: AuthRequest, @Param('locationId', ParseUUIDPipe) locationId: string, @Query() query: HubPageDto) {
    return this.orders.counterDrafts(req.user, locationId, query);
  }

  @Post('orders')
  create(@Req() req: AuthRequest, @Param('locationId', ParseUUIDPipe) locationId: string,
    @Body() input: CreateCounterOrderDto, @Headers('idempotency-key') key?: string) {
    return this.orders.createAtCounter(req.user, locationId, input, key);
  }

  @Post('orders/:id/confirm-service')
  confirm(@Req() req: AuthRequest, @Param('locationId', ParseUUIDPipe) locationId: string, @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ConfirmCounterOrderDto, @Headers('idempotency-key') key?: string) {
    return this.orders.confirmAtCounter(req.user, locationId, id, input, key);
  }

  @Post('orders/:id/cancel-draft')
  cancel(@Req() req: AuthRequest, @Param('locationId', ParseUUIDPipe) locationId: string, @Param('id', ParseUUIDPipe) id: string,
    @Body() input: HubCancelDto, @Headers('idempotency-key') key?: string) {
    return this.orders.cancelCounterDraft(req.user, locationId, id, input, key);
  }

  @Post('orders/:id/intake-decision')
  intake(@Req() req: AuthRequest, @Param('locationId', ParseUUIDPipe) locationId: string, @Param('id', ParseUUIDPipe) id: string,
    @Body() input: CounterIntakeDecisionDto, @Headers('idempotency-key') key?: string) {
    return this.orders.resolveIntake(req.user, id, input, key, locationId);
  }
}
