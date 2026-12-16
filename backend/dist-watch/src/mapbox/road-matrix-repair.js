"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.repairParetoDominatedMatrixPairs = repairParetoDominatedMatrixPairs;
const DOMINANCE_EPSILON = 1e-6;
function repairParetoDominatedMatrixPairs(distancesMeters, durationsSeconds) {
    const nodeCount = Math.min(distancesMeters.length, durationsSeconds.length);
    if (nodeCount < 3)
        return;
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
                if (i === k)
                    continue;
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
                    if (j === i || j === k)
                        continue;
                    const dKj = distK[j];
                    const tKj = durK[j];
                    const curDist = distI[j];
                    const curDur = durI[j];
                    if (!Number.isFinite(dKj) ||
                        !Number.isFinite(tKj) ||
                        !Number.isFinite(curDist) ||
                        !Number.isFinite(curDur) ||
                        dKj < 0 ||
                        tKj < 0) {
                        continue;
                    }
                    const viaDist = dIk + dKj;
                    const viaDur = tIk + tKj;
                    if (viaDist <= curDist &&
                        viaDur <= curDur &&
                        (curDist - viaDist > DOMINANCE_EPSILON || curDur - viaDur > DOMINANCE_EPSILON)) {
                        distI[j] = viaDist;
                        durI[j] = viaDur;
                        changed = true;
                    }
                }
            }
        }
    }
}
//# sourceMappingURL=road-matrix-repair.js.map