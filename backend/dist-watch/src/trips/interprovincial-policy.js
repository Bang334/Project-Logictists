"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_VN_2024_DRIVING_REST_POLICY = void 0;
exports.parseClockToSeconds = parseClockToSeconds;
exports.parseOperatingWindows = parseOperatingWindows;
exports.extractLocationConstraintFields = extractLocationConstraintFields;
exports.parseWorkPolicyToDrivingRest = parseWorkPolicyToDrivingRest;
exports.resolveVietnamDrivingRestPolicy = resolveVietnamDrivingRestPolicy;
exports.buildInterprovincialTollMatrix = buildInterprovincialTollMatrix;
exports.expectedWarehouseStopServiceSec = expectedWarehouseStopServiceSec;
exports.findMatchingWarehouseLocation = findMatchingWarehouseLocation;
exports.estimateAssignmentDrivingSeconds = estimateAssignmentDrivingSeconds;
exports.startOfWeekInTimeZone = startOfWeekInTimeZone;
exports.canDriverDriveVehicle = canDriverDriveVehicle;
exports.isDriverCompatibleWithVehicleSlot = isDriverCompatibleWithVehicleSlot;
const common_1 = require("@nestjs/common");
exports.DEFAULT_VN_2024_DRIVING_REST_POLICY = {
    policy_code: 'VN_TTATGTDB_2024',
    effective_from: '2025-01-01',
    jurisdiction: 'VN',
    enabled: true,
    max_continuous_driving_sec: 4 * 3600,
    short_rest_duration_sec: 15 * 60,
    max_daily_driving_sec: 10 * 3600,
    daily_rest_duration_sec: 8 * 3600,
    max_weekly_driving_sec: 48 * 3600,
    min_inter_trip_rest_sec: 0,
    overnight_allowance_vnd: 0,
    rest_allowance_during_service: true,
    night_rest_window_start_sec: 22 * 3600,
    night_rest_window_end_sec: 6 * 3600,
};
const CLOCK_REGEX = /^(\d{2}):(\d{2})$/;
const VALID_WAREHOUSE_ROLES = new Set(['HUB', 'WAREHOUSE', 'TRANSIT']);
function parseClockToSeconds(clock) {
    const match = CLOCK_REGEX.exec(clock.trim());
    if (!match)
        return null;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour === 24 && minute === 0)
        return 86_400;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59)
        return null;
    return hour * 3600 + minute * 60;
}
function parseOperatingWindows(raw) {
    if (!Array.isArray(raw))
        return [];
    const parsed = [];
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry))
            continue;
        const obj = entry;
        let startSec = null;
        let endSec = null;
        const rawStart = obj.start_sec ?? obj.startSec;
        const rawEnd = obj.end_sec ?? obj.endSec;
        if (typeof rawStart === 'number' &&
            Number.isFinite(rawStart) &&
            typeof rawEnd === 'number' &&
            Number.isFinite(rawEnd)) {
            startSec = Math.trunc(rawStart);
            endSec = Math.trunc(rawEnd);
        }
        else if (typeof obj.startTime === 'string' &&
            typeof obj.endTime === 'string') {
            startSec = parseClockToSeconds(obj.startTime);
            endSec = parseClockToSeconds(obj.endTime);
        }
        if (startSec !== null &&
            endSec !== null &&
            startSec >= 0 &&
            endSec <= 86_400 &&
            endSec > startSec) {
            parsed.push({ start_sec: startSec, end_sec: endSec });
        }
    }
    return parsed.sort((a, b) => a.start_sec - b.start_sec || a.end_sec - b.end_sec);
}
function extractLocationConstraintFields(location) {
    if (!location)
        return {};
    const payload = {};
    if (location.provinceCode) {
        payload.province_code = location.provinceCode.trim().toUpperCase();
    }
    if (location.provinceName) {
        payload.province_name = location.provinceName.trim();
    }
    if (location.warehouseRole &&
        VALID_WAREHOUSE_ROLES.has(String(location.warehouseRole).toUpperCase())) {
        payload.warehouse_role = String(location.warehouseRole).toUpperCase();
    }
    if (typeof location.dockingTimeSec === 'number' && location.dockingTimeSec > 0) {
        payload.docking_time_sec = Math.trunc(location.dockingTimeSec);
    }
    if (typeof location.maxVehiclePayloadKg === 'number' &&
        location.maxVehiclePayloadKg > 0) {
        payload.max_vehicle_payload_kg = location.maxVehiclePayloadKg;
    }
    if (typeof location.maxVehicleLengthCm === 'number' &&
        location.maxVehicleLengthCm > 0) {
        payload.max_vehicle_length_cm = location.maxVehicleLengthCm;
    }
    if (typeof location.hasForklift === 'boolean') {
        payload.has_forklift = location.hasForklift;
    }
    if (location.capabilities &&
        typeof location.capabilities === 'object' &&
        !Array.isArray(location.capabilities)) {
        const caps = location.capabilities;
        const rawAllowsHazmat = caps.allowsHazmat ?? caps.allows_hazmat;
        if (typeof rawAllowsHazmat === 'boolean') {
            payload.allows_hazmat = rawAllowsHazmat;
        }
    }
    const operatingWindows = parseOperatingWindows(location.operatingWindows);
    if (operatingWindows.length > 0) {
        payload.operating_windows = operatingWindows;
    }
    if (location.transferReceivingProfile &&
        typeof location.transferReceivingProfile === 'object' &&
        !Array.isArray(location.transferReceivingProfile)) {
        const prof = location.transferReceivingProfile;
        const opensSec = typeof prof.opensAt === 'string' ? parseClockToSeconds(prof.opensAt) : null;
        const closesSec = typeof prof.closesAt === 'string' ? parseClockToSeconds(prof.closesAt) : null;
        const handlingMins = typeof prof.handlingMinutes === 'number' && Number.isFinite(prof.handlingMinutes)
            ? Math.max(0, Math.trunc(prof.handlingMinutes))
            : null;
        const feeVnd = typeof prof.feeVndPerHandoff === 'number' && Number.isFinite(prof.feeVndPerHandoff)
            ? Math.max(0, Math.trunc(prof.feeVndPerHandoff))
            : 0;
        if (opensSec !== null &&
            closesSec !== null &&
            closesSec > opensSec &&
            handlingMins !== null) {
            payload.transfer_receiving_profile = {
                opens_at_sec: opensSec,
                closes_at_sec: closesSec,
                handling_seconds: handlingMins * 60,
                fee_vnd_per_handoff: feeVnd,
            };
            if (!payload.operating_windows) {
                payload.operating_windows = [{ start_sec: opensSec, end_sec: closesSec }];
            }
        }
    }
    if (typeof location.handlingSecPerTon === 'number' &&
        location.handlingSecPerTon > 0) {
        payload.handling_sec_per_ton = Math.trunc(location.handlingSecPerTon);
    }
    if (typeof location.handlingSecPerPackage === 'number' &&
        location.handlingSecPerPackage > 0) {
        payload.handling_sec_per_package = Math.trunc(location.handlingSecPerPackage);
    }
    return payload;
}
function parseWorkPolicyToDrivingRest(policy) {
    if (!policy || !policy.limits || typeof policy.limits !== 'object' || Array.isArray(policy.limits)) {
        return null;
    }
    const raw = policy.limits;
    const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : true;
    const readInt = (keys, fallback, min) => {
        for (const key of keys) {
            const value = raw[key];
            if (typeof value === 'number' && Number.isInteger(value) && value >= min) {
                return value;
            }
        }
        return fallback;
    };
    const maxContinuous = readInt(['maxContinuousDrivingSec', 'max_continuous_driving_sec'], 4 * 3600, 1);
    const shortRest = readInt(['shortRestDurationSec', 'short_rest_duration_sec'], 15 * 60, 0);
    const maxDaily = readInt(['maxDailyDrivingSec', 'max_daily_driving_sec'], 10 * 3600, 1);
    const dailyRest = readInt(['dailyRestDurationSec', 'daily_rest_duration_sec'], 8 * 3600, 0);
    const rawWeekly = raw.maxWeeklyDrivingSec ?? raw.max_weekly_driving_sec;
    const maxWeekly = rawWeekly === null
        ? undefined
        : typeof rawWeekly === 'number' && Number.isInteger(rawWeekly) && rawWeekly > 0
            ? rawWeekly
            : 48 * 3600;
    const minInterTripRest = readInt(['minInterTripRestSec', 'min_inter_trip_rest_sec'], 0, 0);
    const overnightAllowance = readInt(['overnightAllowanceVnd', 'overnight_allowance_vnd'], 0, 0);
    const restDuringService = typeof (raw.restAllowanceDuringService ?? raw.rest_allowance_during_service) ===
        'boolean'
        ? Boolean(raw.restAllowanceDuringService ?? raw.rest_allowance_during_service)
        : true;
    const rawNightStart = raw.nightRestWindowStartSec ?? raw.night_rest_window_start_sec;
    const rawNightEnd = raw.nightRestWindowEndSec ?? raw.night_rest_window_end_sec;
    const disableNightWindow = rawNightStart === null && rawNightEnd === null;
    const nightWindowStart = disableNightWindow
        ? null
        : typeof rawNightStart === 'number' &&
            Number.isInteger(rawNightStart) &&
            rawNightStart >= 0 &&
            rawNightStart < 86_400
            ? rawNightStart
            : 22 * 3600;
    const nightWindowEnd = disableNightWindow
        ? null
        : typeof rawNightEnd === 'number' &&
            Number.isInteger(rawNightEnd) &&
            rawNightEnd >= 0 &&
            rawNightEnd < 86_400
            ? rawNightEnd
            : 6 * 3600;
    if (maxDaily < maxContinuous) {
        throw new common_1.BadRequestException(`WorkPolicy ${policy.code} không hợp lệ: maxDailyDrivingSec phải >= maxContinuousDrivingSec`);
    }
    if (maxWeekly !== undefined && maxWeekly < maxDaily) {
        throw new common_1.BadRequestException(`WorkPolicy ${policy.code} không hợp lệ: maxWeeklyDrivingSec phải >= maxDailyDrivingSec`);
    }
    return {
        policy_code: policy.code,
        effective_from: policy.effectiveFrom.toISOString().slice(0, 10),
        jurisdiction: policy.jurisdiction || 'VN',
        enabled,
        max_continuous_driving_sec: maxContinuous,
        short_rest_duration_sec: shortRest,
        max_daily_driving_sec: maxDaily,
        daily_rest_duration_sec: dailyRest,
        ...(maxWeekly !== undefined ? { max_weekly_driving_sec: maxWeekly } : {}),
        min_inter_trip_rest_sec: minInterTripRest,
        overnight_allowance_vnd: overnightAllowance,
        rest_allowance_during_service: restDuringService,
        night_rest_window_start_sec: nightWindowStart,
        night_rest_window_end_sec: nightWindowEnd,
    };
}
function resolveVietnamDrivingRestPolicy(policies, at) {
    const day = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(at);
    const active = policies.find(policy => policy.effectiveFrom.toISOString().slice(0, 10) <= day &&
        (!policy.effectiveTo || policy.effectiveTo.toISOString().slice(0, 10) >= day));
    return parseWorkPolicyToDrivingRest(active) ?? exports.DEFAULT_VN_2024_DRIVING_REST_POLICY;
}
function buildInterprovincialTollMatrix(nodeProvinceCodes, distanceMatrixMeters, corridors) {
    const normalizedProvinces = nodeProvinceCodes.map((code) => code ? code.trim().toUpperCase() : null);
    const distinctProvinces = new Set(normalizedProvinces.filter((code) => Boolean(code)));
    if (distinctProvinces.size < 2) {
        return undefined;
    }
    const corridorLookup = new Map();
    for (const row of corridors) {
        if (row.active === false)
            continue;
        const from = row.fromProvinceCode.trim().toUpperCase();
        const to = row.toProvinceCode.trim().toUpperCase();
        if (!from || !to)
            continue;
        corridorLookup.set(`${from}->${to}`, Math.max(0, Math.round(row.baseTollVnd)));
    }
    const size = normalizedProvinces.length;
    return Array.from({ length: size }, (_, i) => Array.from({ length: size }, (__, j) => {
        if (i === j)
            return 0;
        const from = normalizedProvinces[i];
        const to = normalizedProvinces[j];
        if (!from || !to || from === to)
            return 0;
        const direct = corridorLookup.get(`${from}->${to}`);
        if (direct !== undefined)
            return direct;
        const reverse = corridorLookup.get(`${to}->${from}`);
        if (reverse !== undefined)
            return reverse;
        const distMeters = distanceMatrixMeters[i]?.[j] ?? 0;
        if (!Number.isFinite(distMeters) || distMeters <= 20_000)
            return 0;
        return Math.round(((distMeters / 1000) - 20) * 1000);
    }));
}
function expectedWarehouseStopServiceSec(params) {
    const { baseServiceSec, location, previousLocationKey, totalWeightKg, packageCount } = params;
    if (!location) {
        return { expectedSec: baseServiceSec, locationKey: null };
    }
    const perTon = Math.max(0, location.handlingSecPerTon ?? 0);
    const perPkg = Math.max(0, location.handlingSecPerPackage ?? 0);
    const dynamicHandling = perTon > 0 || perPkg > 0
        ? Math.max(0, Math.round(perTon * (totalWeightKg / 1000)) + perPkg * packageCount)
        : 0;
    const docking = Math.max(0, location.dockingTimeSec ?? 0);
    const locationKey = location.id;
    const includeDocking = docking > 0 && Boolean(locationKey) && locationKey !== previousLocationKey;
    return {
        expectedSec: baseServiceSec + dynamicHandling + (includeDocking ? docking : 0),
        locationKey,
    };
}
function findMatchingWarehouseLocation(latitude, longitude, locations) {
    for (const loc of locations) {
        if (Math.abs(loc.latitude - latitude) <= 0.0002 &&
            Math.abs(loc.longitude - longitude) <= 0.0002) {
            return loc;
        }
    }
    return null;
}
function estimateAssignmentDrivingSeconds(assignment, fromMs, toMs) {
    const start = Math.max(fromMs, assignment.startTime.getTime());
    const end = Math.min(toMs, assignment.endTime.getTime());
    if (end <= start)
        return 0;
    const dwell = (assignment.trip?.stops ?? []).flatMap(stop => {
        if (!stop.actualArrivalTime || !stop.actualDepartureTime)
            return [];
        const arrived = Math.max(start, stop.actualArrivalTime.getTime());
        const departed = Math.min(end, stop.actualDepartureTime.getTime());
        return arrived < departed ? [{ arrived, departed }] : [];
    }).sort((a, b) => a.arrived - b.arrived);
    let drivingMs = end - start;
    let coveredUntil = start;
    for (const stop of dwell) {
        drivingMs -= Math.max(0, stop.departed - Math.max(coveredUntil, stop.arrived));
        coveredUntil = Math.max(coveredUntil, stop.departed);
    }
    return Math.ceil(drivingMs / 1000);
}
function startOfWeekInTimeZone(epoch, timeZone = 'Asia/Ho_Chi_Minh') {
    try {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hourCycle: 'h23',
        }).formatToParts(epoch);
        const get = (type) => Number(parts.find((part) => part.type === type)?.value ?? 0);
        const localUtcMs = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
        const tzOffsetMs = localUtcMs - epoch.getTime();
        const localDate = new Date(localUtcMs);
        const mondayDeltaDays = (localDate.getUTCDay() + 6) % 7;
        const localMondayMidnightMs = Date.UTC(localDate.getUTCFullYear(), localDate.getUTCMonth(), localDate.getUTCDate() - mondayDeltaDays, 0, 0, 0);
        return new Date(localMondayMidnightMs - tzOffsetMs);
    }
    catch {
        const mondayDeltaDays = (epoch.getUTCDay() + 6) % 7;
        return new Date(Date.UTC(epoch.getUTCFullYear(), epoch.getUTCMonth(), epoch.getUTCDate() - mondayDeltaDays, 0, 0, 0));
    }
}
function canDriverDriveVehicle(licenseClass, payloadLimitKg, vehicleType = '') {
    const lic = (licenseClass || 'C').trim().toUpperCase();
    const normalizedType = vehicleType.toLowerCase();
    if (['container', 'đầu kéo', 'sơ mi', 'rơ moóc'].some((kw) => normalizedType.includes(kw))) {
        return lic === 'FC' || lic === 'CE';
    }
    if (lic === 'FC' || lic === 'CE' || lic === 'C') {
        return true;
    }
    if (lic === 'B2') {
        return payloadLimitKg <= 3500;
    }
    return false;
}
function isDriverCompatibleWithVehicleSlot(params) {
    const { driver, vehicle } = params;
    if (vehicle.crew_branch_id && vehicle.crew_branch_id !== driver.crew_branch_id) {
        return false;
    }
    if (!canDriverDriveVehicle(driver.license_class, vehicle.payload_limit_kg, vehicle.vehicle_type || vehicle.model || '')) {
        return false;
    }
    const vLocId = vehicle.depot.warehouse_location_id ||
        vehicle.depot.source_location_id ||
        vehicle.depot.id;
    const vProv = vehicle.depot.province_code;
    const dLocId = driver.home_location_id;
    const dProv = driver.home_province_code;
    if (driver.strict_home_location && dLocId) {
        return dLocId === vLocId;
    }
    if (dProv && vProv) {
        return dProv === vProv;
    }
    if (dLocId && !dProv) {
        return dLocId === vLocId;
    }
    return true;
}
//# sourceMappingURL=interprovincial-policy.js.map