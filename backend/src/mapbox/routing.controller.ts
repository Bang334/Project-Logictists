import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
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

  @Get('geocode')
  geocode(@Req() req: AuthRequest, @Query('q') query = '') {
    if (!hasPermission(req.user, 'trips.read')
      && !hasPermission(req.user, 'orders.read')
      && !hasPermission(req.user, 'branches.read')
      && !hasPermission(req.user, 'warehouses.read')) {
      throw new ForbiddenException('Bạn không có quyền tìm kiếm địa chỉ.');
    }
    const trimmed = String(query ?? '').trim();
    if (trimmed.length < 2 || trimmed.length > 300) {
      return [];
    }
    return this.routing.geocode(trimmed);
  }

  @Get('reverse-geocode')
  async reverseGeocode(@Req() req: AuthRequest, @Query('lng') rawLng: string, @Query('lat') rawLat: string) {
    if (!hasPermission(req.user, 'trips.read')
      && !hasPermission(req.user, 'orders.read')
      && !hasPermission(req.user, 'branches.read')
      && !hasPermission(req.user, 'warehouses.read')) {
      throw new ForbiddenException('Bạn không có quyền giải mã tọa độ.');
    }
    const longitude = Number(rawLng);
    const latitude = Number(rawLat);
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)
      || longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) {
      throw new BadRequestException('Tọa độ không hợp lệ.');
    }
    return { address: await this.routing.reverseGeocode(longitude, latitude) };
  }
}
