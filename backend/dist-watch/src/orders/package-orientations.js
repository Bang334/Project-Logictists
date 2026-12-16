"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseAllowedOrientationsInput = parseAllowedOrientationsInput;
exports.normalizeAllowedOrientations = normalizeAllowedOrientations;
exports.isFloorRotationLocked = isFloorRotationLocked;
const VALID_FLOOR_ORIENTATIONS = new Set(['LWH', 'WLH']);
function parseAllowedOrientationsInput(input) {
    if (input === undefined || input === null) {
        return null;
    }
    if (!Array.isArray(input)) {
        throw new Error('allowedOrientations phải là mảng gồm LWH/WLH hoặc null');
    }
    if (input.length === 0) {
        throw new Error('allowedOrientations không được rỗng; dùng null nếu cho phép xoay');
    }
    const normalized = [];
    let sawDefault = false;
    for (const raw of input) {
        if (typeof raw !== 'string') {
            throw new Error('Phần tử trong allowedOrientations phải là chuỗi');
        }
        const token = raw.trim().toUpperCase();
        if (token === 'DEFAULT') {
            sawDefault = true;
            continue;
        }
        if (!VALID_FLOOR_ORIENTATIONS.has(token)) {
            throw new Error(`Hướng đặt hàng không hợp lệ: ${raw}. Chỉ chấp nhận LWH hoặc WLH`);
        }
        const orientation = token;
        if (!normalized.includes(orientation)) {
            normalized.push(orientation);
        }
    }
    if (normalized.length === 0) {
        return sawDefault ? null : null;
    }
    return normalized;
}
function normalizeAllowedOrientations(value) {
    if (!Array.isArray(value)) {
        return null;
    }
    const normalized = [];
    for (const raw of value) {
        if (typeof raw !== 'string')
            continue;
        const token = raw.trim().toUpperCase();
        if (token === 'LWH' || token === 'WLH') {
            if (!normalized.includes(token)) {
                normalized.push(token);
            }
        }
    }
    return normalized.length > 0 ? normalized : null;
}
function isFloorRotationLocked(value) {
    const normalized = normalizeAllowedOrientations(value);
    return (normalized !== null &&
        normalized.includes('LWH') &&
        !normalized.includes('WLH'));
}
//# sourceMappingURL=package-orientations.js.map