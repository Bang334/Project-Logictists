import { z } from "zod";
import type { Scope } from "./lifecycle";
import type { Ack, Row, Sample, TelemetryTransport } from "./telemetry";

const acknowledgements = z.array(z.object({ id: z.string(), receivedAt: z.number().int().nonnegative() }));
export function gpsFixtureClient(username: string, scope: Scope, current: () => boolean) {
  if (!__DEV__) throw new Error("FIXTURE_GPS_UNAVAILABLE");
  const base = "http://127.0.0.1:4008";
  let token: string | undefined;
  async function call(path: string, body: object) {
    if (path !== "/close" && !current()) throw new Error("SESSION_CHANGED");
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 8000);
    try {
      const response = await fetch(base + path, {
        method: "POST", headers: {
          "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}),
        }, body: JSON.stringify(body), signal: abort.signal,
      });
      if (!response.ok) throw new Error("FIXTURE_GPS_UNAVAILABLE");
      const data: unknown = await response.json();
      if (path !== "/close" && !current()) throw new Error("SESSION_CHANGED");
      return data;
    } finally { clearTimeout(timer); }
  }
  function activate() {
    return call("/activate", { username, password: "fixture", scope }).then(data => {
      token = z.object({ token: z.string() }).parse(data).token;
    });
  }
  const transport: TelemetryTransport = {
    async send(identity: Scope, samples: readonly Sample[]): Promise<readonly Ack[]> {
      if (!token) await activate();
      return acknowledgements.parse(await call("/batch", { scope: identity, samples }));
    },
  };
  return {
    transport,
    async readback(rows: readonly Row[]) {
      if (!token) await activate();
      await call("/readback", { scope, rows: rows.slice(-40).map(({ sample, receivedAt, sequence }) => ({
        sampleId: sample.id, measuredAt: sample.measuredAt, receivedAt, sequence,
      })) });
    },
    async close() {
      if (token) await call("/close", {});
      token = undefined;
    },
  };
}
