"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.vehicleCapabilities = vehicleCapabilities;
exports.vehicleTypeAllowsHazmat = vehicleTypeAllowsHazmat;
exports.flattenVehicleType = flattenVehicleType;
function vehicleCapabilities(vehicle) {
    return vehicle.vehicleTypeRecord;
}
function vehicleTypeAllowsHazmat(type) {
    if ((type.temperatureMode ?? '').toUpperCase() === 'HAZMAT') {
        return true;
    }
    const raw = type.handlingCapabilities;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return false;
    }
    const record = raw;
    if (record.allowsHazmat === true || record.allows_hazmat === true) {
        return true;
    }
    return Array.isArray(record.modes) && record.modes.includes('HAZMAT');
}
function flattenVehicleType(vehicle) {
    const type = vehicle.vehicleTypeRecord;
    return {
        ...vehicle,
        vehicleType: type.name,
        payloadCapacityKg: type.payloadCapacityKg,
        volumeCapacityM3: type.volumeCapacityM3,
        lengthCm: type.lengthCm,
        widthCm: type.widthCm,
        heightCm: type.heightCm,
        fuelConsumptionLitersPer100Km: type.fuelConsumptionLitersPer100Km,
        loadFuelSurchargePercentAtFullPayload: type.loadFuelSurchargePercentAtFullPayload,
        fixedOperatingCostPerTrip: type.fixedOperatingCostPerTrip,
        temperatureMode: type.temperatureMode ?? 'DRY',
        hasTailLift: type.hasTailLift ?? false,
        tollFactor: type.tollFactor ?? 1.0,
    };
}
//# sourceMappingURL=vehicle-capabilities.js.map