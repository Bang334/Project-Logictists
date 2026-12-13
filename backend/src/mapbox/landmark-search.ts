import { BadRequestException, HttpException, ServiceUnavailableException } from '@nestjs/common';

// Only these public queries may leave the Shop demo. Never forward a customer's raw q.
const landmarks = new Map([
  ['ben-thanh', 'Chợ Bến Thành'],
  ['da-lat', 'Chợ Đà Lạt'],
  ['sai-gon', 'Ga Sài Gòn'],
  ['long-bien', 'Cầu Long Biên'],
  ['hoan-kiem', 'Hồ Hoàn Kiếm'],
]);

export class LandmarkSearch<T> {
  private readonly cache = new Map<string, { until: number; value: T }>();
  private readonly requests = new Map<string, number[]>();
  private pending = false;

  async find(userId: string, key: string, search: (name: string) => Promise<T>): Promise<T> {
    if (process.env.TMS_SHOP_GEOCODING !== 'public-landmarks') {
      throw new ServiceUnavailableException('SHOP_GEOCODING_DISABLED');
    }
    const name = landmarks.get(key);
    if (!name) throw new BadRequestException('PUBLIC_LANDMARK_REQUIRED');
    const now = Date.now();
    for (const [id, hits] of this.requests) {
      if (hits[hits.length - 1] <= now - 60000) this.requests.delete(id);
    }
    const recent = (this.requests.get(userId) ?? []).filter(at => at > now - 60000);
    if (recent.length >= 10 || this.pending) throw new HttpException('GEOCODING_BUSY', 429);
    this.requests.set(userId, [...recent, now]);
    const cached = this.cache.get(key);
    if (cached && cached.until > now) return cached.value;
    this.pending = true;
    try {
      const value = await search(name);
      this.cache.set(key, { until: now + 3600000, value });
      return value;
    } finally {
      this.pending = false;
    }
  }
}
