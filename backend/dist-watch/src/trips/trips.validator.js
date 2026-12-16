"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TripsValidator = void 0;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const package_measurements_1 = require("../orders/package-measurements");
const order_contract_1 = require("../orders/order-contract");
class TripsValidator {
    static validatePickupBeforeDelivery(orderedStops) {
        const pickupIndices = new Map();
        const deliveryIndices = new Map();
        orderedStops.forEach((stop, index) => {
            const orderId = stop.orderStop.orderId;
            if (stop.orderStop.type === client_1.StopType.PICKUP) {
                pickupIndices.set(orderId, index);
            }
            else if (stop.orderStop.type === client_1.StopType.DELIVERY) {
                deliveryIndices.set(orderId, index);
            }
        });
        for (const [orderId, deliveryIndex] of deliveryIndices.entries()) {
            const pickupIndex = pickupIndices.get(orderId);
            if (pickupIndex === undefined) {
                throw new common_1.BadRequestException(`Vi phạm BR03: Đơn hàng [${orderId}] có điểm giao nhưng thiếu điểm lấy hàng trong chuyến đi!`);
            }
            if (pickupIndex >= deliveryIndex) {
                throw new common_1.BadRequestException(`Vi phạm BR03: Điểm lấy hàng (thứ tự ${pickupIndex + 1}) không được diễn ra sau điểm giao hàng (thứ tự ${deliveryIndex + 1}) cho đơn hàng [${orderId}]!`);
            }
        }
    }
    static calculateAndValidateLoad(vehicle, orderedStops) {
        const loadProfile = [];
        let currentWeightG = 0n;
        let currentVolumeMm3 = 0n;
        let maxWeight = 0;
        let maxVolume = 0;
        const errors = [];
        const capacity = vehicle.vehicleTypeRecord;
        orderedStops.forEach((stop, index) => {
            const manifest = { ...stop.order, packageDataStatus: stop.order.packageDataStatus ?? 'LEGACY_REVIEW', items: stop.order.items.map(item => ({ ...item, packages: item.packages ?? [] })) };
            const canonical = stop.order.packageDataStatus === 'COMPLETE';
            if (canonical)
                (0, order_contract_1.assertPackageManifest)(manifest);
            const allCanonicalPackages = manifest.items.flatMap((item) => item.packages);
            const activeCanonicalPackages = allCanonicalPackages.filter((pkg) => pkg.status === 'READY' || pkg.status === 'ALLOCATED');
            const totals = canonical
                ? (0, package_measurements_1.packageTotals)(activeCanonicalPackages.length > 0
                    ? activeCanonicalPackages
                    : allCanonicalPackages)
                : {
                    weightG: BigInt(Math.round(stop.order.items.reduce((sum, item) => sum + item.weightKg, 0) * 1000)),
                    volumeMm3: BigInt(Math.round(stop.order.items.reduce((sum, item) => sum + item.volumeM3, 0) * 1e9)),
                };
            const isPickup = stop.orderStop.type === client_1.StopType.PICKUP;
            const sign = isPickup ? 1n : -1n;
            currentWeightG += sign * totals.weightG;
            currentVolumeMm3 += sign * totals.volumeMm3;
            const deltaWeight = Number(sign * totals.weightG) / 1000;
            const deltaVolume = Number(sign * totals.volumeMm3) / 1e9;
            const currentWeight = Number(currentWeightG) / 1000;
            const currentVolume = Number(currentVolumeMm3) / 1e9;
            if (currentWeight > maxWeight)
                maxWeight = currentWeight;
            if (currentVolume > maxVolume)
                maxVolume = currentVolume;
            const weightUtilization = Math.round((currentWeight / capacity.payloadCapacityKg) * 1000) / 10;
            const volumeUtilization = Math.round((currentVolume / capacity.volumeCapacityM3) * 1000) / 10;
            if (currentWeightG > BigInt(Math.round(capacity.payloadCapacityKg * 1000))) {
                errors.push(`Vi phạm tải trọng tại Điểm ${index + 1} (${stop.orderStop.address}): Tải trên xe đạt ${currentWeight} kg, vượt quá tải trọng cho phép của xe ${vehicle.plateNumber} (${capacity.payloadCapacityKg} kg)!`);
            }
            if (currentVolumeMm3 > BigInt(Math.round(capacity.volumeCapacityM3 * 1e9))) {
                errors.push(`Vi phạm thể tích tại Điểm ${index + 1} (${stop.orderStop.address}): Thể tích hàng ${currentVolume} m³, vượt quá dung tích thùng xe ${vehicle.plateNumber} (${capacity.volumeCapacityM3} m³)!`);
            }
            loadProfile.push({
                stopIndex: index + 1,
                stopAddress: stop.orderStop.address,
                stopType: stop.orderStop.type,
                action: isPickup ? "LOAD" : "UNLOAD",
                deltaWeightKg: deltaWeight,
                deltaVolumeM3: deltaVolume,
                currentWeightKg: currentWeight,
                currentVolumeM3: currentVolume,
                weightUtilizationPercent: weightUtilization,
                volumeUtilizationPercent: volumeUtilization,
            });
        });
        if (errors.length > 0) {
            throw new common_1.BadRequestException(errors.join(" | "));
        }
        return {
            isValid: true,
            loadProfile,
            maxWeightKg: maxWeight,
            maxVolumeM3: maxVolume,
            errors: [],
        };
    }
}
exports.TripsValidator = TripsValidator;
//# sourceMappingURL=trips.validator.js.map