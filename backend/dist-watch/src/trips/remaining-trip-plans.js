"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.findReplaceableTripPlans = findReplaceableTripPlans;
exports.retainCompleteTripReplacements = retainCompleteTripReplacements;
const client_1 = require("@prisma/client");
async function findReplaceableTripPlans(db, scope, start, tripIds) {
    const trips = await db.trip.findMany({
        where: {
            ...(tripIds ? { id: { in: tripIds } } : {}),
            managingBranchId: scope,
            status: { in: [client_1.TripStatus.DRAFT, client_1.TripStatus.PLANNED] },
            plannedStartTime: { gte: start },
            actualStartTime: null,
            actualEndTime: null,
            executionEvents: { none: {} },
            transferAssignments: { none: {} },
            stops: { every: { status: 'PENDING', actualArrivalTime: null, actualDepartureTime: null } },
            assignments: { some: { role: 'PRIMARY' }, every: { status: 'ASSIGNED', respondedAt: null } },
            reservations: { none: { status: { in: [client_1.ReservationStatus.ACTIVE, client_1.ReservationStatus.COMMITTED] } } },
        },
        select: {
            id: true, version: true, managingBranchId: true,
            vehicleId: true, totalDistanceKm: true, plannedStartTime: true,
            assignments: { select: { driverId: true } },
            allocations: {
                where: { releasedAt: null },
                select: {
                    id: true, packageId: true,
                    orderItem: { select: { orderId: true } },
                },
            },
        },
        orderBy: { id: 'asc' },
    });
    if (!trips.length)
        return [];
    const orderIds = [...new Set(trips.flatMap(trip => trip.allocations.map(allocation => allocation.orderItem.orderId)))];
    const orders = await db.order.findMany({
        where: {
            id: { in: orderIds }, branchId: scope, status: client_1.OrderStatus.ASSIGNED,
            orderType: 'B2B_TRANSPORT', packageDataStatus: 'COMPLETE',
        },
        select: {
            id: true,
            items: { select: {
                    packages: { select: {
                            id: true, status: true,
                            allocations: { where: { releasedAt: null }, select: { id: true } },
                        } },
                } },
        },
    });
    const ordersById = new Map(orders.map(order => [
        order.id,
        order.items.flatMap(item => item.packages),
    ]));
    let eligible = trips.filter(trip => trip.allocations.length > 0);
    for (;;) {
        const allocationIds = new Set(eligible.flatMap(trip => trip.allocations.map(allocation => allocation.id)));
        const next = eligible.filter(trip => trip.allocations.every(allocation => {
            const packages = ordersById.get(allocation.orderItem.orderId);
            return packages?.some(pkg => pkg.id === allocation.packageId && pkg.allocations[0]?.id === allocation.id) &&
                packages.every(pkg => pkg.status === client_1.PackageStatus.ALLOCATED && pkg.allocations.length === 1 &&
                    allocationIds.has(pkg.allocations[0].id));
        }));
        if (next.length === eligible.length)
            return next;
        eligible = next;
    }
}
function retainCompleteTripReplacements(trips, keep) {
    let selected = trips.filter(keep);
    for (;;) {
        const keptIds = new Set(selected.map(trip => trip.id));
        const lockedOrders = new Set(trips.filter(trip => !keptIds.has(trip.id))
            .flatMap(trip => trip.allocations.map(allocation => allocation.orderItem.orderId)));
        const next = selected.filter(trip => trip.allocations.every(allocation => !lockedOrders.has(allocation.orderItem.orderId)));
        if (next.length === selected.length)
            return next;
        selected = next;
    }
}
//# sourceMappingURL=remaining-trip-plans.js.map