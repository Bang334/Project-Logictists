import axios from 'axios';
import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { MapboxMatrixRateLimitException, MapboxService } from '../../src/mapbox/mapbox.service';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

it('uses Valhalla and keeps duplicate matrix nodes in order without calling Mapbox', async () => {
  const env = jest.replaceProperty(process, 'env', { ...process.env, TMS_ROUTING_PROVIDER: 'VALHALLA', VALHALLA_URL: 'http://valhalla:8002' });
  try {
    jest.resetAllMocks();
    const service = new MapboxService();
    mockedAxios.post.mockResolvedValue({
      data: { units: 'kilometers', sources_to_targets: { distances: [[0, 1.2], [1.3, 0]], durations: [[0, 25], [30, 0]] } },
    });
    expect(service.routingSource).toEqual({ provider: 'VALHALLA', profile: 'auto' });
    await expect(service.getRoadMatrix([[106, 10], [107, 11], [106, 10]])).resolves.toEqual({
      distancesMeters: [[0, 1200, 0], [1300, 0, 1300], [0, 1200, 0]],
      durationsSeconds: [[0, 25, 0], [30, 0, 30], [0, 25, 0]],
    });
    expect(mockedAxios.post).toHaveBeenCalledWith('http://valhalla:8002/sources_to_targets',
      expect.objectContaining({ costing: 'auto', units: 'kilometers', sources: [{ lon: 106, lat: 10 }, { lon: 107, lat: 11 }] }),
      expect.any(Object));
    expect(mockedAxios.get).not.toHaveBeenCalled();
  } finally {
    env.restore();
  }
});

describe('MapboxService road matrix contract', () => {
  let service: MapboxService;

  beforeEach(() => {
    jest.resetAllMocks();
    process.env.MAPBOX_ACCESS_TOKEN = 'test-mapbox-token';
    service = new MapboxService();
  });

  it.each([25, 26, 49, 50])('routes %i coordinates in overlapping batches of at most 25', async count => {
    mockedAxios.get.mockImplementation(async url => {
      const points = String(url).split('/driving/')[1].split('?')[0]
        .split(';').map(pair => pair.split(',').map(Number));
      if (points.length > 25) throw new Error('Mapbox coordinate limit exceeded');
      return { data: { routes: [{
        distance: (points.length - 1) * 1000,
        duration: (points.length - 1) * 60,
        geometry: { type: 'LineString', coordinates: points },
      }], waypoints: points.map(location => ({ location, name: '' })) } };
    });
    const coordinates: [number, number][] = Array.from({ length: count }, (_, i) => [105 + i / 100, 21]);
    const result = await service.getRoute(coordinates);
    expect(result.geometry.coordinates).toEqual(coordinates);
    expect(result.waypoints.map(w => w.location)).toEqual(coordinates);
    expect(result.distanceKm).toBe(count - 1);
    expect(result.durationMinutes).toBe(count - 1);
    expect(mockedAxios.get).toHaveBeenCalledTimes(Math.ceil((count - 1) / 24));
  });

  it('keeps separate visit indices when a route returns to the same pickup', async () => {
    const a = [105, 21], b = [106, 21];
    mockedAxios.get.mockResolvedValue({ data: { routes: [{
      distance: 2000, duration: 120, geometry: { type: 'LineString', coordinates: [a, b, a] },
      legs: [
        { steps: [{ geometry: { coordinates: [a, b] } }] },
        { steps: [{ geometry: { coordinates: [b, a] } }] },
      ],
    }] } });
    const result = await service.getRoute([[105, 21], [106, 21], [105, 21]]);
    expect(result.geometry.waypoint_indices).toEqual([0, 1, 3]);
    expect(result.geometry.coordinates[3]).toEqual(a);
  });

  it('rejects the whole route if a later Directions batch fails', async () => {
    mockedAxios.get.mockResolvedValueOnce({ data: { routes: [{
      distance: 1000, duration: 60,
      geometry: { type: 'LineString', coordinates: [[105, 21], [106, 21]] },
    }], waypoints: [] } }).mockRejectedValueOnce(new Error('provider unavailable'));
    await expect(service.getRoute(Array.from({ length: 26 }, (_, i) => [105 + i / 100, 21])))
      .rejects.toBeInstanceOf(BadGatewayException);
  });

  it('deduplicates repeated locations and restores the original node order', async () => {
    mockedAxios.get.mockResolvedValue({ data: {
      code: 'Ok', distances: [[0, 120], [250, 0]], durations: [[0, 12], [25, 0]],
    } });
    const coordinates: [number, number][] = Array.from({ length: 60 }, (_, i) =>
      i % 2 === 0 ? [105.8, 21] : [105.9, 21.1]);
    const result = await service.getRoadMatrix(coordinates);
    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
    expect(result.distancesMeters).toHaveLength(60);
    expect(result.distancesMeters[0][3]).toBe(120);
    expect(result.distancesMeters[3][0]).toBe(250);
    expect(result.durationsSeconds[2][4]).toBe(0);
  });

  it('waits for the provider cooldown and retries a 429 without restarting the matrix', async () => {
    jest.useFakeTimers();
    try {
      mockedAxios.isAxiosError.mockReturnValue(true);
      mockedAxios.get.mockRejectedValueOnce({ response: { status: 429, headers: { 'retry-after': '2' } } });
      mockedAxios.get.mockResolvedValueOnce({ data: {
        code: 'Ok', distances: [[0, 10], [20, 0]], durations: [[0, 1], [2, 0]],
      } });
      const promise = service.getRoadMatrix([[105.8, 21], [105.9, 21.1]]);
      await jest.advanceTimersByTimeAsync(0);
      expect(mockedAxios.get).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1999);
      expect(mockedAxios.get).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(101);
      expect((await promise).distancesMeters[1][0]).toBe(20);
      expect(mockedAxios.get).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects invalid coordinates before spending provider quota', async () => {
    await expect(
      service.getRoadMatrix([[181, 21]]),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });

  it('caps repeated 429 responses at three requests', async () => {
    jest.useFakeTimers();
    try {
      mockedAxios.isAxiosError.mockReturnValue(true);
      mockedAxios.get.mockRejectedValue({ response: { status: 429, headers: {} } });
      const outcome = service.getRoadMatrix([[105, 21], [106, 21]])
        .then(() => null, error => error);
      await jest.advanceTimersByTimeAsync(10000);
      expect(await outcome).toBeInstanceOf(MapboxMatrixRateLimitException);
      expect(mockedAxios.get).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops sending remaining chunks after a block fails', async () => {
    mockedAxios.get.mockRejectedValue(new Error('provider unavailable'));
    const points: [number, number][] = Array.from({ length: 30 }, (_, i) => [105 + i / 100, 21]);
    await expect(service.getRoadMatrix(points)).rejects.toBeInstanceOf(BadGatewayException);
    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
  });

  it('paces concurrent callers through the same matrix queue', async () => {
    jest.useFakeTimers();
    try {
      const starts: number[] = [];
      mockedAxios.get.mockImplementation(async () => {
        starts.push(Date.now());
        return { data: { code: 'Ok', distances: [[0, 10], [20, 0]], durations: [[0, 1], [2, 0]] } };
      });
      const a = service.getRoadMatrix([[105, 21], [106, 21]]);
      const b = service.getRoadMatrix([[105, 20], [106, 20]]);
      await jest.advanceTimersByTimeAsync(1100);
      await Promise.all([a, b]);
      expect(starts).toHaveLength(2);
      expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(1100);
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects unreachable pairs instead of converting null to zero', async () => {
    mockedAxios.get.mockResolvedValue({
      data: {
        code: 'Ok',
        distances: [[0, null], [100, 0]],
        durations: [[0, null], [10, 0]],
      },
    });

    await expect(
      service.getRoadMatrix([[105.8, 21], [105.9, 21.1]]),
    ).rejects.toBeInstanceOf(BadGatewayException);
  });

  it('rejects a matrix with the wrong dimensions', async () => {
    mockedAxios.get.mockResolvedValue({
      data: {
        code: 'Ok',
        distances: [[0]],
        durations: [[0]],
      },
    });

    await expect(
      service.getRoadMatrix([[105.8, 21], [105.9, 21.1]]),
    ).rejects.toThrow('2x2');
  });

  it('reuses cached matrix pairs across repeated calls without re-querying Mapbox', async () => {
    mockedAxios.get.mockResolvedValue({
      data: {
        code: 'Ok',
        distances: [[0, 1200], [1300, 0]],
        durations: [[0, 120], [130, 0]],
      },
    });
    const coords: [number, number][] = [[108.2, 16.05], [108.25, 16.08]];
    const first = await service.getRoadMatrix(coords);
    const second = await service.getRoadMatrix(coords);

    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it('populates matrix from Redis hash cache and skips Mapbox HTTP completely when all pairs hit', async () => {
    const hashStore = new Map<string, Record<string, string>>();
    const makePipeline = () => {
      const ops: Array<() => [null, unknown]> = [];
      return {
        hmget: (key: string, ...fields: string[]) => {
          ops.push(() => {
            const bucket = hashStore.get(key) ?? {};
            return [null, fields.map((f) => bucket[f] ?? null)];
          });
        },
        hset: (key: string, values: Record<string, string>) => {
          ops.push(() => {
            const existing = hashStore.get(key) ?? {};
            hashStore.set(key, { ...existing, ...values });
            return [null, 'OK'];
          });
        },
        expire: () => {
          ops.push(() => [null, 1]);
        },
        exec: async () => ops.map((op) => op()),
      };
    };
    const fakeQueue = { client: Promise.resolve({ pipeline: makePipeline }) };

    mockedAxios.get.mockResolvedValue({
      data: {
        code: 'Ok',
        distances: [[0, 1500], [1600, 0]],
        durations: [[0, 140], [150, 0]],
      },
    });

    const writerService = new MapboxService(fakeQueue as never);
    const readerService = new MapboxService(fakeQueue as never);
    const coords: [number, number][] = [[108.21, 16.06], [108.26, 16.09]];

    const fromHttp = await writerService.getRoadMatrix(coords);
    expect(mockedAxios.get).toHaveBeenCalledTimes(1);

    const fromRedis = await readerService.getRoadMatrix(coords);
    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
    expect(fromRedis).toEqual(fromHttp);
  });

  it('aborts getRoadMatrix promptly when AbortSignal is triggered', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      service.getRoadMatrix([[105.8, 21], [105.9, 21.1]], { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'CanceledError' });
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });

  it('repairs Pareto-dominated pairs returned by Mapbox Matrix API', async () => {
    mockedAxios.get.mockResolvedValue({
      data: {
        code: 'Ok',
        distances: [
          [0, 200, 1500],
          [210, 0, 1200],
          [1390, 1210, 0],
        ],
        durations: [
          [0, 10, 58],
          [10, 0, 45],
          [54, 46, 0],
        ],
      },
    });

    const result = await service.getRoadMatrix([
      [108.1, 16.0],
      [108.2, 16.1],
      [108.3, 16.2],
    ]);

    expect(result.distancesMeters[0][2]).toBe(1400);
    expect(result.durationsSeconds[0][2]).toBe(55);
    expect(result.distancesMeters[2][0]).toBe(1390);
    expect(result.durationsSeconds[2][0]).toBe(54);
  });

  it('geocodes and reverse-geocodes via Nominatim without requiring MAPBOX_ACCESS_TOKEN', async () => {
    delete process.env.MAPBOX_ACCESS_TOKEN;
    const noTokenService = new MapboxService();

    mockedAxios.get.mockResolvedValueOnce({
      data: [{ display_name: 'Hà Nội, Việt Nam', lat: '21.0285', lon: '105.8542' }],
    });
    const forward = await noTokenService.geocode('Hà Nội');
    expect(forward).toEqual([
      {
        address: 'Hà Nội, Việt Nam',
        latitude: 21.0285,
        longitude: 105.8542,
        placeName: 'Hà Nội, Việt Nam',
      },
    ]);
    expect(mockedAxios.get.mock.calls[0][0]).toBe('https://nominatim.openstreetmap.org/search');

    mockedAxios.get.mockResolvedValueOnce({
      data: { display_name: 'KCN Tiên Sơn, Bắc Ninh' },
    });
    const reverse = await noTokenService.reverseGeocode(106.0, 21.1);
    expect(reverse).toBe('KCN Tiên Sơn, Bắc Ninh');
    expect(mockedAxios.get.mock.calls[1][0]).toBe('https://nominatim.openstreetmap.org/reverse');
  });

  it('reuses cached Valhalla routes from local memory and Redis across instances', async () => {
    const env = jest.replaceProperty(process, 'env', { ...process.env, TMS_ROUTING_PROVIDER: 'VALHALLA', VALHALLA_URL: 'http://valhalla:8002' });
    try {
      const hashStore = new Map<string, Record<string, string>>();
      const makePipeline = () => {
        const ops: Array<() => [null, unknown]> = [];
        return {
          hmget: (key: string, ...fields: string[]) => {
            ops.push(() => {
              const bucket = hashStore.get(key) ?? {};
              return [null, fields.map((f) => bucket[f] ?? null)];
            });
          },
          hset: (key: string, values: Record<string, string>) => {
            ops.push(() => {
              const existing = hashStore.get(key) ?? {};
              hashStore.set(key, { ...existing, ...values });
              return [null, 'OK'];
            });
          },
          expire: () => {
            ops.push(() => [null, 1]);
          },
          exec: async () => ops.map((op) => op()),
        };
      };
      const fakeQueue = { client: Promise.resolve({ pipeline: makePipeline }) };

      mockedAxios.post.mockResolvedValue({
        data: {
          trip: {
            summary: { length: 12.5, time: 900 },
            legs: [{ shape: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' }],
          },
        },
      });

      const writer = new MapboxService(fakeQueue as never);
      const reader = new MapboxService(fakeQueue as never);
      const coords: [number, number][] = [[105.8542, 21.0285], [106.6881, 20.8449]];

      const first = await writer.getRoute(coords);
      const fromLocal = await writer.getRoute(coords);
      const fromRedis = await reader.getRoute(coords);

      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      expect(fromLocal).toEqual(first);
      expect(fromRedis).toEqual(first);
    } finally {
      env.restore();
    }
  });
});
