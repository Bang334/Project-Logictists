"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.packageTotals = packageTotals;
exports.serializePackageTotals = serializePackageTotals;
const common_1 = require("@nestjs/common");
function packageTotals(packages) {
    let weightG = 0n;
    let volumeMm3 = 0n;
    for (const [index, item] of packages.entries()) {
        if (![item.lengthMm, item.widthMm, item.heightMm].every(value => Number.isSafeInteger(value) && value > 0)
            || item.weightG <= 0n) {
            throw new common_1.BadRequestException({ code: 'INVALID_PACKAGE_MEASUREMENTS', message: 'Số đo kiện phải là số nguyên dương theo mm/gram', field: `packages.${index}` });
        }
        weightG += item.weightG;
        volumeMm3 += BigInt(item.lengthMm) * BigInt(item.widthMm) * BigInt(item.heightMm);
    }
    return { totalPackages: packages.length, weightG, volumeMm3 };
}
function serializePackageTotals(packages) {
    const totals = packageTotals(packages);
    return {
        totalPackages: totals.totalPackages,
        totalWeightG: totals.weightG.toString(),
        totalVolumeMm3: totals.volumeMm3.toString(),
    };
}
//# sourceMappingURL=package-measurements.js.map