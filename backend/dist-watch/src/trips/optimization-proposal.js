"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.assertOptimizationProposal = assertOptimizationProposal;
exports.signOptimizationProposal = signOptimizationProposal;
exports.verifyOptimizationProposalSignature = verifyOptimizationProposalSignature;
const crypto_1 = require("crypto");
const optimizer_contract_1 = require("./optimizer-contract");
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isValidDateString(value) {
    return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}
function assertVersionRows(value, kind) {
    if (!Array.isArray(value)) {
        throw new Error(`Proposal thiếu resources.${kind}`);
    }
    for (const row of value) {
        if (!isRecord(row) || typeof row.id !== 'string' || row.id.length === 0) {
            throw new Error(`Proposal có resources.${kind} không hợp lệ`);
        }
        if (kind === 'orders') {
            if (!Number.isInteger(row.version) || Number(row.version) < 1) {
                throw new Error('Proposal có version đơn hàng không hợp lệ');
            }
        }
        else if (!isValidDateString(row.updatedAt)) {
            throw new Error(`Proposal có updatedAt của ${kind} không hợp lệ`);
        }
        else if (kind === 'vehicles' &&
            !isValidDateString(row.vehicleTypeUpdatedAt)) {
            throw new Error('Proposal có vehicleTypeUpdatedAt không hợp lệ');
        }
    }
}
function assertOptimizationProposal(value) {
    if (!isRecord(value))
        throw new Error('Proposal phải là object');
    if (typeof value.branchId !== 'string' || value.branchId.length === 0) {
        throw new Error('Proposal thiếu branchId');
    }
    if (value.companyWide !== undefined && typeof value.companyWide !== 'boolean')
        throw new Error('Invalid companyWide');
    if (!isValidDateString(value.planningEpochIso)) {
        throw new Error('Proposal thiếu planningEpochIso hợp lệ');
    }
    if (!isValidDateString(value.expiresAt)) {
        throw new Error('Proposal thiếu expiresAt hợp lệ');
    }
    if (value.scheduleMode !== undefined &&
        typeof value.scheduleMode !== 'string') {
        throw new Error('Proposal có scheduleMode không hợp lệ');
    }
    if (!isRecord(value.resources)) {
        throw new Error('Proposal thiếu resources');
    }
    assertVersionRows(value.resources.orders, 'orders');
    assertVersionRows(value.resources.vehicles, 'vehicles');
    assertVersionRows(value.resources.drivers, 'drivers');
    if (value.replacementTrips !== undefined) {
        assertVersionRows(value.replacementTrips, 'orders');
    }
    if (value.activeTripSuffixes !== undefined && (!Array.isArray(value.activeTripSuffixes) ||
        value.activeTripSuffixes.some(plan => !isRecord(plan) || typeof plan.tripId !== 'string' ||
            typeof plan.anchorId !== 'string' || !Number.isInteger(plan.version) || !Array.isArray(plan.steps)))) {
        throw new Error('Proposal có phương án chuyến đang chạy không hợp lệ');
    }
    (0, optimizer_contract_1.assertFleetOptimizationResult)(value.result);
}
function canonicalize(value) {
    if (value === null)
        return 'null';
    if (typeof value === 'string' || typeof value === 'boolean') {
        return JSON.stringify(value);
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value))
            throw new Error('Không thể ký số không hữu hạn');
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalize(item)).join(',')}]`;
    }
    if (isRecord(value)) {
        const entries = Object.entries(value)
            .filter(([, item]) => item !== undefined)
            .sort(([left], [right]) => left.localeCompare(right));
        return `{${entries
            .map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`)
            .join(',')}}`;
    }
    throw new Error('Proposal chứa kiểu dữ liệu không thể ký');
}
function signOptimizationProposal(proposal, secret) {
    return (0, crypto_1.createHmac)('sha256', secret)
        .update(canonicalize(proposal))
        .digest('base64url');
}
function verifyOptimizationProposalSignature(proposal, signature, secret) {
    const expected = Buffer.from(signOptimizationProposal(proposal, secret));
    const received = Buffer.from(signature);
    return expected.length === received.length && (0, crypto_1.timingSafeEqual)(expected, received);
}
//# sourceMappingURL=optimization-proposal.js.map