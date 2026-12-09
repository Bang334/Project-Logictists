const { createHash } = require('node:crypto');

const geography = require('../src/hub/hub-geography-data.json');
const REGION_BRANCH = Object.fromEntries(Object.entries(geography).map(([region,value])=>[region,value.branchCode]));
const PROVINCES = Object.fromEntries(Object.entries(geography).map(([region,value])=>[region,value.provinces]));
function branchForProvince(code) {
  const region = Object.keys(PROVINCES).find(key => PROVINCES[key].includes(code));
  return region ? REGION_BRANCH[region] : null;
}
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
function hash(value) { return createHash('sha256').update(canonical(JSON.parse(JSON.stringify(value)))).digest('hex'); }
function makePlan(state) {
  const blockers = [];
  const byCode = new Map(state.branches.map(b => [b.code, b]));
  const regionIds = new Map(state.regions.filter(r => r.active).map(r => [r.code, r.id]));
  for (const [region, branch] of Object.entries(REGION_BRANCH)) {
    if (!byCode.get(branch)?.active) blockers.push('ACTIVE_TARGET_BRANCH_REQUIRED:' + branch);
    if (!regionIds.has(region)) blockers.push('ACTIVE_REGION_REQUIRED:' + region);
  }
  if (state.branches.some(b => b.active && ![...Object.values(REGION_BRANCH),'BRANCH-NTR'].includes(b.code))) blockers.push('UNEXPECTED_ACTIVE_BRANCH');
  const warehouseMoves = [];
  for (const w of state.warehouses) {
    const code = branchForProvince(w.provinceCode);
    if (!code) { blockers.push('UNKNOWN_INTERNAL_PROVINCE:' + w.code); continue; }
    const targetId = byCode.get(code)?.id;
    if (targetId && targetId !== w.managingBranchId) warehouseMoves.push({ id: w.id, code: w.code, beforeBranchId: w.managingBranchId, branchId: targetId });
  }
  const warehouseTargets = new Map(state.warehouses.map(w => [w.id, byCode.get(branchForProvince(w.provinceCode))?.id]));
  const retiringId = byCode.get('BRANCH-NTR')?.id;
  const centralId = byCode.get('BRANCH-DAD')?.id;
  const vehicleMoves = state.vehicles.flatMap(v => {
    const targetId = warehouseTargets.get(v.homeDepotLocationId) ?? (v.homeBranchId === retiringId ? centralId : v.homeBranchId);
    return targetId && targetId !== v.homeBranchId ? [{ id: v.id, beforeBranchId: v.homeBranchId, branchId: targetId }] : [];
  });
  const driverMoves = state.drivers.filter(d => retiringId && d.homeBranchId === retiringId).map(d => ({ id: d.id, beforeBranchId: d.homeBranchId, branchId: centralId }));
  const orderMoves = [];
  const movingIds = new Set(warehouseMoves.map(w => w.id));
  for (const order of state.orders) {
    if (['COMPLETED','CANCELLED'].includes(order.status)) continue;
    const pickups = order.stops.filter(s => s.type === 'PICKUP');
    if (order.branchId !== retiringId && !pickups.some(s => movingIds.has(s.locationId))) continue;
    const targets = [...new Set(pickups.map(s => warehouseTargets.get(s.locationId)).filter(Boolean))];
    if (targets.length > 1) { blockers.push('MULTIPLE_PICKUP_BRANCHES:' + order.id); continue; }
    const targetId = targets[0] ?? centralId;
    if (!targetId || targetId === order.branchId) continue;
    if (!['DRAFT','CONFIRMED'].includes(order.status) || order.hasAllocation || order.hasTask || order.hasPhysicalEvidence) {
      blockers.push('ORDER_ALREADY_ASSIGNED_OR_HANDLED:' + order.id); continue;
    }
    orderMoves.push({ id: order.id, beforeBranchId: order.branchId, branchId: targetId, customerId: order.customerId, version: order.version });
  }
  for (const [key, count] of Object.entries(state.guards)) if (count > 0) blockers.push(key + ':' + count);
  for (const name of state.schema.missingTables) if (!['customer_branches','driver_shifts'].includes(name)) blockers.push('UNEXPECTED_MISSING_TABLE:' + name);
  if (Object.keys(state.schema.missingColumns).length) blockers.push('MISSING_COLUMNS_REQUIRE_REVIEW');
  return { blockers, warehouseMoves, vehicleMoves, driverMoves, orderMoves,
    branchTargets: Object.entries(REGION_BRANCH).map(([region, code]) => ({ id: byCode.get(code)?.id, code, regionId: regionIds.get(region) })),
    retiringId, centralId };
}
module.exports = { REGION_BRANCH, PROVINCES, branchForProvince, makePlan, hash };
