"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.STOP_EN_ROUTE = void 0;
exports.findActiveTripStop = findActiveTripStop;
exports.STOP_EN_ROUTE = 'STOP_EN_ROUTE';
async function findActiveTripStop(tx, tripId) {
    const latest = await tx.executionEvent.findFirst({
        where: { tripId, eventType: exports.STOP_EN_ROUTE },
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        select: { tripStop: { select: { id: true, status: true, sequence: true } } },
    });
    const stop = latest?.tripStop;
    return stop && ['PENDING', 'ARRIVED'].includes(stop.status) ? stop : null;
}
//# sourceMappingURL=active-trip-stop.js.map