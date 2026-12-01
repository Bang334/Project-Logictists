import axios from 'axios';
import { ValhallaRouting } from '../../src/mapbox/valhalla-routing';

jest.mock('axios', () => ({
  __esModule: true,
  default: { post: jest.fn(), isCancel: jest.fn(), isAxiosError: jest.fn() },
}));

describe('Valhalla road data', () => {
  const routing = new ValhallaRouting('http://localhost:8002');
  const post = jest.mocked(axios.post);

  beforeEach(() => post.mockReset());

  it('decodes longitude/latitude and preserves revisited stops in order', async () => {
    post.mockResolvedValue({ data: { trip: {
      legs: [{ shape: '??AA' }, { shape: 'AA@@' }],
      summary: { length: 1, time: 120 },
    } } });
    const route = await routing.route([[0, 0], [0.000001, 0.000001], [0, 0]]);
    expect(route.geometry).toEqual({
      type: 'LineString',
      coordinates: [[0, 0], [0.000001, 0.000001], [0, 0]],
      waypoint_indices: [0, 1, 2],
    });
    expect(route.durationMinutes).toBe(2);
  });

  it('assembles directional matrix blocks in meters and seconds', async () => {
    post.mockImplementation(async (_url, body) => {
      const { sources, targets } = body as { sources: { lon: number }[]; targets: { lon: number }[] };
      return { data: { units: 'kilometers', sources_to_targets: {
        distances: sources.map(source => targets.map(target => source.lon * 100 + target.lon)),
        durations: sources.map(source => targets.map(target => source.lon * 10 + target.lon)),
      } } };
    });
    const points: [number, number][] = Array.from({ length: 101 }, (_, index) => [index / 2, 0]);
    const result = await routing.matrix(points);
    expect(post).toHaveBeenCalledTimes(4);
    expect(result.distancesMeters[100][0]).toBe(5_000_000);
    expect(result.distancesMeters[0][100]).toBe(50_000);
    expect(result.durationsSeconds[100][0]).toBe(500);
  });

  it('rejects unreachable pairs', async () => {
    post.mockResolvedValue({ data: { units: 'kilometers', sources_to_targets: {
      distances: [[0, null], [1, 0]], durations: [[0, null], [60, 0]],
    } } });
    await expect(routing.matrix([[106, 10], [105, 20]])).rejects.toThrow(/0 → 1/);
  });

  it('extends a matrix using only cells to or from the new coordinates', async () => {
    const base = {
      distancesMeters: [[0, 101], [202, 0]],
      durationsSeconds: [[0, 11], [22, 0]],
    };
    const requestedBlocks: Array<[number[], number[]]> = [];
    post.mockImplementation(async (_url, body) => {
      const { sources, targets } = body as { sources: { lon: number }[]; targets: { lon: number }[] };
      requestedBlocks.push([sources.map(point => point.lon), targets.map(point => point.lon)]);
      return { data: { units: 'kilometers', sources_to_targets: {
        distances: sources.map(source => targets.map(target => (source.lon * 10 + target.lon) / 1000)),
        durations: sources.map(source => targets.map(target => source.lon * 10 + target.lon)),
      } } };
    });

    const result = await routing.matrix([[1, 0], [2, 0], [3, 0]], undefined, base);

    expect(requestedBlocks).toEqual([[[1, 2], [3]], [[3], [1, 2]], [[3], [3]]]);
    expect(result.distancesMeters).toEqual([[0, 101, 13], [202, 0, 23], [31, 32, 33]]);
    expect(result.durationsSeconds).toEqual([[0, 11, 13], [22, 0, 23], [31, 32, 33]]);
    expect(base.distancesMeters).toEqual([[0, 101], [202, 0]]);
  });

  it('fills a missing directed connection only with a verified point-to-point route', async () => {
    post.mockResolvedValueOnce({ data: { units: 'kilometers', sources_to_targets: {
      distances: [[0, null], [1, 0]], durations: [[0, null], [60, 0]],
    } } });
    post.mockResolvedValueOnce({ data: { trip: {
      legs: [{ shape: '??AA' }],
      summary: { length: 2, time: 90 },
    } } });
    const result = await routing.matrix([[106, 10], [105, 20]]);
    expect(result.distancesMeters).toEqual([[0, 2000], [1000, 0]]);
    expect(result.durationsSeconds).toEqual([[0, 90], [60, 0]]);
    expect(post.mock.calls[1][0]).toBe('http://localhost:8002/route');
  });
});
