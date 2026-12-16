"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.readDemoStackingPolicy = readDemoStackingPolicy;
exports.matchesDemoStackingPolicy = matchesDemoStackingPolicy;
exports.assertDemoStackSupports = assertDemoStackSupports;
const common_1 = require("@nestjs/common");
function readDemoStackingPolicy(config) {
    const tiers = config.TMS_DEMO_STACK_MAX_TIERS;
    const clearance = config.TMS_DEMO_STACK_CLEARANCE_MM;
    const ownerMode = config.TMS_DEMO_STACK_OWNER_MODE ?? 'SAME_CUSTOMER';
    const maxTopLoadPercentRaw = config.TMS_DEMO_STACK_MAX_TOP_LOAD_PERCENT ?? '30';
    if (tiers === undefined && clearance === undefined)
        return undefined;
    if (config.NODE_ENV === 'production' || typeof tiers !== 'string' || !/^(?:[2-9]|1[0-9]|20)$/.test(tiers) ||
        typeof clearance !== 'string' || !/^[1-9][0-9]{0,8}$/.test(clearance) ||
        (ownerMode !== 'SAME_CUSTOMER' && ownerMode !== 'ANY_CUSTOMER') ||
        typeof maxTopLoadPercentRaw !== 'string' || !/^(?:[1-9]|[1-9][0-9]|100)$/.test(maxTopLoadPercentRaw)) {
        throw new Error('Xếp chồng demo cần số tầng (2–20), khoảng hở (> 0), tỷ lệ đè (1–100%) và chế độ SAME_CUSTOMER hoặc ANY_CUSTOMER, ở môi trường ngoài production');
    }
    return {
        max_tiers: Number(tiers),
        lift_clearance_cm: Number(clearance) / 10,
        owner_mode: ownerMode,
        max_top_load_percent: Number(maxTopLoadPercentRaw),
    };
}
function matchesDemoStackingPolicy(current, saved) {
    return !!current && !!saved && typeof saved === 'object' &&
        'max_tiers' in saved && saved.max_tiers === current.max_tiers &&
        'lift_clearance_cm' in saved && saved.lift_clearance_cm === current.lift_clearance_cm &&
        ('owner_mode' in saved ? saved.owner_mode : 'SAME_CUSTOMER') === current.owner_mode &&
        ('max_top_load_percent' in saved && saved.max_top_load_percent != null ? saved.max_top_load_percent : 30) ===
            (current.max_top_load_percent ?? 30);
}
function assertDemoStackSupports(placements, packageByCargoId, customerByPackageId, heightMm, policy) {
    const elevated = placements.filter(item => (item.z ?? 0) !== 0 || item.support_item_id != null);
    if (!elevated.length)
        return;
    const reject = () => { throw new common_1.ConflictException('Quan hệ đỡ, tầng hoặc tải phía trên của kiện không hợp lệ'); };
    if (!policy)
        return reject();
    const byId = new Map(placements.map(placement => [placement.item_id, placement]));
    if (byId.size !== placements.length)
        return reject();
    const above = new Map();
    const mm = (value) => Math.round(value * 10);
    for (let i = 0; i < placements.length; i++) {
        const a = placements[i];
        const ax0 = mm(a.x);
        const ay0 = mm(a.y);
        const az0 = mm(a.z ?? 0);
        const ax1 = ax0 + mm(a.length_cm);
        const ay1 = ay0 + mm(a.width_cm);
        const az1 = az0 + mm(a.height_cm);
        for (let j = i + 1; j < placements.length; j++) {
            const b = placements[j];
            const bx0 = mm(b.x);
            const by0 = mm(b.y);
            const bz0 = mm(b.z ?? 0);
            const bx1 = bx0 + mm(b.length_cm);
            const by1 = by0 + mm(b.width_cm);
            const bz1 = bz0 + mm(b.height_cm);
            if (ax0 < bx1 && ax1 > bx0 && ay0 < by1 && ay1 > by0 && az0 < bz1 && az1 > bz0) {
                return reject();
            }
        }
    }
    for (const item of elevated) {
        const physical = packageByCargoId.get(item.item_id);
        if (!physical?.allowUpperTier || physical.cargoKind !== 'STANDARD' || (item.z ?? 0) <= 0 ||
            mm((item.z ?? 0) + item.height_cm + policy.lift_clearance_cm) > heightMm ||
            !item.support_item_id)
            return reject();
        let layer = item;
        let tier = 1;
        while (layer.support_item_id) {
            const base = byId.get(layer.support_item_id);
            const support = packageByCargoId.get(layer.support_item_id);
            if (!base || !support || ++tier > policy.max_tiers ||
                !customerByPackageId.has(physical.id) || !customerByPackageId.has(support.id) ||
                (policy.owner_mode === 'SAME_CUSTOMER' && customerByPackageId.get(physical.id) !== customerByPackageId.get(support.id)) ||
                support.cargoKind !== 'STANDARD' || support.noTopLoadRequested || support.maxTopLoadG == null ||
                mm(layer.x) < mm(base.x) || mm(layer.y) < mm(base.y) ||
                mm(layer.x) + mm(layer.length_cm) > mm(base.x) + mm(base.length_cm) ||
                mm(layer.y) + mm(layer.width_cm) > mm(base.y) + mm(base.width_cm) ||
                mm(layer.z ?? 0) !== mm((base.z ?? 0) + base.height_cm))
                return reject();
            const total = (above.get(base.item_id) ?? 0n) + physical.weightG;
            const maxTopLoadPercent = BigInt(policy.max_top_load_percent ?? 30);
            if (total * 100n > support.weightG * maxTopLoadPercent || total > BigInt(support.maxTopLoadG))
                return reject();
            above.set(base.item_id, total);
            layer = base;
        }
        if (mm(layer.z ?? 0) !== 0)
            return reject();
    }
}
//# sourceMappingURL=demo-stacking.js.map