import type { Driver, Vehicle, VehicleType } from '../types';
import type { HubReadyOrder, HubReadyStop } from '../types/hub';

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
  required_license_category?: string;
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
  orders: HubReadyOrder[];
  vehicles: Vehicle[];
  drivers: Driver[];
  packageCount: number;
}

export function mapDemoDatasetToPreDispatchResources(
  dataset: RawDemoDataset | null | undefined,
): MappedDemoResources {
  if (!dataset) {
    return { orders: [], vehicles: [], drivers: [], packageCount: 0 };
  }

  let packageCount = 0;
  const orders: HubReadyOrder[] = (dataset.orders ?? []).map((rawOrder, orderIdx) => {
    const id = rawOrder.id || rawOrder.order_number || 'demo-order-' + (orderIdx + 1);
    const packages = (rawOrder.items ?? []).map((item, index) => ({
      id: item.id || id + '-package-' + (index + 1),
      packageCode: item.id || 'K' + (index + 1),
      lengthMm: Math.round(item.length_cm * 10),
      widthMm: Math.round(item.width_cm * 10),
      heightMm: Math.round(item.height_cm * 10),
      weightG: String(Math.round(item.weight_kg * 1000)),
    }));
    packageCount += packages.length;

    function makeStop(type: HubReadyStop['type'], sequence: number, location: RawDemoLocation | undefined, serviceSeconds = 300): HubReadyStop {
      const stopId = id + '-' + type.toLowerCase();
      return {
        id: stopId, sequence, type,
        locationId: location?.id || stopId,
        warehouseCode: location?.id ?? '',
        warehouseName: location?.name ?? '',
        address: location?.address || location?.name || (type === 'PICKUP' ? 'Điểm lấy hàng demo' : 'Điểm giao hàng demo'),
        latitude: location?.latitude ?? 0, longitude: location?.longitude ?? 0,
        windowStart: null, windowEnd: null,
        serviceDurationMinutes: Math.max(1, Math.round(serviceSeconds / 60)),
      };
    }

    return {
      id, branchId: 'demo-branch',
      orderNumber: rawOrder.order_number || rawOrder.id || 'DEMO-' + (orderIdx + 1),
      packages,
      totalPackages: packages.length,
      totalWeightKg: packages.reduce((sum, item) => sum + Number(item.weightG), 0) / 1000,
      totalVolumeM3: packages.reduce((sum, item) => sum + item.lengthMm * item.widthMm * item.heightMm, 0) / 1e9,
      stops: [
        makeStop('PICKUP', 1, rawOrder.pickup_location, rawOrder.pickup_service_time_sec),
        makeStop('DELIVERY', 2, rawOrder.delivery_location, rawOrder.delivery_service_time_sec),
      ],
    };
  });

  const nowIso = new Date().toISOString();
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
      requiredLicenseCategory: v.required_license_category,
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
      updatedAt: nowIso,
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
      updatedAt: nowIso,
    });
  });

  return { orders, vehicles, drivers, packageCount };
}
