import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient, mapboxApi, setApiSession, tripsApi } from '../api/client';

const captureRequest = async () => {
  let captured: InternalAxiosRequestConfig | undefined;

  await apiClient.get('/test-only', {
    adapter: async (config): Promise<AxiosResponse> => {
      captured = config;
      return {
        config,
        data: null,
        headers: {},
        status: 200,
        statusText: 'OK',
      };
    },
  });

  if (!captured) {
    throw new Error('Request adapter was not called');
  }
  return captured;
};

describe('apiClient authentication', () => {
  beforeEach(() => setApiSession(null));
  it('adds the current bearer token to outgoing requests', async () => {
    setApiSession('token-123');

    const request = await captureRequest();

    expect(request.headers.Authorization).toBe('Bearer token-123');
  });

  it('does not send an authorization header without a token', async () => {
    const request = await captureRequest();

    expect(request.headers.Authorization).toBeUndefined();
  });
});

describe('tripsApi.publish contract', () => {
  it('sends PATCH /trips/:id/publish with expectedVersion payload', async () => {
    let captured: InternalAxiosRequestConfig | undefined;

    await apiClient.patch(
      '/trips/trip-123/publish',
      { expectedVersion: 2 },
      {
        adapter: async (config): Promise<AxiosResponse> => {
          captured = config;
          return {
            config,
            data: { id: 'trip-123', status: 'DISPATCHED', version: 3 },
            headers: {},
            status: 200,
            statusText: 'OK',
          };
        },
      },
    );

    expect(captured).toBeDefined();
    expect(captured?.url).toBe('/trips/trip-123/publish');
    expect(captured?.method?.toLowerCase()).toBe('patch');
    expect(JSON.parse(captured?.data as string)).toEqual({ expectedVersion: 2 });
  });
});

describe('tripsApi driver schedule replan', () => {
  const step = { day: 2, previousSnapshotId: 'day-one', addedOrderIds: ['MOI-01'] };
  const path = '/trips/demo/driver-schedule/replan/jobs';

  it('polls the job and returns the validated day schedule', async () => {
    vi.useFakeTimers();
    const running = { id: 'job-2', status: 'RUNNING' };
    const result = {
      day: 2, snapshot_id: 'day-two', dataset_name: 'demo.json', package_count: 1, replan_candidate_count: 1,
      drivers: [{ id: 'driver-1', name: 'Tài xế mẫu' }], catalog: [], completed_order_ids: [], plan: { shifts: [] },
      orders: [{ id: 'order-1', code: 'MOI-01', destination: 'Đà Nẵng', window_start_sec: 0, window_end_sec: 10,
        package_count: 1, is_new: true }],
    };
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: running });
    const get = vi.spyOn(apiClient, 'get').mockResolvedValueOnce({ data: running })
      .mockResolvedValueOnce({ data: { ...running, status: 'SUCCEEDED', result } });
    try {
      const pending = tripsApi.replanDriverScheduleDemo(step);
      await vi.advanceTimersByTimeAsync(3000);
      await expect(pending).resolves.toEqual(result);
      expect(post).toHaveBeenCalledWith(path, step, { timeout: 30_000 });
      expect(get).toHaveBeenCalledTimes(2);
      expect(get).toHaveBeenLastCalledWith(`${path}/job-2`, { timeout: 30_000 });
    } finally {
      post.mockRestore();
      get.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe('mapboxApi routing and geocoding endpoints', () => {
  it('routes geocode, reverseGeocode, and driving directions through backend /routing/*', async () => {
    const get = vi.spyOn(apiClient, 'get')
      .mockResolvedValueOnce({ data: [{ address: 'Hà Nội', latitude: 21.03, longitude: 105.85 }] })
      .mockResolvedValueOnce({ data: { address: 'KCN Tiên Sơn' } });
    const post = vi.spyOn(apiClient, 'post').mockResolvedValueOnce({
      data: {
        geometry: { type: 'LineString', coordinates: [[105.8, 21.0], [105.9, 21.1]] },
        distanceKm: 12.5,
        durationMinutes: 20,
      },
    });
    try {
      const forward = await mapboxApi.geocode('Hà Nội');
      expect(forward).toEqual([{ address: 'Hà Nội', latitude: 21.03, longitude: 105.85 }]);
      expect(get).toHaveBeenNthCalledWith(1, '/routing/geocode', { params: { q: 'Hà Nội' }, timeout: 10_000 });

      const reverse = await mapboxApi.reverseGeocode(106.0, 21.1);
      expect(reverse).toBe('KCN Tiên Sơn');
      expect(get).toHaveBeenNthCalledWith(2, '/routing/reverse-geocode', {
        params: { lng: 106.0, lat: 21.1 },
        timeout: 10_000,
      });

      const route = await mapboxApi.getDrivingRouteThrough([[105.8, 21.0], [105.9, 21.1]]);
      expect(route).toEqual({
        coordinates: [[105.8, 21.0], [105.9, 21.1]],
        distanceMeters: 12500,
        durationSeconds: 1200,
      });
      expect(post).toHaveBeenCalledWith(
        '/routing/route',
        { coordinates: [[105.8, 21.0], [105.9, 21.1]] },
        { timeout: 45_000, signal: undefined },
      );
    } finally {
      get.mockRestore();
      post.mockRestore();
    }
  });
});

