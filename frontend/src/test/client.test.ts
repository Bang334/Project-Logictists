import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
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

describe('road geometry for Web Admin maps', () => {
  it('requests the backend road route and converts its distance and duration', async () => {
    const coordinates: [number, number][] = [[106.70, 10.80], [106.75, 10.85]];
    const signal = new AbortController().signal;
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({
      data: { geometry: { type: 'LineString', coordinates }, distanceKm: 12, durationMinutes: 30 },
    });
    try {
      await expect(mapboxApi.getDrivingRouteThrough(coordinates, signal)).resolves.toEqual({
        coordinates, distanceMeters: 12000, durationSeconds: 1800,
      });
      expect(post).toHaveBeenCalledWith('/routing/route', { coordinates }, { timeout: 50000, signal });
      post.mockRejectedValueOnce(new Error('Routing unavailable'));
      await expect(mapboxApi.getDrivingRouteThrough(coordinates, signal)).resolves.toBeNull();
    } finally {
      post.mockRestore();
    }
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
  const pollingError = (status: number) => new AxiosError('Error polling replan', undefined, undefined, undefined, {
    status, statusText: '', data: null, headers: {}, config: { headers: new AxiosHeaders() },
  });

  it('retries a gateway timeout on the same job and returns the validated day schedule', async () => {
    vi.useFakeTimers();
    const running = { id: 'job-2', status: 'RUNNING' };
    const result = {
      day: 2, snapshot_id: 'day-two', dataset_name: 'demo.json', package_count: 1, replan_candidate_count: 1,
      drivers: [{ id: 'driver-1', name: 'Tài xế mẫu' }], catalog: [], completed_order_ids: [], plan: { shifts: [] },
      orders: [{ id: 'order-1', code: 'MOI-01', destination: 'Đà Nẵng', window_start_sec: 0, window_end_sec: 10,
        package_count: 1, is_new: true }],
    };
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: running });
    const get = vi.spyOn(apiClient, 'get').mockRejectedValueOnce(pollingError(504)).mockResolvedValueOnce({ data: running })
      .mockResolvedValueOnce({ data: { ...running, status: 'SUCCEEDED', result } });
    try {
      const pending = tripsApi.replanDriverScheduleDemo(step);
      await vi.advanceTimersByTimeAsync(6000);
      await expect(pending).resolves.toEqual(result);
      expect(post).toHaveBeenCalledWith(path, step, { timeout: 30_000 });
      expect(post).toHaveBeenCalledTimes(1);
      expect(get.mock.calls).toEqual(Array.from({ length: 3 }, () => [`${path}/job-2`, { timeout: 30_000 }]));
    } finally {
      post.mockRestore();
      get.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each([{ status: 504, attempts: 4, elapsed: 22500 }, { status: 403, attempts: 1, elapsed: 1500 }])(
    'stops after $attempts status requests when HTTP $status persists', async ({ status, attempts, elapsed }) => {
      vi.useFakeTimers();
      const error = pollingError(status);
      const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { id: 'job-2', status: 'RUNNING' } });
      const get = vi.spyOn(apiClient, 'get').mockRejectedValue(error);
      try {
        const failure = expect(tripsApi.replanDriverScheduleDemo(step)).rejects.toBe(error);
        await vi.advanceTimersByTimeAsync(elapsed);
        await failure;
        expect(post).toHaveBeenCalledTimes(1);
        expect(get).toHaveBeenCalledTimes(attempts);
      } finally {
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    },
  );

  it('cancels during backoff before another status request', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { id: 'job-2', status: 'RUNNING' } });
    const get = vi.spyOn(apiClient, 'get').mockRejectedValue(pollingError(504));
    try {
      const canceled = expect(tripsApi.replanDriverScheduleDemo(step, controller.signal)).rejects.toMatchObject({ code: 'ERR_CANCELED' });
      await vi.advanceTimersByTimeAsync(1500);
      controller.abort();
      await canceled;
      await vi.advanceTimersByTimeAsync(3000);
      expect(get).toHaveBeenCalledTimes(1);
    } finally {
      post.mockRestore();
      get.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps polling after the server acknowledges cancellation', async () => {
    vi.useFakeTimers();
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { id: 'job-2', status: 'RUNNING' } });
    const get = vi.spyOn(apiClient, 'get')
      .mockResolvedValueOnce({ data: { id: 'job-2', status: 'CANCEL_REQUESTED' } })
      .mockResolvedValueOnce({ data: { id: 'job-2', status: 'CANCELLED' } });
    const onJob = vi.fn();
    try {
      const result = tripsApi.replanDriverScheduleDemo(step, undefined, onJob);
      await vi.advanceTimersByTimeAsync(3000);
      await expect(result).resolves.toBeNull();
      expect(onJob.mock.calls.map(([job]) => job.status)).toEqual(['RUNNING', 'CANCEL_REQUESTED', 'CANCELLED']);
    } finally {
      post.mockRestore();
      get.mockRestore();
      vi.useRealTimers();
    }
  });

  it('resumes a known job by GET without submitting another replan', async () => {
    const post = vi.spyOn(apiClient, 'post');
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue({ data: { id: 'job-2', status: 'CANCELLED' } });
    try {
      await expect(tripsApi.resumeDriverScheduleDemoReplan('job-2')).resolves.toBeNull();
      expect(get).toHaveBeenCalledExactlyOnceWith(`${path}/job-2`, { timeout: 30_000 });
      expect(post).not.toHaveBeenCalled();
    } finally {
      post.mockRestore();
      get.mockRestore();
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
        { timeout: 50_000, signal: undefined },
      );
    } finally {
      get.mockRestore();
      post.mockRestore();
    }
  });
});

