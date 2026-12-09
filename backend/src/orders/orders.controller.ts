import { Body, Controller, Get, Param, Patch, Post, Query, Req, Res, Headers, ParseEnumPipe, ParseUUIDPipe, DefaultValuePipe, ParseIntPipe, BadRequestException } from '@nestjs/common';
import type { Response } from 'express';
import { OrderStatus, TransportMode } from '@prisma/client';
import { DEFAULT_DISPATCH_PREVIEW_LIMIT, MAX_DISPATCH_PREVIEW_LIMIT, OrdersService } from './orders.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { UpdateOrderDto, ConfirmOrderDto } from './dto/update-order.dto';
import { AuthRequest, RequirePermission } from '../auth/access';
import { CancelOrderDto } from './dto/cancel-order.dto';
@Controller('orders')
export class OrdersController {
  constructor(private readonly service: OrdersService) {}
  @RequirePermission('orders.read')
  @Get()
  findAll(@Req() req: AuthRequest, @Query('status', new ParseEnumPipe(OrderStatus, { optional: true })) status?: OrderStatus, @Query('customerId') customerId?: string, @Query('branchId') branchId?: string, @Query('page', new DefaultValuePipe(1), ParseIntPipe) page = 1, @Query('pageSize', new DefaultValuePipe(25), ParseIntPipe) pageSize = 25, @Query('search') search?: string) {
    if (page < 1 || pageSize < 1 || pageSize > 100) throw new BadRequestException('Phân trang không hợp lệ');
    return this.service.findAll(req.user, status, customerId, branchId, page, pageSize, search);
  }
  @RequirePermission('orders.read')
  @Get('available-for-dispatch')
  async available(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: Response,
    @Query('branchId') branchId?: string,
    @Query('transportMode', new ParseEnumPipe(TransportMode, { optional: true })) transportMode?: TransportMode,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
    @Query('offset', new ParseIntPipe({ optional: true })) offset?: number,
  ) {
    if (limit === undefined && offset === undefined) {
      return this.service.getAvailableForDispatch(req.user, branchId, transportMode);
    }
    const pageLimit = limit ?? DEFAULT_DISPATCH_PREVIEW_LIMIT;
    const pageOffset = offset ?? 0;
    if (pageLimit < 1 || pageLimit > MAX_DISPATCH_PREVIEW_LIMIT || pageOffset < 0) {
      throw new BadRequestException('Tham số phân trang danh sách điều phối không hợp lệ');
    }
    const hubRows = transportMode && await this.service.getAvailableForDispatch(req.user, branchId, transportMode);
    const summary = hubRows ? {
      items: hubRows.slice(pageOffset, pageOffset + pageLimit),
      totalCount: hubRows.length,
      totalPackages: hubRows.reduce((sum, order) => sum + order.totalPackages, 0),
      totalWeightKg: hubRows.reduce((sum, order) => sum + order.totalWeightKg, 0),
      totalVolumeM3: hubRows.reduce((sum, order) => sum + order.totalVolumeM3, 0),
    } : await this.service.getAvailableForDispatchWithSummary(req.user, branchId, pageLimit, pageOffset);
    res.setHeader('X-Total-Count', String(summary.totalCount));
    res.setHeader('X-Total-Packages', String(summary.totalPackages));
    res.setHeader('X-Total-Weight-Kg', String(summary.totalWeightKg));
    res.setHeader('X-Total-Volume-M3', String(summary.totalVolumeM3));
    return summary.items;
  }
  @RequirePermission('orders.read')
  @Get(':id')
  findOne(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string) { return this.service.findOne(id, req.user); }
  @RequirePermission('orders.write')
  @Post()
  create(@Req() req: AuthRequest, @Body() dto: CreateOrderDto, @Headers('idempotency-key') key?: string) { return this.service.create(dto, req.user, key); }
  @RequirePermission('orders.write')
  @Post(':id/confirm')
  confirm(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ConfirmOrderDto, @Headers('idempotency-key') key?: string) { return this.service.confirm(id, dto, req.user, key); }
  @RequirePermission('orders.write')
  @Post(':id/cancel')
  cancel(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelOrderDto, @Headers('idempotency-key') key?: string) { return this.service.cancel(id, dto, req.user, key); }
  @RequirePermission('orders.write')
  @Patch(':id')
  update(@Req() req: AuthRequest, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateOrderDto, @Headers('idempotency-key') key?: string) { return this.service.update(id, dto, req.user, key); }
}
