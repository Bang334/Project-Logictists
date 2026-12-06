import catalog from '../../optimizer/benchmarks/demo/catalog.json';
import transferWorkshop from '../../optimizer/benchmarks/cases/transfer_workshop_60.json';
import type { DemoCaseSummaryUI } from './types';

type PackageSize = { weight_kg: number; length_cm: number; width_cm: number; height_cm: number };
type VehicleCapacity = { payload_limit_kg: number; length_cm: number; width_cm: number; height_cm: number };
type Dataset = {
  orders: {
    items: PackageSize[];
    pickup_window_start_sec?: number;
    pickup_window_end_sec?: number;
    delivery_window_start_sec?: number;
    delivery_window_end_sec?: number;
  }[];
  vehicles: VehicleCapacity[];
  drivers: unknown[];
  demo_stacking?: unknown;
  max_time_seconds: number;
};
const datasets = import.meta.glob<Dataset>('../../optimizer/benchmarks/demo/*.json', {
  eager: true,
  import: 'default',
});

export const demoScenarios = Object.entries(catalog).map(([id, profile]) => {
  const filename = `${id}.json`;
  const request: Dataset = id === 'transfer_workshop_60'
    ? transferWorkshop.request
    : datasets[`../../optimizer/benchmarks/demo/${filename}`];
  const packages = request.orders.flatMap<PackageSize>((order) => order.items);
  const summary: DemoCaseSummaryUI = {
    id,
    filename,
    name: profile.name,
    description: profile.description,
    category: (profile.category as DemoCaseSummaryUI['category']) ?? 'SCENARIO',
    category_name: profile.category_name ?? 'Xếp chồng 3D & Đường bộ thực tế',
    orders_count: request.orders.length,
    vehicles_count: request.vehicles.length,
    drivers_count: request.drivers.length,
    supports_stacking: request.demo_stacking !== null,
    suggested_time_limit_sec: request.max_time_seconds,
    total_weight_kg: packages.reduce((sum, pkg) => sum + pkg.weight_kg, 0),
    total_volume_cbm: Number(
      (
        packages.reduce(
          (sum, pkg) => sum + pkg.length_cm * pkg.width_cm * pkg.height_cm,
          0,
        ) / 1_000_000
      ).toFixed(3),
    ),
    fleet_payload_kg: request.vehicles.reduce((sum, v) => sum + v.payload_limit_kg, 0),
    fleet_volume_cbm: Number(
      (
        request.vehicles.reduce(
          (sum, v) => sum + v.length_cm * v.width_cm * v.height_cm,
          0,
        ) / 1_000_000
      ).toFixed(3),
    ),
  };
  return { summary, request, useServerCatalog: 'file' in profile };
});

export const demoCases = demoScenarios.map((demo) => demo.summary);
