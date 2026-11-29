import { BadRequestException, Body, Controller, ForbiddenException, HttpCode, Post, Req } from '@nestjs/common';
import { AuthRequest, hasPermission, RequirePermission } from '../auth/access';
import { MapboxService } from './mapbox.service';

@Controller('routing')
@RequirePermission('authenticated')
export class RoutingController {
  constructor(private readonly routing: MapboxService) {}

  @Post('route')
  @HttpCode(200)
  route(@Req() req: AuthRequest, @Body('coordinates') coordinates: unknown) {
    if (!hasPermission(req.user, 'trips.read') && !hasPermission(req.user, 'orders.read')) {
      throw new ForbiddenException('Bạn không có quyền xem tuyến đường.');
    }
    if (!Array.isArray(coordinates) || coordinates.length < 2 || coordinates.length > 100 ||
        coordinates.some(point => !Array.isArray(point) || point.length !== 2 ||
          point.some(value => typeof value !== 'number' || !Number.isFinite(value)))) {
      throw new BadRequestException('Cần từ 2 đến 100 điểm dạng [kinh độ, vĩ độ].');
    }
    return this.routing.getRoute(coordinates);
  }
}
