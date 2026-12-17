import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, HttpCode, Post, Query, Req } from '@nestjs/common';
import { AuthRequest, hasPermission, RequirePermission } from '../auth/access';
import { VietmapLookup } from './vietmap-lookup';
import { LandmarkSearch } from './landmark-search';
import { MapboxService, type GeocodeResult } from './mapbox.service';

@Controller('routing')
@RequirePermission('authenticated')
export class RoutingController {
  private readonly landmarks = new LandmarkSearch<GeocodeResult[]>();
  constructor(private readonly routing: MapboxService) {}

  private readonly addresses = new VietmapLookup();

  @Post('shop-address')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  shopAddress(@Req() req: AuthRequest, @Body() body: unknown) {
    if (req.user?.role !== 'CUSTOMER') throw new ForbiddenException();
    return this.addresses.lookup(req.user.id, body);
  }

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
  @Header('Cache-Control', 'private, no-store')
  geocode(@Req() req: AuthRequest, @Query('q') query = '') {
    // SessionGuard calls authenticatePayload on each request. CUSTOMER requires
    // an active customerAccountFilter binding and gets no business grants.
    if (req.user.role === 'CUSTOMER') {
      if (typeof query !== 'string' || query.length > 40) throw new BadRequestException('INVALID_LANDMARK');
      return this.landmarks.find(req.user.id, query, async name => {
        const places = await this.routing.geocode(name, true);
        // Distinct OSM features may share the same display name.
        return places.map(place => ({ ...place,
          placeName: place.placeName + ' · ' + place.latitude.toFixed(6) + ', ' + place.longitude.toFixed(6),
        }));
      });
    }
    if (!hasPermission(req.user, 'trips.read')
      && !hasPermission(req.user, 'orders.read')
      && !hasPermission(req.user, 'branches.read')
      && !hasPermission(req.user, 'warehouses.read')) {
      throw new ForbiddenException('Bạn không có quyền tìm kiếm địa chỉ.');
    }
    if (typeof query !== 'string' || /\p{Cc}/u.test(query)) throw new BadRequestException('INVALID_QUERY');
    const trimmed = query.trim();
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
