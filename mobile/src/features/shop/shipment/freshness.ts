// Pure freshness helper from the TV3 prototype checkpoint.
export type Freshness = "FRESH" | "STALE" | "MISSING" | "FUTURE" | "INVALID";
export interface Clock { nowMs(): number }
export interface FreshnessLimits {
  readonly maxAgeMs: number;
  readonly maxFutureSkewMs: number;
}

const nonnegativeInteger = (n: number) => Number.isSafeInteger(n) && n >= 0;
export function evaluateFreshness(measuredAtMs: number | undefined, clock: Clock, limits: FreshnessLimits): Freshness {
  const now = clock.nowMs();
  if (![now, limits.maxAgeMs, limits.maxFutureSkewMs].every(nonnegativeInteger)) return "INVALID";
  if (measuredAtMs === undefined) return "MISSING";
  if (!nonnegativeInteger(measuredAtMs)) return "INVALID";
  const age = now - measuredAtMs;
  if (age < -limits.maxFutureSkewMs) return "FUTURE";
  return age > limits.maxAgeMs ? "STALE" : "FRESH";
}
