import type { Driver, Order, OrderItem, OrderPackage, OrderStop, Vehicle, VehicleType } from '../types';

interface RawDemoLocation {
  id?: string;
  name?: string;
  address?: string;
  latitude?: number;
  longitude?: number;
}

interface RawDemoItem {
  id?: string;
  order_id?: string;
  customer_id?: string | null;
  description?: string;
  length_cm: number;
  width_cm: number;
  height_cm: number;
  weight_kg: number;
  cargo_kind?: string;
  allow_upper_tier?: boolean;
  no_top_load_requested?: boolean;
  max_top_load_g?: number | null;
}

interface RawDemoOrder {
  id?: string;
  order_number?: string;
  customer_name?: string;
  pickup_location?: RawDemoLocation;
  delivery_location?: RawDemoLocation;
  pickup_service_time_sec?: number;
  delivery_service_time_sec?: number;
  items?: RawDemoItem[];
}

interface RawDemoVehicle {
  id?: string;
  source_vehicle_id?: string | null;
  plate_number?: string;
  model?: string;
  vehicle_type?: string;
  length_cm: number;
  width_cm: number;
  height_cm: number;
  payload_limit_kg: number;
  fuel_consumption_liters_per_100_km?: number;
  load_fuel_surcharge_percent_at_full_payload?: number;
  fixed_operating_cost_vnd?: number;
  service_day_index?: number;
}

interface RawDemoDriver {
  id?: string;
  source_driver_id?: string | null;
  full_name?: string;
  phone?: string;
  license_class?: string;
  license_number?: string;
  fixed_salary_monthly_vnd?: number;
  trip_base_pay_vnd?: number;
  per_km_pay_vnd?: number;
  service_day_index?: number;
}

export interface RawDemoDataset {
  orders?: RawDemoOrder[];
  vehicles?: RawDemoVehicle[];
  drivers?: RawDemoDriver[];
}

export interface MappedDemoResources {
  orders: Order[];
  vehicles: Array<Omit<Vehicle, 'updatedAt'>>;
  drivers: Array<Omit<Driver, 'updatedAt'>>;
  packageCount: number;
}

export function mapDemoDatasetToPreDispatchResources(
  dataset: RawDemoDataset | null | undefined,
): MappedDemoResources {
  if (!dataset) {
    return { orders: [], vehicles: [], drivers: [], packageCount: 0 };
  }

  let packageCount = 0;
  const nowIso = new Date().toISOString();

  const orders: Order[] = (dataset.orders ?? []).map((rawOrder, orderIdx) => {
    const orderId = rawOrder.id || rawOrder.order_number || `demo-order-${orderIdx + 1}`;
    const orderNumber = rawOrder.order_number || rawOrder.id || `DEMO-${orderIdx + 1}`;
    const rawItems = rawOrder.items ?? [];
    packageCount += rawItems.length;

    const firstCustomerId = rawItems.find((it) => it.customer_id)?.customer_id;
    const customerId = firstCustomerId || `demo-cust-${orderIdx + 1}`;
    const customerName =
      rawOrder.customer_name ||
      (firstCustomerId ? `Khách hàng ${firstCustomerId}` : `Khách hàng Demo #${orderIdx + 1}`);

    const pickupStopId = `${orderId}-pickup`;
    const deliveryStopId = `${orderId}-delivery`;

    const items: OrderItem[] = rawItems.map((it, itemIdx) => {
      const lengthCm = Number(it.length_cm) || 0;
      const widthCm = Number(it.width_cm) || 0;
      const heightCm = Number(it.height_cm) || 0;
      const lengthMm = Math.round(lengthCm * 10);
      const widthMm = Math.round(widthCm * 10);
      const heightMm = Math.round(heightCm * 10);
      const weightKg = Number(it.weight_kg) || 0;
      const volumeM3 = (lengthCm * widthCm * heightCm) / 1_000_000;
      const itemId = it.id || `${orderId}-item-${itemIdx + 1}`;
      const pkgType =
        it.cargo_kind === 'FRAGILE'
          ? 'Hàng dễ vỡ'
          : it.no_top_load_requested
            ? 'Không đè lên'
            : it.allow_upper_tier
              ? 'Xếp tầng trên'
              : 'Kiện tiêu chuẩn';
      const cargoKind =
        it.cargo_kind === 'FRAGILE' || it.cargo_kind === 'STANDARD' || it.cargo_kind === 'UNCLASSIFIED'
          ? it.cargo_kind
          : 'STANDARD';

      const pkg: OrderPackage = {
        id: `${itemId}-pkg`,
        orderId,
        orderItemId: itemId,
        packageCode: it.id || `K${itemIdx + 1}`,
        lengthMm,
        widthMm,
        heightMm,
        weightG: String(Math.round(weightKg * 1000)),
        pickupStopId,
        deliveryStopId,
        status: 'READY',
        version: 1,
        cargoKind,
        noTopLoadRequested: Boolean(it.no_top_load_requested),
        maxTopLoadG: it.max_top_load_g ?? null,
      };

      return {
        id: itemId,
        sku: it.id || undefined,
        description: it.description || it.id || `Kiện ${itemIdx + 1}`,
        packageType: pkgType,
        quantity: 1,
        weightKg,
        lengthCm,
        widthCm,
        heightCm,
        volumeM3,
        packages: [pkg],
      };
    });

    const totalWeightKg = items.reduce((s, it) => s + it.weightKg, 0);
    const totalVolumeM3 = items.reduce((s, it) => s + it.volumeM3, 0);
    const totalVolumeMm3 = Math.round(totalVolumeM3 * 1_000_000_000);

    const pickupLoc = rawOrder.pickup_location;
    const deliveryLoc = rawOrder.delivery_location;

    const stops: OrderStop[] = [
      {
        id: pickupStopId,
        orderId,
        type: 'PICKUP',
        sequence: 1,
        address: pickupLoc?.name || pickupLoc?.address || 'Điểm lấy hàng demo',
        latitude: Number(pickupLoc?.latitude) || 0,
        longitude: Number(pickupLoc?.longitude) || 0,
        contactName: 'Điểm lấy hàng',
        contactPhone: '',
        serviceDurationMinutes: Math.max(1, Math.round((rawOrder.pickup_service_time_sec ?? 300) / 60)),
      },
      {
        id: deliveryStopId,
        orderId,
        type: 'DELIVERY',
        sequence: 2,
        address: deliveryLoc?.name || deliveryLoc?.address || 'Điểm giao hàng demo',
        latitude: Number(deliveryLoc?.latitude) || 0,
        longitude: Number(deliveryLoc?.longitude) || 0,
        contactName: 'Điểm giao hàng',
        contactPhone: '',
        serviceDurationMinutes: Math.max(1, Math.round((rawOrder.delivery_service_time_sec ?? 300) / 60)),
      },
    ];

    return {
      id: orderId,
      orderNumber,
      status: 'CONFIRMED',
      branchId: 'demo-branch',
      customerId,
      customer: {
        id: customerId,
        code: customerId,
        name: customerName,
        phone: '',
      },
      totalPackages: rawItems.length,
      totalWeightKg,
      totalVolumeM3,
      version: 1,
      packageDataStatus: 'COMPLETE',
      totalWeightG: String(Math.round(totalWeightKg * 1000)),
      totalVolumeMm3: String(totalVolumeMm3),
      operationalTimezone: 'Asia/Ho_Chi_Minh',
      orderedAt: nowIso,
      createdAt: nowIso,
      totalAmount: '0',
      stops,
      items,
    };
  });

  // Deduplicate multi-day vehicle slots so the preview reflects physical vehicles
  const seenVehicles = new Set<string>();
  const vehicles: MappedDemoResources['vehicles'] = [];
  (dataset.vehicles ?? []).forEach((v, idx) => {
    const physicalKey = v.source_vehicle_id || v.plate_number || v.id || `demo-veh-${idx}`;
    if (seenVehicles.has(physicalKey)) return;
    seenVehicles.add(physicalKey);
    const lengthCm = Number(v.length_cm) || 0;
    const widthCm = Number(v.width_cm) || 0;
    const heightCm = Number(v.height_cm) || 0;
    const volumeCapacityM3 = (lengthCm * widthCm * heightCm) / 1_000_000;
    const payloadCapacityKg = Number(v.payload_limit_kg) || 0;
    const fuelStr = String(Number(v.fuel_consumption_liters_per_100_km) || 15);
    const surchargeStr = String(Number(v.load_fuel_surcharge_percent_at_full_payload) || 0);
    const fixedCostStr = String(Number(v.fixed_operating_cost_vnd) || 0);
    const vehicleTypeId = `demo-vt-${idx + 1}`;
    const vehicleTypeName = v.vehicle_type || 'Xe tải thùng';

    const vehicleTypeRecord: VehicleType = {
      id: vehicleTypeId,
      code: vehicleTypeId,
      name: vehicleTypeName,
      payloadCapacityKg,
      volumeCapacityM3,
      lengthCm,
      widthCm,
      heightCm,
      fuelConsumptionLitersPer100Km: fuelStr,
      loadFuelSurchargePercentAtFullPayload: surchargeStr,
      fixedOperatingCostPerTrip: fixedCostStr,
      active: true,
    };

    vehicles.push({
      id: v.id || `demo-veh-${idx + 1}`,
      plateNumber: v.plate_number || v.id || `XE-DEMO-${idx + 1}`,
      model: v.model || vehicleTypeName,
      vehicleType: vehicleTypeName,
      vehicleTypeId,
      vehicleTypeRecord,
      payloadCapacityKg,
      lengthCm,
      widthCm,
      heightCm,
      volumeCapacityM3,
      fuelConsumptionLitersPer100Km: fuelStr,
      loadFuelSurchargePercentAtFullPayload: surchargeStr,
      fixedOperatingCostPerTrip: fixedCostStr,
      status: 'AVAILABLE',
      homeBranchId: 'demo-branch',
    });
  });

  // Deduplicate multi-day driver slots so the preview reflects physical drivers
  const seenDrivers = new Set<string>();
  const drivers: MappedDemoResources['drivers'] = [];
  (dataset.drivers ?? []).forEach((d, idx) => {
    const physicalKey = d.source_driver_id || d.id || d.full_name || `demo-drv-${idx}`;
    if (seenDrivers.has(physicalKey)) return;
    seenDrivers.add(physicalKey);
    drivers.push({
      id: d.id || `demo-drv-${idx + 1}`,
      fullName: d.full_name || d.id || `Tài xế Demo ${idx + 1}`,
      citizenId: '—',
      phone: d.phone || '—',
      licenseClass: d.license_class || 'C',
      licenseNumber: d.license_number || d.id || '—',
      licenseExpiry: '2035-12-31',
      tripBasePay: String(Number(d.trip_base_pay_vnd) || 0),
      perKmPay: String(Number(d.per_km_pay_vnd) || 0),
      fixedSalaryMonthly: String(Number(d.fixed_salary_monthly_vnd) || 0),
      status: 'AVAILABLE',
      homeBranchId: 'demo-branch',
    });
  });

  return { orders, vehicles, drivers, packageCount };
}
