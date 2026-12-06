const DOMINANCE_EPSILON = 1e-6;

/**
 * Repairs directed pairs (i -> j) that are Pareto-dominated by an intermediate path
 * (i -> k -> j): never worse on distance or duration, and strictly better on at least one.
 * Keeping both metrics coupled prevents adding stops from artificially shrinking distance/ETA.
 */
export function repairParetoDominatedMatrixPairs(
  distancesMeters: number[][],
  durationsSeconds: number[][],
): void {
  const nodeCount = Math.min(distancesMeters.length, durationsSeconds.length);
  if (nodeCount < 3) return;

  let changed = true;
  while (changed) {
    changed = false;
    for (let k = 0; k < nodeCount; k++) {
      const distK = distancesMeters[k];
      const durK = durationsSeconds[k];
      if (!distK || !durK || distK.length < nodeCount || durK.length < nodeCount) {
        continue;
      }
      for (let i = 0; i < nodeCount; i++) {
        if (i === k) continue;
        const distI = distancesMeters[i];
        const durI = durationsSeconds[i];
        if (!distI || !durI || distI.length < nodeCount || durI.length < nodeCount) {
          continue;
        }
        const dIk = distI[k];
        const tIk = durI[k];
        if (!Number.isFinite(dIk) || !Number.isFinite(tIk) || dIk < 0 || tIk < 0) {
          continue;
        }
        for (let j = 0; j < nodeCount; j++) {
          if (j === i || j === k) continue;
          const dKj = distK[j];
          const tKj = durK[j];
          const curDist = distI[j];
          const curDur = durI[j];
          if (
            !Number.isFinite(dKj) ||
            !Number.isFinite(tKj) ||
            !Number.isFinite(curDist) ||
            !Number.isFinite(curDur) ||
            dKj < 0 ||
            tKj < 0
          ) {
            continue;
          }
          const viaDist = dIk + dKj;
          const viaDur = tIk + tKj;
          if (
            viaDist <= curDist &&
            viaDur <= curDur &&
            (curDist - viaDist > DOMINANCE_EPSILON || curDur - viaDur > DOMINANCE_EPSILON)
          ) {
            distI[j] = viaDist;
            durI[j] = viaDur;
            changed = true;
          }
        }
      }
    }
  }
}
