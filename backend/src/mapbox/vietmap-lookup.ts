import { BadRequestException, HttpException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'crypto';

function valid(lat: unknown, lng: unknown): lat is number {
  return typeof lat === 'number' && Math.abs(lat) <= 90 && typeof lng === 'number' && Math.abs(lng) <= 180;
}
function label(row: any) {
  const text = typeof row?.display === 'string' ? row.display.trim() : '';
  return text.length <= 160 && !/\p{Cc}/u.test(text) ? text : '';
}

// Per-process protection. The account quota must also be capped at the provider.
export class VietmapLookup {
  private readonly refs = new Map<string, { user: string; ref: string; expires: number }>();
  private readonly usage = new Map<string, number>();
  private window = -1;
  private running = 0;
  private total = 0;

  async lookup(user: string, input: any) {
    const invalid = () => new BadRequestException('INVALID_LOOKUP');
    if (!user || input?.consent !== true) throw invalid();
    const { action, query, latitude, longitude, handle } = input;
    const now = Date.now();
    for (const [key, value] of this.refs) if (value.expires <= now) this.refs.delete(key);
    let method: string;
    const params = new URLSearchParams();
    if (action === 'suggest' && Object.keys(input).length === 3 &&
        typeof query === 'string' && query.trim().length >= 3 && query.length <= 160 && !/\p{Cc}/u.test(query)) {
      method = 'autocomplete';
      params.set('text', query.trim());
    } else if (action === 'reverse' && Object.keys(input).length === 4 && valid(latitude, longitude)) {
      method = 'reverse';
      params.set('lat', latitude.toFixed(5));
      params.set('lng', longitude.toFixed(5));
    } else if (action === 'place' && Object.keys(input).length === 3 && typeof handle === 'string') {
      const match = this.refs.get(handle);
      if (!match || match.user !== user) throw invalid();
      method = 'place';
      params.set('refid', match.ref);
    } else throw invalid();

    const env = process.env;
    const key = env.VIETMAP_API_KEY?.trim();
    if (env.TMS_VIETMAP_ENABLED !== 'true' || env.TMS_VIETMAP_DATA_APPROVED !== 'true' ||
        !key || key.length > 512 || /\s/.test(key)) throw new ServiceUnavailableException('LOOKUP_DISABLED');
    if (this.window !== Math.floor(now / 60000)) {
      this.window = Math.floor(now / 60000);
      this.usage.clear();
      this.total = 0;
    }
    const used = this.usage.get(user) ?? 0;
    if (used >= 20 || this.total >= 60 || this.running >= 4) throw new HttpException('LOOKUP_LIMIT', 429);
    this.usage.set(user, used + 1);
    this.total++;
    this.running++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      if (method !== 'place') params.set('display_type', '1');
      params.set('apikey', key);
      const response = await fetch('https://maps.vietmap.vn/api/' + method + '/v4?' + params,
        { signal: controller.signal, redirect: 'error' });
      if (response.status === 429) throw new HttpException('LOOKUP_LIMIT', 429);
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (method === 'place') {
        if (!label(data) || !valid(data.lat, data.lng)) throw new Error();
        return [{ label: label(data), latitude: data.lat, longitude: data.lng }];
      }
      if (!Array.isArray(data)) throw new Error();
      if (method === 'reverse') {
        const first = data[0];
        return label(first) ? [{ label: label(first), latitude, longitude }] : [];
      }
      return data.slice(0, 5).flatMap(row => {
        if (!label(row) || typeof row.ref_id !== 'string' || !row.ref_id || row.ref_id.length > 2048) return [];
        const id = randomUUID();
        this.refs.set(id, { user, ref: row.ref_id, expires: now + 120000 });
        return [{ handle: id, label: label(row) }];
      });
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 429) throw new HttpException('LOOKUP_LIMIT', 429);
      throw new ServiceUnavailableException('LOOKUP_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
      this.running--;
    }
  }
}
