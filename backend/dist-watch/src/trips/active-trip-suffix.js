"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.prepareActiveTripSuffixes = prepareActiveTripSuffixes;
exports.approveActiveTripSuffix = approveActiveTripSuffix;
exports.activateApprovedTripSuffix = activateApprovedTripSuffix;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const axios_1 = require("axios");
const crypto_1 = require("crypto");
const access_1 = require("../auth/access");
const package_orientations_1 = require("../orders/package-orientations");
const geo_utils_1 = require("../zones/geo.utils");
const active_trip_stop_1 = require("./active-trip-stop");
const interprovincial_policy_1 = require("./interprovincial-policy");
const APPROVED = 'ACTIVE_SUFFIX_APPROVED';
const siteFields = client_1.Prisma.validator()({
    id: true, latitude: true, longitude: true, active: true, updatedAt: true, timezone: true,
    dockingTimeSec: true, handlingSecPerTon: true, handlingSecPerPackage: true, operatingWindows: true,
    maxVehiclePayloadKg: true, maxVehicleLengthCm: true,
});
const isRecord = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
function placedItems(validation) {
    const values = isRecord(validation) && Array.isArray(validation.placed_items) ? validation.placed_items : [];
    return new Map(values.flatMap(item => isRecord(item) && typeof item.item_id === 'string' ? [[item.item_id, item]] : []));
}
function readWaypointGeometry(value) {
    if (!isRecord(value) || value.type !== 'LineString' || !Array.isArray(value.coordinates) || !Array.isArray(value.waypoint_indices))
        return null;
    const { coordinates, waypoint_indices: indices } = value;
    if (!coordinates.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)) ||
        indices.length < 2 || indices.some((point, index) => !Number.isInteger(point) || point < 0 || point >= coordinates.length ||
        (index > 0 && point < indices[index - 1])))
        return null;
    return { type: 'LineString', coordinates, waypoint_indices: indices };
}
function replaceRouteBetweenWaypoints(original, replacement, start, end) {
    const { coordinates, waypoint_indices: points } = original;
    const startPoint = points[start];
    const endPoint = points[end];
    const segment = replacement.coordinates;
    const aligns = (coordinate, other) => coordinate.every((value, index) => Math.abs(value - other[index]) <= 1e-5);
    if (replacement.waypoint_indices.length !== end - start + 1 ||
        replacement.waypoint_indices[0] !== 0 || replacement.waypoint_indices.at(-1) !== segment.length - 1 ||
        !aligns(coordinates[startPoint], segment[0]) || !aligns(coordinates[endPoint], segment[segment.length - 1]))
        return null;
    const shift = startPoint + segment.length - 1 - endPoint;
    return {
        type: 'LineString',
        coordinates: [...coordinates.slice(0, startPoint + 1), ...segment.slice(1, -1), ...coordinates.slice(endPoint)],
        waypoint_indices: [...points.slice(0, start), ...replacement.waypoint_indices.map(index => index + startPoint),
            ...points.slice(end + 1).map(index => index + shift)],
    };
}
const readTrip = (tx, id) => tx.trip.findUnique({
    where: { id },
    include: {
        managingBranch: { select: { timezone: true } },
        vehicle: { include: { vehicleTypeRecord: true, endDepotLocation: true, homeDepotLocation: true } },
        assignments: { where: { status: 'ACCEPTED', role: 'PRIMARY' } },
        stops: { orderBy: { sequence: 'asc' }, include: {
                tasks: { include: {
                        orderStop: { include: { location: { select: siteFields } } },
                        order: { select: { id: true, customerId: true, orderedAt: true } },
                        package: true,
                        allocation: { select: { tripId: true, packageId: true, releasedAt: true } },
                    } },
            } },
        LoadPlan: { orderBy: { revision: 'desc' }, take: 1, include: {
                steps: { orderBy: { stepNumber: 'asc' }, include: { placements: true, tasks: { select: { id: true, tripStopId: true } } } },
            } },
    },
});
function getSuffix(trip, anchor) {
    const future = trip.stops.filter(stop => stop.sequence > anchor.sequence);
    const nextNonDelivery = future.findIndex(stop => stop.stopType !== client_1.StopType.DELIVERY);
    const stops = nextNonDelivery === -1 ? future : future.slice(0, nextNonDelivery);
    if (stops.length < 3 || stops.length > 24 || stops.some(stop => stop.stopType !== client_1.StopType.DELIVERY || stop.status !== 'PENDING' || stop.actualArrivalTime || stop.actualDepartureTime ||
        !stop.plannedArrivalTime || !stop.plannedDepartureTime || !stop.tasks.length ||
        stop.tasks.some(task => task.action !== client_1.TaskAction.UNLOAD || !task.package || !task.order || !task.orderStop ||
            (task.actualQuantity ?? 0) !== 0 ||
            task.allocation?.tripId !== trip.id || task.allocation.packageId !== task.packageId || task.allocation.releasedAt)))
        return null;
    return stops;
}
function findDeliverySteps(steps, anchor, deliveries) {
    const startIndex = steps.indexOf(anchor) + 1;
    const deliverySteps = steps.slice(startIndex, startIndex + deliveries.length);
    if (deliverySteps.length !== deliveries.length || deliverySteps.some((step, index) => step.stepNumber !== anchor.stepNumber + index + 1 || step.operationType !== 'DELIVERY' ||
        !step.tasks.length || step.tasks.some(task => task.tripStopId !== deliveries[index].id)))
        return null;
    return deliverySteps;
}
function allowedAtSlot(stop, slot, sites, vehicle) {
    const arrival = slot.plannedArrivalTime?.getTime();
    const departure = slot.plannedDepartureTime?.getTime();
    if (arrival === undefined || departure === undefined)
        return false;
    const serviceSeconds = (departure - arrival) / 1000;
    const weightKg = stop.tasks.reduce((sum, task) => sum + Number(task.package?.weightG ?? 0) / 1000, 0);
    return stop.tasks.every(({ order, orderStop }) => {
        if (!order || !orderStop || arrival < order.orderedAt.getTime())
            return false;
        const location = orderStop.location ?? (0, interprovincial_policy_1.findMatchingWarehouseLocation)(stop.latitude, stop.longitude, sites);
        if (location && (!location.active ||
            (location.maxVehiclePayloadKg !== null && vehicle.payloadCapacityKg > location.maxVehiclePayloadKg) ||
            (location.maxVehicleLengthCm !== null && vehicle.lengthCm > location.maxVehicleLengthCm)))
            return false;
        const expected = (0, interprovincial_policy_1.expectedWarehouseStopServiceSec)({ baseServiceSec: orderStop.serviceDurationMinutes * 60,
            location, previousLocationKey: null, totalWeightKg: weightKg, packageCount: stop.tasks.length });
        if (serviceSeconds !== expected.expectedSec)
            return false;
        if (orderStop.windowBasis && orderStop.windowBasis !== 'SERVICE_START')
            return false;
        if ((orderStop.windowStart && arrival < orderStop.windowStart.getTime()) ||
            (orderStop.windowEnd && arrival > orderStop.windowEnd.getTime()))
            return false;
        const windows = (0, interprovincial_policy_1.parseOperatingWindows)(location?.operatingWindows);
        if (!windows.length || !location)
            return true;
        const localTime = new Intl.DateTimeFormat('en-GB', { hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
            timeZone: location.timezone }).format(arrival);
        const [hour, minute, second] = localTime.split(':').map(Number);
        const localSeconds = hour * 3600 + minute * 60 + second;
        return windows.some(window => localSeconds >= window.start_sec && localSeconds < window.end_sec &&
            localSeconds + serviceSeconds <= window.end_sec);
    });
}
async function readLocationRules(tx, branchId, stops) {
    const explicit = stops.flatMap(stop => stop.tasks.flatMap(task => task.orderStop?.locationId ? [task.orderStop.locationId] : []));
    const [zones, sites] = await Promise.all([
        tx.loadRestrictionZone.findMany({ where: { branchId, active: true }, orderBy: { id: 'asc' } }),
        tx.location.findMany({ where: { OR: [
                    { id: { in: explicit } },
                    { active: true, type: 'CENTRAL_WAREHOUSE', OR: stops.map(stop => ({
                            latitude: { gte: stop.latitude - 0.0002, lte: stop.latitude + 0.0002 },
                            longitude: { gte: stop.longitude - 0.0002, lte: stop.longitude + 0.0002 },
                        })) },
                ] }, select: siteFields, orderBy: { id: 'asc' } }),
    ]);
    const fingerprint = (0, crypto_1.createHash)('sha256').update(JSON.stringify([zones, sites])).digest('hex');
    return { zones, sites, fingerprint };
}
function toCargo(task) {
    const { package: pkg, order } = task;
    if (!pkg || !order)
        return null;
    const orientations = (0, package_orientations_1.normalizeAllowedOrientations)(pkg.allowedOrientations);
    return {
        id: pkg.id, order_id: order.id, customer_id: order.customerId,
        length_cm: pkg.lengthMm / 10, width_cm: pkg.widthMm / 10, height_cm: pkg.heightMm / 10,
        weight_kg: Number(pkg.weightG) / 1000,
        cargo_kind: pkg.cargoKind, allow_upper_tier: pkg.allowUpperTier,
        no_top_load_requested: pkg.noTopLoadRequested, max_top_load_g: pkg.maxTopLoadG,
        ...(orientations ? { allowed_orientations: orientations } : {}),
    };
}
function validateStepStates(steps, stops, anchorStep, finalStep, sites, vehicle) {
    if (steps.length !== stops.length || new Set(steps.map(step => step.stop_id)).size !== stops.length)
        return false;
    const onboard = new Map(anchorStep.placements.map(placement => [placement.packageId, placement]));
    const original = placedItems(anchorStep.validationResult);
    for (const [index, step] of steps.entries()) {
        const stop = stops.find(value => value.id === step.stop_id);
        if (!stop || !allowedAtSlot(stop, stops[index], sites, vehicle) || !step.is_valid || step.stop_type !== 'DELIVERY' ||
            !Array.isArray(step.unload_sequence) || !Array.isArray(step.placed_items) || !Array.isArray(step.package_access_paths))
            return false;
        const expected = new Set(stop.tasks.map(task => task.packageId));
        if (step.unload_sequence.length !== expected.size || step.unload_sequence.some(id => !expected.delete(id) || !onboard.delete(id)))
            return false;
        if (step.placed_items.length !== onboard.size || new Set(step.placed_items.map(item => item.item_id)).size !== onboard.size)
            return false;
        if (step.placed_items.some(item => {
            const placement = onboard.get(item.item_id);
            return !placement || Math.round(item.x * 10) !== placement.xMm || Math.round(item.y * 10) !== placement.yMm ||
                Math.round((item.z ?? 0) * 10) !== placement.zMm || Math.round(item.length_cm * 10) !== placement.effectiveLengthMm ||
                Math.round(item.width_cm * 10) !== placement.effectiveWidthMm || Math.round(item.height_cm * 10) !== placement.effectiveHeightMm ||
                (item.support_item_id ?? null) !== (original.get(item.item_id)?.support_item_id ?? null);
        }))
            return false;
    }
    return onboard.size === finalStep.placements.length && steps.at(-1)?.stop_id === stops.at(-1)?.id &&
        finalStep.placements.every(p => {
            const initial = onboard.get(p.packageId);
            return initial && initial.xMm === p.xMm && initial.yMm === p.yMm && initial.zMm === p.zMm &&
                initial.effectiveLengthMm === p.effectiveLengthMm && initial.effectiveWidthMm === p.effectiveWidthMm &&
                initial.effectiveHeightMm === p.effectiveHeightMm && initial.orientation === p.orientation;
        });
}
async function prepareActiveTripSuffixes(db, scope, user, from, mapbox, optimizerUrl, signal) {
    const running = await db.trip.findMany({
        where: { managingBranchId: scope, status: 'IN_PROGRESS', plannedEndTime: { gt: from },
            transferAssignments: { none: {} }, executionEvents: { some: { eventType: active_trip_stop_1.STOP_EN_ROUTE } } },
        select: { id: true, managingBranchId: true }, orderBy: { id: 'asc' },
    });
    const plans = [];
    let unavailableCount = 0;
    for (const row of running) {
        signal?.throwIfAborted();
        if (!row.managingBranchId || !(0, access_1.hasPermission)(user, 'trips.publish', row.managingBranchId))
            continue;
        const trip = await readTrip(db, row.id);
        const active = await (0, active_trip_stop_1.findActiveTripStop)(db, row.id);
        const anchor = trip?.stops.find(stop => stop.id === active?.id);
        const plan = trip?.LoadPlan[0];
        const geometry = plan?.geometrySnapshot;
        const anchorStep = plan?.steps.find(step => step.tasks.length > 0 && step.tasks.every(task => task.tripStopId === anchor?.id));
        const vehicleType = trip?.vehicle.vehicleTypeRecord;
        if (!trip?.managingBranch || !anchor || !anchor.plannedDepartureTime || anchor.plannedDepartureTime < from || !plan || !anchorStep ||
            plan.validationStatus !== 'VALID' || !vehicleType || !isRecord(geometry) ||
            trip.assignments.length !== 1 || trip.assignments[0].startStopId || trip.assignments[0].endStopId)
            continue;
        const stops = getSuffix(trip, anchor);
        if (!stops)
            continue;
        const originalDeliveries = findDeliverySteps(plan.steps, anchorStep, stops);
        const finalStep = originalDeliveries?.at(-1);
        if (!finalStep)
            continue;
        const { zones, sites, fingerprint } = await readLocationRules(db, row.managingBranchId, stops);
        const timezone = trip.managingBranch.timezone;
        const anchorRemaining = anchor.tasks.filter(task => (task.actualQuantity ?? 0) < task.plannedQuantity);
        if (!anchorRemaining.length || anchorRemaining.some(task => task.plannedQuantity !== 1 || (task.actualQuantity ?? 0) !== 0 ||
            task.allocation?.tripId !== trip.id || task.allocation.packageId !== task.packageId || task.allocation.releasedAt ||
            task.package?.status !== (task.action === client_1.TaskAction.LOAD ? client_1.PackageStatus.ALLOCATED : client_1.PackageStatus.LOADED)))
            continue;
        const loadingAtAnchor = new Set(anchorRemaining.filter(task => task.action === client_1.TaskAction.LOAD).map(task => task.packageId));
        const occupied = await db.allocation.findMany({
            where: { tripId: trip.id, releasedAt: null, package: { status: client_1.PackageStatus.LOADED } }, select: { packageId: true },
        });
        const expectedAfterAnchor = new Set([...occupied.map(record => record.packageId), ...loadingAtAnchor]);
        for (const task of anchorRemaining.filter(task => task.action === client_1.TaskAction.UNLOAD))
            expectedAfterAnchor.delete(task.packageId);
        if (expectedAfterAnchor.size !== anchorStep.placements.length || anchorStep.placements.some(p => !expectedAfterAnchor.has(p.packageId)))
            continue;
        const raw = placedItems(anchorStep.validationResult);
        const deliveries = stops.flatMap(stop => stop.tasks.map(task => task.packageId));
        if (new Set(deliveries).size !== deliveries.length || deliveries.some(id => !expectedAfterAnchor.has(id)))
            continue;
        const tasksByPackageId = new Map(trip.stops.flatMap(stop => stop.tasks.map(task => [task.packageId, task])));
        const onboard = anchorStep.placements.flatMap(p => {
            const task = tasksByPackageId.get(p.packageId);
            const item = task && toCargo(task);
            const pose = raw.get(p.packageId);
            if (!item || !pose)
                return [];
            return [{ item, retained: !deliveries.includes(p.packageId), x: p.xMm / 10, y: p.yMm / 10, z: p.zMm / 10,
                    placed_length_cm: p.effectiveLengthMm / 10, placed_width_cm: p.effectiveWidthMm / 10,
                    placed_height_cm: p.effectiveHeightMm / 10, support_item_id: pose.support_item_id ?? null }];
        });
        if (onboard.length !== expectedAfterAnchor.size || !onboard.length)
            continue;
        const coordinate = (stop) => [stop.longitude, stop.latitude];
        const locations = [anchor, ...stops].map(coordinate);
        const slots = stops.map((stop, i) => ((stop.plannedArrivalTime?.getTime() ?? 0) -
            ((i === 0 ? anchor : stops[i - 1]).plannedDepartureTime?.getTime() ?? Infinity)) / 1000);
        if (slots.some(seconds => !Number.isFinite(seconds) || seconds < 0))
            continue;
        const allowedSlots = stops.map(stop => {
            const curfews = (0, geo_utils_1.expandZoneCurfewsRelativeToEpoch)(zones, stop.latitude, stop.longitude, trip.plannedStartTime, (trip.plannedEndTime.getTime() - trip.plannedStartTime.getTime()) / 86_400_000, timezone);
            return stops.flatMap((slot, index) => {
                if (!allowedAtSlot(stop, slot, sites, vehicleType) || !slot.plannedArrivalTime || !slot.plannedDepartureTime)
                    return [];
                const arrival = (slot.plannedArrivalTime.getTime() - trip.plannedStartTime.getTime()) / 1000;
                const departure = (slot.plannedDepartureTime.getTime() - trip.plannedStartTime.getTime()) / 1000;
                return curfews.some(window => Number(vehicleType.payloadCapacityKg) > window.max_payload_kg &&
                    arrival < window.end_sec && (departure > arrival ? departure > window.start_sec : arrival >= window.start_sec)) ? [] : [index];
            });
        });
        if (allowedSlots.some((allowed, index) => !allowed.includes(index)))
            continue;
        try {
            const original = readWaypointGeometry(trip.routeGeometry && JSON.parse(trip.routeGeometry));
            if (!original)
                continue;
            const extra = original.waypoint_indices.length - trip.stops.length;
            const offset = extra > 0 ? 1 : 0;
            if (extra < 0 || extra > 2)
                continue;
            const firstIndex = trip.stops.indexOf(anchor) + offset;
            const lastIndex = trip.stops.indexOf(stops[stops.length - 1]) + offset;
            if (lastIndex >= original.waypoint_indices.length)
                continue;
            const matrix = await mapbox.getRoadMatrix(locations, { signal });
            const readableMatrix = (grid) => grid.map(line => line.map(value => Number.isFinite(value) && value >= 0 ? value : null));
            const { data } = await axios_1.default.post(`${optimizerUrl}/optimize-active-suffix`, {
                vehicle: { id: trip.vehicleId, plate_number: trip.vehicle.plateNumber, length_cm: vehicleType.lengthCm, width_cm: vehicleType.widthCm,
                    height_cm: vehicleType.heightCm, payload_limit_kg: Number(vehicleType.payloadCapacityKg), door_position: 'REAR' },
                stacking: geometry.demoStackingPolicy ?? (isRecord(geometry.spatialValidation) ? geometry.spatialValidation.demo_stacking ?? null : null),
                onboard,
                deliveries: stops.map((stop, index) => ({ id: stop.id, address: stop.address, package_ids: stop.tasks.map(task => task.packageId),
                    allowed_slots: allowedSlots[index] })),
                leg_slots_sec: slots, distance_m: readableMatrix(matrix.distancesMeters), duration_sec: readableMatrix(matrix.durationsSeconds),
            }, { timeout: 8000, signal });
            if (!Array.isArray(data?.steps) || !Number.isFinite(data.saved_distance_m))
                throw new Error('Invalid optimizer response');
            if (data.steps.length === 0 && data.saved_distance_m === 0)
                continue;
            if (!(data.saved_distance_m > 0 && data.saved_distance_m / 1000 <= trip.totalDistanceKm) ||
                !validateStepStates(data.steps, stops, anchorStep, finalStep, sites, vehicleType)) {
                throw new Error('Invalid active suffix');
            }
            let previousNode = 0;
            let computedSaving = 0;
            for (const [slot, step] of data.steps.entries()) {
                const target = stops.findIndex(stop => stop.id === step.stop_id) + 1;
                const drive = matrix.durationsSeconds[previousNode]?.[target];
                const oldDrive = matrix.durationsSeconds[slot]?.[slot + 1];
                const meters = matrix.distancesMeters[previousNode]?.[target];
                const oldMeters = matrix.distancesMeters[slot]?.[slot + 1];
                if (![drive, oldDrive, meters, oldMeters].every(x => Number.isFinite(x) && x >= 0) ||
                    !allowedSlots[target - 1].includes(slot) ||
                    ((previousNode !== slot || target !== slot + 1) && (Math.abs(slots[slot] - oldDrive) > 1 || drive > Math.min(slots[slot], oldDrive)))) {
                    throw new Error('Active suffix changes a protected time slot');
                }
                computedSaving += oldMeters - meters;
                previousNode = target;
            }
            if (Math.abs(computedSaving - data.saved_distance_m) > 0.01)
                throw new Error('Invalid active suffix road distance');
            const coordinatesByStop = new Map(stops.map(stop => [stop.id, coordinate(stop)]));
            const reordered = data.steps.flatMap(step => {
                const point = coordinatesByStop.get(step.stop_id);
                return point ? [point] : [];
            });
            const directions = await mapbox.getRoute([coordinate(anchor), ...reordered], { signal });
            const replacement = readWaypointGeometry(directions.geometry);
            const routeGeometry = replacement && replaceRouteBetweenWaypoints(original, replacement, firstIndex, lastIndex);
            if (!routeGeometry)
                throw new Error('Missing compatible route geometry');
            plans.push({ tripId: trip.id, tripNumber: trip.tripNumber, anchorId: anchor.id, anchorAddress: anchor.address,
                version: trip.version, completionVersion: trip.version + anchorRemaining.length, loadPlanId: plan.id,
                assignmentId: trip.assignments[0].id, assignmentVersion: trip.assignments[0].version,
                vehicleTypeUpdatedAt: vehicleType.updatedAt.toISOString(), zonesFingerprint: fingerprint, savedDistanceKm: data.saved_distance_m / 1000,
                routeGeometry: JSON.stringify(routeGeometry), steps: data.steps });
        }
        catch (error) {
            if (signal?.aborted)
                throw error;
            unavailableCount++;
        }
    }
    return { plans, unavailableCount };
}
async function approveActiveTripSuffix(tx, plan, scope, user, sourceJobId) {
    await tx.$queryRaw `SELECT id FROM trips WHERE id = ${plan.tripId} FOR UPDATE`;
    const trip = await tx.trip.findUnique({ where: { id: plan.tripId, managingBranchId: scope },
        select: { status: true, version: true, managingBranchId: true } });
    const anchor = await (0, active_trip_stop_1.findActiveTripStop)(tx, plan.tripId);
    if (!trip?.managingBranchId || !(0, access_1.hasPermission)(user, 'trips.publish', trip.managingBranchId)) {
        throw new common_1.ForbiddenException('Không có quyền thay đổi chuyến đang chạy ngoài phạm vi được cấp');
    }
    if (trip.status !== 'IN_PROGRESS' || trip.version !== plan.version || anchor?.id !== plan.anchorId)
        return false;
    await tx.executionEvent.create({ data: {
            tripId: plan.tripId, tripStopId: plan.anchorId, eventType: APPROVED, actorUserId: user.id,
            occurredAt: new Date(), commandId: `${sourceJobId}:${plan.tripId}:active-suffix`,
            payload: plan,
        } });
    return true;
}
async function activateApprovedTripSuffix(tx, tripId, anchorId, nextVersion, occurredAt, actorUserId) {
    const approved = await tx.executionEvent.findFirst({
        where: { tripId, tripStopId: anchorId, eventType: APPROVED },
        orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }], select: { id: true, payload: true },
    });
    if (!approved)
        return;
    const plan = approved.payload;
    const trip = await readTrip(tx, tripId);
    const anchor = trip?.stops.find(stop => stop.id === anchorId);
    const latest = trip?.LoadPlan[0];
    const anchorStep = latest?.steps.find(step => step.tasks.length > 0 && step.tasks.every(task => task.tripStopId === anchorId));
    const suffix = trip && anchor ? getSuffix(trip, anchor) : null;
    const originalDeliveries = latest && anchorStep && suffix ? findDeliverySteps(latest.steps, anchorStep, suffix) : null;
    const finalStep = originalDeliveries?.at(-1);
    const geometry = latest?.geometrySnapshot;
    const loaded = await tx.allocation.findMany({ where: { tripId, releasedAt: null, package: { status: client_1.PackageStatus.LOADED } }, select: { packageId: true } });
    const onboardIds = new Set(loaded.map(allocation => allocation.packageId));
    const assignment = trip?.assignments.find(item => item.id === plan.assignmentId);
    const locationRules = trip?.managingBranchId && suffix ? await readLocationRules(tx, trip.managingBranchId, suffix) : null;
    const valid = trip?.managingBranchId && anchor?.status === 'COMPLETED' && anchor.plannedDepartureTime && latest?.id === plan.loadPlanId &&
        occurredAt <= anchor.plannedDepartureTime && Date.now() <= anchor.plannedDepartureTime.getTime() &&
        nextVersion === plan.completionVersion && assignment?.version === plan.assignmentVersion &&
        trip.vehicle.vehicleTypeRecord.updatedAt.toISOString() === plan.vehicleTypeUpdatedAt &&
        suffix && originalDeliveries && finalStep && anchorStep && isRecord(geometry) && onboardIds.size === anchorStep.placements.length &&
        anchorStep.placements.every(p => onboardIds.has(p.packageId)) && locationRules?.fingerprint === plan.zonesFingerprint &&
        validateStepStates(plan.steps, suffix, anchorStep, finalStep, locationRules.sites, trip.vehicle.vehicleTypeRecord);
    if (!valid) {
        await tx.executionEvent.create({ data: { tripId, tripStopId: anchorId, eventType: 'ACTIVE_SUFFIX_SKIPPED',
                commandId: `${approved.id}:skip`, actorUserId, occurredAt, payload: { approvalId: approved.id } } });
        return;
    }
    const prefix = latest.steps.filter(step => step.stepNumber <= anchorStep.stepNumber);
    const laterSteps = latest.steps.filter(step => step.stepNumber > finalStep.stepNumber);
    const oldStepByStop = new Map(originalDeliveries.map(step => [step.tasks[0].tripStopId, step]));
    const approvedStates = plan.steps.map((step, index) => ({ ...step, step_index: anchorStep.stepNumber + index + 1 }));
    const previousSpatial = isRecord(geometry.spatialValidation) ? geometry.spatialValidation : {};
    const fullSpatial = { ...previousSpatial, step_states: [...prefix.map(step => step.validationResult), ...approvedStates,
            ...laterSteps.map(step => step.validationResult)] };
    const copyStep = (step) => ({
        stepNumber: step.stepNumber, operationType: step.operationType, stopTaskId: step.stopTaskId, packageId: step.packageId,
        validationResult: step.validationResult ?? client_1.Prisma.JsonNull, handlingPath: step.handlingPath ?? client_1.Prisma.JsonNull,
        tasks: { connect: step.tasks.map(task => ({ id: task.id })) },
        placements: { createMany: { data: step.placements.map(placementData) } },
    });
    const steps = prefix.map(copyStep);
    for (const state of approvedStates) {
        const onboard = new Set(state.placed_items.map(item => item.item_id));
        steps.push({ stepNumber: state.step_index,
            operationType: 'DELIVERY', tasks: { connect: oldStepByStop.get(state.stop_id)?.tasks.map(task => ({ id: task.id })) },
            validationResult: state, handlingPath: state.package_access_paths,
            placements: { createMany: { data: anchorStep.placements.filter(placement => onboard.has(placement.packageId)).map(placementData) } }, });
    }
    steps.push(...laterSteps.map(copyStep));
    await tx.loadPlan.create({ data: { tripId, revision: latest.revision + 1,
            initialStateSnapshot: latest.initialStateSnapshot ?? client_1.Prisma.JsonNull,
            geometrySnapshot: { ...geometry, spatialValidation: fullSpatial },
            validatorVersion: latest.validatorVersion, validationStatus: 'VALID',
            inputHash: (0, crypto_1.createHash)('sha256').update(JSON.stringify(fullSpatial)).digest('hex'), steps: { create: steps }, } });
    const sequenceOffset = Math.max(...trip.stops.map(stop => stop.sequence)) + 1;
    await tx.tripStop.updateMany({ where: { id: { in: suffix.map(stop => stop.id) } }, data: { sequence: { increment: sequenceOffset } } });
    const slotUpdates = approvedStates.map((step, index) => {
        const { sequence, plannedArrivalTime, plannedDepartureTime } = suffix[index];
        return client_1.Prisma.sql `(${step.stop_id}, ${sequence}::int, ${plannedArrivalTime}::timestamptz, ${plannedDepartureTime}::timestamptz)`;
    });
    await tx.$executeRaw(client_1.Prisma.sql `
    UPDATE trip_stops AS stop SET sequence = slot.sequence,
      "plannedArrivalTime" = slot.arrival, "plannedDepartureTime" = slot.departure
    FROM (VALUES ${client_1.Prisma.join(slotUpdates)}) AS slot(id, sequence, arrival, departure)
    WHERE stop.id = slot.id AND stop."tripId" = ${tripId}
  `);
    await tx.trip.update({ where: { id: tripId }, data: { routeGeometry: plan.routeGeometry, totalDistanceKm: { decrement: plan.savedDistanceKm } } });
    await tx.executionEvent.create({ data: { tripId, tripStopId: anchorId, eventType: 'ACTIVE_SUFFIX_ACTIVATED',
            commandId: `${approved.id}:activate`, actorUserId, occurredAt, payload: { approvalId: approved.id, version: nextVersion,
                previousRouteGeometry: trip.routeGeometry, previousLoadPlanId: latest.id,
                previousStops: suffix.map(stop => ({ id: stop.id, sequence: stop.sequence,
                    plannedArrivalTime: stop.plannedArrivalTime?.toISOString() ?? null, plannedDepartureTime: stop.plannedDepartureTime?.toISOString() ?? null })),
            } } });
    await tx.outboxEvent.create({ data: { eventId: (0, crypto_1.randomUUID)(), aggregateType: 'Trip', aggregateId: tripId,
            aggregateVersion: nextVersion, eventType: 'TRIP_PLAN_UPDATED', payload: { tripId, anchorId } } });
}
function placementData(placement) {
    const { packageId, xMm, yMm, zMm, orientation, effectiveLengthMm, effectiveWidthMm, effectiveHeightMm } = placement;
    return { packageId, xMm, yMm, zMm, orientation, effectiveLengthMm, effectiveWidthMm, effectiveHeightMm };
}
//# sourceMappingURL=active-trip-suffix.js.map