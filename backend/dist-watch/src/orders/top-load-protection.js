"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TOP_LOAD_PROTECTION_CHARGE = void 0;
exports.readTopLoadProtectionFee = readTopLoadProtectionFee;
exports.hasOptionalTopLoadProtection = hasOptionalTopLoadProtection;
exports.TOP_LOAD_PROTECTION_CHARGE = 'TOP_LOAD_PROTECTION';
function readTopLoadProtectionFee(config) {
    const value = config.TMS_TOP_LOAD_PROTECTION_FEE_VND;
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string' || !/^[1-9][0-9]{0,8}$/.test(value)) {
        throw new Error('TMS_TOP_LOAD_PROTECTION_FEE_VND phải là số VND nguyên dương');
    }
    return Number(value);
}
function hasOptionalTopLoadProtection(items) {
    return items.some(item => item.packages.some(pkg => pkg.cargoKind === 'STANDARD' && pkg.noTopLoadRequested === true && pkg.maxTopLoadG != null));
}
//# sourceMappingURL=top-load-protection.js.map