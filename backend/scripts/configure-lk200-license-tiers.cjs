// Configure 2 lowest-license (B) + 2 mid-license (C1) drivers and matching 2.5T/5.5T vehicles at WH-SGN-01,
// plus compact the WH-SGN-01 pickup orders so those smaller vehicles can haul and stack them.
// Dry run: Get-Content -Raw -Encoding utf8 backend/scripts/configure-lk200-license-tiers.cjs | docker exec -i project-logictists-backend-1 node -
// Apply:   Get-Content -Raw -Encoding utf8 backend/scripts/configure-lk200-license-tiers.cjs | docker exec -i project-logictists-backend-1 node - --apply
const { PrismaClient } = require('@prisma/client');

const applyChanges = process.argv.includes('--apply');
const TARGET_WAREHOUSE_CODE = 'WH-SGN-01';
const ORDER_EVENT_TYPE = 'DEMO_LK200_WH_SGN_COMPACT_ORDERS';

const VEHICLE_TYPE_SPECS = {
  B: {
    code: 'LK200-2.5T',
    name: 'LK200 Xe tải nhẹ 2.5 tấn (B)',
    vehicleModelLabel: 'Xe tải thùng kín 2.5 tấn',
    payloadCapacityKg: 2500,
    lengthCm: 460,
    widthCm: 200,
    heightCm: 205,
    volumeCapacityM3: 18.86,
    rearDoorWidthMm: 2000,
    rearDoorHeightMm: 2050,
    fuelConsumptionLitersPer100Km: '10.5',
    loadFuelSurchargePercentAtFullPayload: '20',
    fixedOperatingCostPerTrip: '75000',
    requiredLicenseCategory: 'B',
  },
  C1: {
    code: 'LK200-5.5T',
    name: 'LK200 Xe tải trung 5.5 tấn (C1)',
    vehicleModelLabel: 'Xe tải thùng kín 5.5 tấn',
    payloadCapacityKg: 5500,
    lengthCm: 630,
    widthCm: 230,
    heightCm: 230,
    volumeCapacityM3: 33.327,
    rearDoorWidthMm: 2300,
    rearDoorHeightMm: 2300,
    fuelConsumptionLitersPer100Km: '14.5',
    loadFuelSurchargePercentAtFullPayload: '20',
    fixedOperatingCostPerTrip: '105000',
    requiredLicenseCategory: 'C1',
  },
};

const CREW_ASSIGNMENTS = [
  { driverName: 'Tài xế 07', plateNumber: '51D-807.20', tier: 'B', tripBasePay: '70000', perKmPay: '800' },
  { driverName: 'Tài xế 12', plateNumber: '51D-812.20', tier: 'B', tripBasePay: '70000', perKmPay: '800' },
  { driverName: 'Tài xế 20', plateNumber: '51D-820.20', tier: 'C1', tripBasePay: '80000', perKmPay: '900' },
  { driverName: 'Tài xế 23', plateNumber: '51D-823.20', tier: 'C1', tripBasePay: '80000', perKmPay: '900' },
];

// Deterministic compact base targets (mm / g) for large bases (lengthMm >= 1000) of WH-SGN-01 orders
// so every order fits well inside 2.5T (460x200x205 cm) and 5.5T (630x230x230 cm) while keeping 3D stacking.
const COMPACT_BASE_PRESETS = {
  'LK200-039': [
    { lengthMm: 1120, widthMm: 880, heightMm: 1000, weightG: 95000 },
    { lengthMm: 1080, widthMm: 880, heightMm: 1050, weightG: 102000 },
    { lengthMm: 1180, widthMm: 900, heightMm: 980, weightG: 105000 },
  ],
  'LK200-154': [
    { lengthMm: 1050, widthMm: 880, heightMm: 1020, weightG: 98000 },
    { lengthMm: 1020, widthMm: 860, heightMm: 1000, weightG: 92000 },
    { lengthMm: 980, widthMm: 860, heightMm: 980, weightG: 90000 },
    { lengthMm: 1080, widthMm: 880, heightMm: 1040, weightG: 106000 },
    { lengthMm: 1000, widthMm: 850, heightMm: 980, weightG: 95000 },
  ],
  'LK200-194': [
    { lengthMm: 1080, widthMm: 880, heightMm: 1050, weightG: 112000 },
    { lengthMm: 1050, widthMm: 860, heightMm: 1000, weightG: 104000 },
    { lengthMm: 1020, widthMm: 860, heightMm: 980, weightG: 102000 },
    { lengthMm: 1100, widthMm: 880, heightMm: 1020, weightG: 114000 },
    { lengthMm: 1060, widthMm: 880, heightMm: 1040, weightG: 118000 },
  ],
  'LK200-158': [
    { lengthMm: 1120, widthMm: 900, heightMm: 1050, weightG: 128000 },
    { lengthMm: 1100, widthMm: 880, heightMm: 1020, weightG: 124000 },
    { lengthMm: 1040, widthMm: 880, heightMm: 1000, weightG: 122000 },
    { lengthMm: 1150, widthMm: 900, heightMm: 1060, weightG: 132000 },
    { lengthMm: 1080, widthMm: 880, heightMm: 1040, weightG: 126000 },
  ],
  'LK200-198': [
    { lengthMm: 1160, widthMm: 900, heightMm: 1080, weightG: 145000 },
    { lengthMm: 1140, widthMm: 900, heightMm: 1050, weightG: 140000 },
    { lengthMm: 1080, widthMm: 880, heightMm: 1020, weightG: 134000 },
    { lengthMm: 1180, widthMm: 920, heightMm: 1080, weightG: 150000 },
    { lengthMm: 1120, widthMm: 880, heightMm: 1040, weightG: 138000 },
  ],
  'LK200-040': [
    { lengthMm: 1240, widthMm: 920, heightMm: 1100, weightG: 215000 },
    { lengthMm: 1200, widthMm: 900, heightMm: 1120, weightG: 225000 },
    { lengthMm: 1280, widthMm: 940, heightMm: 1080, weightG: 210000 },
    { lengthMm: 1220, widthMm: 900, heightMm: 1060, weightG: 220000 },
  ],
};

class DryRunRollback extends Error {
  constructor(summary) {
    super('DRY_RUN_ROLLBACK');
    this.summary = summary;
  }
}

async function main() {
  const prisma = new PrismaClient();
  try {
    const summary = await prisma.$transaction(
      async (tx) => {
        const warehouse = await tx.location.findUnique({
          where: { code: TARGET_WAREHOUSE_CODE },
          include: { managingBranch: true },
        });
        if (!warehouse || !warehouse.managingBranchId) {
          throw new Error(`Target warehouse ${TARGET_WAREHOUSE_CODE} not found or missing branch`);
        }

        // 1. Upsert VehicleTypes for B (2.5T) and C1 (5.5T)
        const vehicleTypesByTier = {};
        for (const [tier, spec] of Object.entries(VEHICLE_TYPE_SPECS)) {
          const data = {
            name: spec.name,
            payloadCapacityKg: spec.payloadCapacityKg,
            volumeCapacityM3: spec.volumeCapacityM3,
            lengthCm: spec.lengthCm,
            widthCm: spec.widthCm,
            heightCm: spec.heightCm,
            rearDoorWidthMm: spec.rearDoorWidthMm,
            rearDoorHeightMm: spec.rearDoorHeightMm,
            fuelConsumptionLitersPer100Km: spec.fuelConsumptionLitersPer100Km,
            loadFuelSurchargePercentAtFullPayload: spec.loadFuelSurchargePercentAtFullPayload,
            fixedOperatingCostPerTrip: spec.fixedOperatingCostPerTrip,
            requiredLicenseCategory: spec.requiredLicenseCategory,
            temperatureMode: 'DRY',
            hasTailLift: false,
            tollFactor: 1,
            active: true,
          };
          const vt = await tx.vehicleType.upsert({
            where: { code: spec.code },
            create: { code: spec.code, ...data },
            update: data,
          });
          vehicleTypesByTier[tier] = vt;
        }

        // 2. Relocate and re-tier the 4 driver-vehicle pairs onto TARGET_WAREHOUSE_CODE
        const updatedCrew = [];
        for (const cfg of CREW_ASSIGNMENTS) {
          const driver = await tx.driver.findFirst({
            where: { fullName: cfg.driverName },
            include: { employee: true, user: { include: { roleScopes: true } }, shifts: true },
          });
          if (!driver) throw new Error(`Driver not found: ${cfg.driverName}`);

          const vehicle = await tx.vehicle.findUnique({
            where: { plateNumber: cfg.plateNumber },
          });
          if (!vehicle) throw new Error(`Vehicle not found: ${cfg.plateNumber}`);

          const vtSpec = VEHICLE_TYPE_SPECS[cfg.tier];
          const vtRecord = vehicleTypesByTier[cfg.tier];

          await tx.driver.update({
            where: { id: driver.id },
            data: {
              licenseClass: cfg.tier,
              homeBranchId: warehouse.managingBranchId,
              homeLocationId: warehouse.id,
              homeProvinceCode: warehouse.provinceCode,
              tripBasePay: cfg.tripBasePay,
              perKmPay: cfg.perKmPay,
            },
          });

          if (driver.employeeId && driver.employee.branchId !== warehouse.managingBranchId) {
            await tx.employee.update({
              where: { id: driver.employeeId },
              data: { branchId: warehouse.managingBranchId },
            });
          }

          for (const scope of driver.user?.roleScopes ?? []) {
            if (scope.branchId !== warehouse.managingBranchId) {
              await tx.userRoleScope.update({
                where: { id: scope.id },
                data: { branchId: warehouse.managingBranchId },
              });
            }
          }

          for (const shift of driver.shifts) {
            if (shift.status === 'ACTIVE') {
              await tx.driverShift.update({
                where: { id: shift.id },
                data: {
                  readyAddress: warehouse.address ?? warehouse.name,
                  readyLatitude: warehouse.latitude,
                  readyLongitude: warehouse.longitude,
                  version: { increment: 1 },
                },
              });
            }
          }

          const presentSince = vehicle.warehousePresentSince ?? new Date();
          await tx.vehicle.update({
            where: { id: vehicle.id },
            data: {
              vehicleTypeId: vtRecord.id,
              model: vtSpec.vehicleModelLabel,
              homeBranchId: warehouse.managingBranchId,
              homeDepotLocationId: warehouse.id,
              endDepotLocationId: null,
              warehousePresenceLocationId: warehouse.id,
              warehousePresentSince: presentSince,
              currentLatitude: warehouse.latitude,
              currentLongitude: warehouse.longitude,
              lastLocationAt: presentSince,
            },
          });

          updatedCrew.push({
            driver: cfg.driverName,
            licenseClass: cfg.tier,
            plateNumber: cfg.plateNumber,
            vehicleTypeCode: vtSpec.code,
            payloadCapacityKg: vtSpec.payloadCapacityKg,
            warehouseCode: warehouse.code,
            branchCode: warehouse.managingBranch.code,
          });
        }

        // 3. Make WH-SGN-01 pickup orders compact enough for 2.5T (B) and 5.5T (C1) vehicles
        const orderNumbers = Object.keys(COMPACT_BASE_PRESETS);
        const orders = await tx.order.findMany({
          where: { orderNumber: { in: orderNumbers } },
          include: {
            items: {
              include: {
                packages: { orderBy: { packageCode: 'asc' } },
              },
              orderBy: { id: 'asc' },
            },
            events: { where: { eventType: ORDER_EVENT_TYPE }, select: { id: true } },
          },
          orderBy: { orderNumber: 'asc' },
        });
        if (orders.length !== orderNumbers.length) {
          throw new Error(`Expected ${orderNumbers.length} WH-SGN-01 orders, found ${orders.length}`);
        }

        const updatedOrders = [];
        for (const order of orders) {
          const allPackages = order.items.flatMap((it) =>
            it.packages.map((pkg) => ({ itemId: it.id, pkg })),
          );
          if (order.events.length > 0) {
            updatedOrders.push({
              orderNumber: order.orderNumber,
              skipped: true,
              weightKg: Number(order.totalWeightKg),
            });
            continue;
          }

          const presets = COMPACT_BASE_PRESETS[order.orderNumber];
          const largeBases = allPackages
            .filter(({ pkg }) => pkg.lengthMm >= 1000)
            .sort((a, b) => a.pkg.packageCode.localeCompare(b.pkg.packageCode));
          if (largeBases.length !== presets.length) {
            throw new Error(
              `Order ${order.orderNumber}: expected ${presets.length} large bases (>=1000mm), found ${largeBases.length}`,
            );
          }

          for (let i = 0; i < largeBases.length; i++) {
            const { itemId, pkg } = largeBases[i];
            const spec = presets[i];
            const weightG = BigInt(spec.weightG);
            const maxTopLoadG = Math.floor(spec.weightG * 0.3);
            const volumeM3 = (spec.lengthMm * spec.widthMm * spec.heightMm) / 1e9;

            await tx.package.update({
              where: { id: pkg.id },
              data: {
                lengthMm: spec.lengthMm,
                widthMm: spec.widthMm,
                heightMm: spec.heightMm,
                weightG,
                declaredLengthMm: spec.lengthMm,
                declaredWidthMm: spec.widthMm,
                declaredHeightMm: spec.heightMm,
                declaredWeightG: weightG,
                maxTopLoadG,
                noTopLoadRequested: false,
                cargoKind: 'STANDARD',
              },
            });

            await tx.orderItem.update({
              where: { id: itemId },
              data: {
                lengthCm: Math.round(spec.lengthMm / 10),
                widthCm: Math.round(spec.widthMm / 10),
                heightCm: Math.round(spec.heightMm / 10),
                weightKg: spec.weightG / 1000,
                volumeM3,
              },
            });

            pkg.lengthMm = spec.lengthMm;
            pkg.widthMm = spec.widthMm;
            pkg.heightMm = spec.heightMm;
            pkg.weightG = weightG;
          }

          let totalWeightG = 0n;
          let totalVolumeMm3 = 0n;
          for (const { pkg } of allPackages) {
            totalWeightG += BigInt(pkg.weightG);
            totalVolumeMm3 +=
              BigInt(pkg.lengthMm) * BigInt(pkg.widthMm) * BigInt(pkg.heightMm);
          }
          const totalWeightKg = Number(totalWeightG) / 1000;
          const totalVolumeM3 = Number(totalVolumeMm3) / 1e9;

          await tx.order.update({
            where: { id: order.id },
            data: {
              totalWeightKg,
              totalVolumeM3,
              version: { increment: 1 },
            },
          });

          await tx.orderEvent.create({
            data: {
              orderId: order.id,
              eventType: ORDER_EVENT_TYPE,
              fromStatus: order.status,
              toStatus: order.status,
              payload: {
                warehouseCode: TARGET_WAREHOUSE_CODE,
                totalWeightKg,
                totalVolumeM3,
              },
            },
          });

          updatedOrders.push({
            orderNumber: order.orderNumber,
            skipped: false,
            totalPackages: allPackages.length,
            totalWeightKg,
            totalVolumeM3: Number(totalVolumeM3.toFixed(3)),
          });
        }

        const result = {
          applied: applyChanges,
          targetWarehouse: {
            code: warehouse.code,
            name: warehouse.name,
            branchCode: warehouse.managingBranch.code,
            provinceCode: warehouse.provinceCode,
          },
          updatedCrew,
          updatedOrders,
        };

        if (!applyChanges) {
          throw new DryRunRollback(result);
        }
        return result;
      },
      { isolationLevel: 'Serializable', timeout: 120000 },
    );

    console.log('Committed:', JSON.stringify(summary, null, 2));
  } catch (err) {
    if (err instanceof DryRunRollback) {
      console.log('Dry run summary:', JSON.stringify(err.summary, null, 2));
      console.log('Dry run rolled back cleanly.');
      return;
    }
    throw err;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
