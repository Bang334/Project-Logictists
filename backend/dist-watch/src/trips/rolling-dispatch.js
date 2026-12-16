"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_ROLLING_PACKAGES = exports.MAX_ROLLING_CANDIDATES = exports.ROLLING_CANDIDATE_MULTIPLIER = void 0;
exports.sizeRollingDispatch = sizeRollingDispatch;
const interprovincial_policy_1 = require("./interprovincial-policy");
exports.ROLLING_CANDIDATE_MULTIPLIER = 2;
exports.MAX_ROLLING_CANDIDATES = 500;
exports.MAX_ROLLING_PACKAGES = 4_000;
const MAX_ROLLING_MATRIX_POINTS = 512;
const DEFAULT_HUB_CLUSTER_RADIUS_KM = 45;
const AGE_BUCKET_SIZE = 24;
const SECONDS_PER_STRAIGHT_LINE_KM = 100;
const EARTH_RADIUS_KM = 6371;
function distanceKm(from, to) {
    const radians = Math.PI / 180;
    const dLat = (to.latitude - from.latitude) * radians;
    const dLon = (to.longitude - from.longitude) * radians;
    const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(from.latitude * radians) * Math.cos(to.latitude * radians) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(Math.min(1, a)));
}
const coordinateKey = (point) => `${point.latitude.toFixed(6)}:${point.longitude.toFixed(6)}`;
function clusterPointsIntoHubs(pointsByKey, radiusKm) {
    const keys = [...pointsByKey.keys()];
    const parent = new Map(keys.map(key => [key, key]));
    const find = (key) => {
        let cur = key;
        while (parent.get(cur) !== cur) {
            const next = parent.get(cur);
            parent.set(cur, parent.get(next));
            cur = next;
        }
        return cur;
    };
    const union = (a, b) => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb)
            parent.set(rb, ra);
    };
    for (let i = 0; i < keys.length; i++) {
        const ka = keys[i];
        const pa = pointsByKey.get(ka);
        for (let j = i + 1; j < keys.length; j++) {
            const kb = keys[j];
            const pb = pointsByKey.get(kb);
            if (distanceKm(pa, pb) <= radiusKm)
                union(ka, kb);
        }
    }
    return new Map(keys.map(key => [key, find(key)]));
}
function sizeRollingDispatch(orders, vehicles, drivers, requiredOrderIds = new Set(), options = {}) {
    const vehiclesByCompatibility = vehicles.map(vehicle => ({
        vehicle,
        matches: drivers.filter(driver => (0, interprovincial_policy_1.isDriverCompatibleWithVehicleSlot)({ driver, vehicle })),
    })).sort((a, b) => a.matches.length - b.matches.length);
    const usedDrivers = new Set();
    const matchedVehicles = [];
    let crewSeconds = 0;
    const shiftEndSec = options.shiftEndSec;
    const maxDailyDrivingSec = options.maxDailyDrivingSec ?? 36_000;
    const maxWeeklyDrivingSec = options.maxWeeklyDrivingSec;
    for (const { vehicle, matches } of vehiclesByCompatibility) {
        const driver = matches.filter(match => !usedDrivers.has(match) && match.available_end_sec > vehicle.available_start_sec)
            .sort((a, b) => b.available_end_sec - a.available_end_sec)[0];
        if (!driver)
            continue;
        usedDrivers.add(driver);
        matchedVehicles.push(vehicle);
        const availEnd = Math.min(driver.available_end_sec, vehicle.available_end_sec);
        const windowSec = Math.max(0, availEnd - vehicle.available_start_sec);
        if (shiftEndSec !== undefined) {
            const shiftSpan = Math.max(0, Math.min(shiftEndSec, availEnd) - vehicle.available_start_sec);
            if (driver.allows_overnight && windowSec > shiftSpan) {
                let overnightCap = Math.floor(maxDailyDrivingSec * 1.7);
                if (typeof maxWeeklyDrivingSec === 'number') {
                    overnightCap = Math.min(overnightCap, Math.max(0, maxWeeklyDrivingSec - (driver.initial_weekly_driving_sec ?? 0)));
                }
                crewSeconds += Math.min(windowSec, Math.max(shiftSpan, overnightCap));
            }
            else {
                crewSeconds += shiftSpan;
            }
        }
        else {
            crewSeconds += windowSec;
        }
    }
    if (!matchedVehicles.length)
        return { estimatedOrderCount: 0, orderIds: [] };
    const byOrder = new Map();
    const isRequired = (order) => requiredOrderIds.has(order.source_order_id ?? order.id);
    const ordered = requiredOrderIds.size
        ? [...orders.filter(isRequired), ...orders.filter(order => !isRequired(order))]
        : orders;
    for (const order of ordered) {
        const id = order.source_order_id ?? order.id;
        const parts = byOrder.get(id);
        if (parts)
            parts.push(order);
        else if (byOrder.size < exports.MAX_ROLLING_CANDIDATES)
            byOrder.set(id, [order]);
    }
    if (!byOrder.size)
        return { estimatedOrderCount: 0, orderIds: [] };
    const maxPayloadKg = Math.max(...matchedVehicles.map(vehicle => vehicle.payload_limit_kg));
    let estimatedSeconds = 0;
    const pointsByKey = new Map();
    for (const vehicle of vehicles) {
        pointsByKey.set(coordinateKey(vehicle.depot), vehicle.depot);
        if (vehicle.end_depot)
            pointsByKey.set(coordinateKey(vehicle.end_depot), vehicle.end_depot);
    }
    const entries = [];
    const explicitUrgentIds = options.urgentOrderIds;
    const nextDispatchSec = options.nextDispatchSec;
    const hasSlaPenalty = Boolean(options.lateDeliveryPenaltyMode) &&
        options.lateDeliveryPenaltyMode !== 'NONE' &&
        (options.lateDeliveryPenaltyValue ?? 0) > 0 &&
        options.deliveryGraceDays !== undefined;
    let rankIndex = 0;
    for (const [id, parts] of byOrder) {
        let packages = 0;
        let weightKg = 0;
        let maxDirectSec = 0;
        let isUrgent = Boolean(explicitUrgentIds?.has(id));
        const pointKeys = [];
        for (const part of parts) {
            const deadhead = Math.min(...matchedVehicles.map(vehicle => distanceKm(part.pickup_location, vehicle.depot)));
            const tripKm = distanceKm(part.pickup_location, part.delivery_location);
            const directSec = Math.ceil(tripKm * SECONDS_PER_STRAIGHT_LINE_KM);
            maxDirectSec = Math.max(maxDirectSec, directSec);
            if (!isUrgent && nextDispatchSec !== undefined) {
                const minDeliveryIfDeferred = nextDispatchSec + directSec;
                const expiresPickup = part.pickup_window_end_sec !== undefined && part.pickup_window_end_sec < nextDispatchSec;
                const missesHardDelivery = part.delivery_window_end_sec !== undefined && minDeliveryIfDeferred > part.delivery_window_end_sec;
                const travelGraceSec = Math.round(tripKm * 300);
                const slaDeadlineSec = (part.ordered_at_sec ?? 0) + (options.deliveryGraceDays ?? 0) * 86_400 + travelGraceSec;
                const missesSla = hasSlaPenalty && minDeliveryIfDeferred > slaDeadlineSec;
                if (expiresPickup || missesHardDelivery || missesSla) {
                    isUrgent = true;
                }
            }
            const partWeightKg = part.items?.reduce((sum, item) => sum + item.weight_kg, 0) ?? 0;
            const minimumLoads = Math.max(1, Math.ceil(partWeightKg / maxPayloadKg));
            estimatedSeconds += Math.max(60, (deadhead + tripKm) * SECONDS_PER_STRAIGHT_LINE_KM * minimumLoads +
                part.pickup_service_time_sec + part.delivery_service_time_sec);
            packages += part.items?.length ?? 0;
            weightKg += partWeightKg;
            const pKey = coordinateKey(part.pickup_location);
            const dKey = coordinateKey(part.delivery_location);
            pointsByKey.set(pKey, part.pickup_location);
            pointsByKey.set(dKey, part.delivery_location);
            pointKeys.push(pKey, dKey);
        }
        entries.push({
            id,
            rankIndex: rankIndex++,
            isRequired: requiredOrderIds.has(id),
            isUrgent,
            maxDirectSec,
            packages,
            weightKg,
            pickupKey: coordinateKey(parts[0].pickup_location),
            deliveryKey: coordinateKey(parts[0].delivery_location),
            pointKeys,
        });
    }
    const estimatedOrderCount = Math.max(1, Math.floor(crewSeconds * byOrder.size / estimatedSeconds));
    const orderCap = Math.min(exports.MAX_ROLLING_CANDIDATES, Math.max(estimatedOrderCount * exports.ROLLING_CANDIDATE_MULTIPLIER, requiredOrderIds.size));
    const packageCap = Math.min(exports.MAX_ROLLING_PACKAGES, Math.max(1, options.maxPackages ?? exports.MAX_ROLLING_PACKAGES));
    const coordinates = new Set(vehicles.flatMap(vehicle => [
        coordinateKey(vehicle.depot), ...(vehicle.end_depot ? [coordinateKey(vehicle.end_depot)] : []),
    ]));
    const hubRadiusKm = options.hubClusterRadiusKm ?? DEFAULT_HUB_CLUSTER_RADIUS_KM;
    const hubOf = clusterPointsIntoHubs(pointsByKey, hubRadiusKm);
    const distinctPickupHubs = new Set(entries.map(entry => hubOf.get(entry.pickupKey)));
    const totalEntryPackages = entries.reduce((sum, entry) => sum + entry.packages, 0);
    if (distinctPickupHubs.size <= 1 || (entries.length <= orderCap && totalEntryPackages <= packageCap)) {
        const prioritizedEntries = entries.some(entry => entry.isUrgent && !entry.isRequired)
            ? [
                ...entries.filter(entry => entry.isRequired),
                ...entries.filter(entry => !entry.isRequired && entry.isUrgent),
                ...entries.filter(entry => !entry.isRequired && !entry.isUrgent),
            ]
            : entries;
        const admitted = new Set();
        let totalPackages = 0;
        for (const entry of prioritizedEntries) {
            const additionalPoints = new Set(entry.pointKeys.filter(key => !coordinates.has(key)));
            if (admitted.size >= orderCap ||
                coordinates.size + additionalPoints.size > MAX_ROLLING_MATRIX_POINTS ||
                totalPackages + entry.packages > packageCap) {
                if (entry.isRequired)
                    break;
                continue;
            }
            admitted.add(entry.id);
            totalPackages += entry.packages;
            for (const key of additionalPoints)
                coordinates.add(key);
        }
        const orderIds = prioritizedEntries === entries
            ? entries.filter(entry => admitted.has(entry.id)).map(entry => entry.id)
            : prioritizedEntries.filter(entry => admitted.has(entry.id)).map(entry => entry.id);
        return { estimatedOrderCount, orderIds };
    }
    const hubVehicles = new Map();
    for (const vehicle of matchedVehicles) {
        const vHub = hubOf.get(coordinateKey(vehicle.depot));
        hubVehicles.set(vHub, (hubVehicles.get(vHub) ?? 0) + 1);
    }
    const selectedIds = new Set();
    let totalPackages = 0;
    const tryAdmit = (entry) => {
        if (selectedIds.has(entry.id))
            return true;
        const additionalPoints = new Set(entry.pointKeys.filter(key => !coordinates.has(key)));
        if (selectedIds.size >= orderCap ||
            coordinates.size + additionalPoints.size > MAX_ROLLING_MATRIX_POINTS ||
            totalPackages + entry.packages > packageCap) {
            return false;
        }
        selectedIds.add(entry.id);
        totalPackages += entry.packages;
        for (const key of additionalPoints)
            coordinates.add(key);
        return true;
    };
    const forcedHubs = new Set();
    const openedDestHubs = new Set();
    for (const entry of entries) {
        if (!entry.isRequired)
            continue;
        if (!tryAdmit(entry))
            break;
        forcedHubs.add(hubOf.get(entry.pickupKey));
        openedDestHubs.add(hubOf.get(entry.deliveryKey));
    }
    for (const entry of entries) {
        if (selectedIds.has(entry.id) || !entry.isUrgent)
            continue;
        if (tryAdmit(entry)) {
            openedDestHubs.add(hubOf.get(entry.deliveryKey));
        }
    }
    const hubEntries = new Map();
    for (const entry of entries) {
        if (selectedIds.has(entry.id))
            continue;
        const pHub = hubOf.get(entry.pickupKey);
        const group = hubEntries.get(pHub);
        if (group)
            group.push(entry);
        else
            hubEntries.set(pHub, [entry]);
    }
    const rankedHubs = [...hubEntries.entries()].sort(([hubA, listA], [hubB, listB]) => {
        const forcedDiff = (forcedHubs.has(hubA) ? 0 : 1) - (forcedHubs.has(hubB) ? 0 : 1);
        if (forcedDiff !== 0)
            return forcedDiff;
        const firstA = listA[0].rankIndex;
        const firstB = listB[0].rankIndex;
        const bucketDiff = Math.floor(firstA / AGE_BUCKET_SIZE) - Math.floor(firstB / AGE_BUCKET_SIZE);
        if (bucketDiff !== 0)
            return bucketDiff;
        const fleetDiff = ((hubVehicles.get(hubB) ?? 0) > 0 ? 1 : 0) - ((hubVehicles.get(hubA) ?? 0) > 0 ? 1 : 0);
        if (fleetDiff !== 0)
            return fleetDiff;
        return firstA - firstB;
    });
    const openedHubs = new Set(forcedHubs);
    const deferredHubs = [];
    for (const [hubId, list] of rankedHubs) {
        const hubPackages = list.reduce((sum, item) => sum + item.packages, 0);
        const hubPoints = new Set(list.flatMap(item => item.pointKeys).filter(key => !coordinates.has(key)));
        if (selectedIds.size + list.length <= orderCap &&
            totalPackages + hubPackages <= packageCap &&
            coordinates.size + hubPoints.size <= MAX_ROLLING_MATRIX_POINTS) {
            for (const item of list) {
                if (tryAdmit(item))
                    openedDestHubs.add(hubOf.get(item.deliveryKey));
            }
            openedHubs.add(hubId);
        }
        else {
            deferredHubs.push([hubId, list]);
        }
    }
    const backhauls = deferredHubs
        .flatMap(([, list]) => list)
        .filter(item => !selectedIds.has(item.id) &&
        openedDestHubs.has(hubOf.get(item.pickupKey)) &&
        openedHubs.has(hubOf.get(item.deliveryKey)))
        .sort((a, b) => (b.packages - a.packages) || (b.weightKg - a.weightKg) || (a.rankIndex - b.rankIndex));
    for (const item of backhauls) {
        if (selectedIds.size >= orderCap || totalPackages >= packageCap)
            break;
        if (tryAdmit(item))
            openedDestHubs.add(hubOf.get(item.deliveryKey));
    }
    if (selectedIds.size < orderCap && totalPackages < packageCap) {
        for (const [hubId, list] of deferredHubs) {
            const remainingInHub = list.filter(item => !selectedIds.has(item.id));
            if (!remainingInHub.length)
                continue;
            const remHubPackages = remainingInHub.reduce((sum, item) => sum + item.packages, 0);
            const headroomPackages = packageCap - totalPackages;
            const underUtilized = totalPackages < Math.floor(packageCap * 0.6) && selectedIds.size < Math.floor(orderCap * 0.6);
            if ((hubVehicles.get(hubId) ?? 0) > 0 && !underUtilized && remHubPackages > 0 && headroomPackages < remHubPackages * 0.75) {
                continue;
            }
            const byDest = new Map();
            for (const item of remainingInHub) {
                const dHub = hubOf.get(item.deliveryKey);
                const lane = byDest.get(dHub);
                if (lane)
                    lane.push(item);
                else
                    byDest.set(dHub, [item]);
            }
            const lanes = [...byDest.entries()].sort(([dA, lA], [dB, lB]) => {
                const linkA = openedHubs.has(dA) || openedDestHubs.has(dA) ? 0 : 1;
                const linkB = openedHubs.has(dB) || openedDestHubs.has(dB) ? 0 : 1;
                if (linkA !== linkB)
                    return linkA - linkB;
                const wDiff = lB.reduce((s, x) => s + x.weightKg, 0) - lA.reduce((s, x) => s + x.weightKg, 0);
                if (wDiff !== 0)
                    return wDiff;
                return lA[0].rankIndex - lB[0].rankIndex;
            });
            for (const [dHub, lane] of lanes) {
                const lanePkgs = lane.reduce((s, x) => s + x.packages, 0);
                const lanePts = new Set(lane.flatMap(x => x.pointKeys).filter(key => !coordinates.has(key)));
                if (selectedIds.size + lane.length <= orderCap &&
                    totalPackages + lanePkgs <= packageCap &&
                    coordinates.size + lanePts.size <= MAX_ROLLING_MATRIX_POINTS) {
                    for (const item of lane) {
                        if (tryAdmit(item))
                            openedDestHubs.add(dHub);
                    }
                }
                else {
                    const maxLaneDirectSec = lane.reduce((best, x) => Math.max(best, x.maxDirectSec), 0);
                    const partialLane = maxLaneDirectSec <= 14_400
                        ? [...lane].sort((a, b) => a.rankIndex - b.rankIndex)
                        : [...lane].sort((a, b) => (b.packages - a.packages) || (b.weightKg - a.weightKg) || (a.rankIndex - b.rankIndex));
                    for (const item of partialLane) {
                        if (selectedIds.size >= orderCap || totalPackages >= packageCap)
                            break;
                        if (tryAdmit(item))
                            openedDestHubs.add(dHub);
                    }
                }
            }
        }
    }
    const orderIds = entries.filter(entry => selectedIds.has(entry.id)).map(entry => entry.id);
    return { estimatedOrderCount, orderIds };
}
//# sourceMappingURL=rolling-dispatch.js.map