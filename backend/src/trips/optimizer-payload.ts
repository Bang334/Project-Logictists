import type { CargoKind, CargoTemperature, TemperatureMode } from '@prisma/client';
import { PackageMeasurements, packageTotals } from '../orders/package-measurements';
import {
  FloorOrientation,
  isFloorRotationLocked,
  normalizeAllowedOrientations,
} from '../orders/package-orientations';
import type { InterprovincialLocationPayload } from './interprovincial-policy';

export type OptimizerCargoTemperature = CargoTemperature | 'HAZMAT';
export type OptimizerTemperatureMode = TemperatureMode | 'HAZMAT';

export type PhysicalPackageLine = {
  id: string; orderId: string; description: string; quantity: number;
  packages: Array<PackageMeasurements & {
    id: string; orderItemId: string | null; status?: string; cargoKind?: CargoKind;
    allowUpperTier?: boolean; noTopLoadRequested?: boolean; maxTopLoadG?: number | null;
    allowedOrientations?: unknown;
    requiredTemperature?: OptimizerCargoTemperature | null;
    cargoGroup?: string | null;
    incompatibleCargoGroups?: string[] | null;
    isHazmat?: boolean;
    requiresLiftEquipment?: boolean;
  }>;
};
export type OptimizerCargoUnit = {
  id: string;
  order_id: string;
  customer_id?: string;
  order_item_id: string;
  description: string;
  length_cm: number;
  width_cm: number;
  height_cm: number;
  weight_kg: number;
  can_rotate: boolean;
  allowed_orientations?: FloorOrientation[] | null;
  cargo_kind?: CargoKind;
  allow_upper_tier?: boolean;
  no_top_load_requested?: boolean;
  max_top_load_g?: number | null;
  required_temperature?: OptimizerCargoTemperature | null;
  cargo_group?: string | null;
  incompatible_cargo_groups?: string[];
  is_hazmat?: boolean;
  requires_lift_equipment?: boolean;
};
/** Only persisted packages. Compatibility units are converted once at this boundary. */
export function packagesToCargoUnits(
  items: PhysicalPackageLine[],
  customerId?: string,
  options?: { readyOnly?: boolean },
): OptimizerCargoUnit[] {
  const seen = new Set<string>();
  return items.flatMap(item => {
    if (!item.packages.length || item.quantity !== item.packages.length) throw new Error('Danh sách Package chưa được đối soát');
    packageTotals(item.packages);
    const activePackages = options?.readyOnly
      ? item.packages.filter((p) => p.status === 'READY')
      : item.packages;
    return activePackages.map(p => {
      if (p.orderItemId !== item.id || seen.has(p.id)) throw new Error('ID kiện trùng hoặc sai dòng hàng');
      if (p.weightG > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Khối lượng vượt độ chính xác contract optimizer');
      seen.add(p.id);
      const allowedOrientations = normalizeAllowedOrientations(p.allowedOrientations);
      const canRotate = !isFloorRotationLocked(allowedOrientations);
      const normalizedGroup = p.cargoGroup?.trim() ? p.cargoGroup.trim().toUpperCase() : undefined;
      const normalizedIncompatible = Array.isArray(p.incompatibleCargoGroups)
        ? [...new Set(p.incompatibleCargoGroups.map(g => g.trim().toUpperCase()).filter(Boolean))]
        : [];
      const isHazmat = Boolean(p.isHazmat) || normalizedGroup === 'HAZMAT';
      return {
        id: p.id, order_id: item.orderId, order_item_id: item.id, description: item.description,
        ...(customerId ? { customer_id: customerId } : {}),
        length_cm: p.lengthMm / 10, width_cm: p.widthMm / 10, height_cm: p.heightMm / 10,
        weight_kg: Number(p.weightG) / 1000, can_rotate: canRotate,
        ...(allowedOrientations ? { allowed_orientations: allowedOrientations } : {}),
        ...(p.cargoKind ? {
          cargo_kind: p.cargoKind,
          allow_upper_tier:
            p.cargoKind === 'STANDARD' && !p.noTopLoadRequested
              ? (p.allowUpperTier ?? true)
              : false,
          no_top_load_requested: p.noTopLoadRequested ?? false,
          max_top_load_g: p.maxTopLoadG ?? null,
        } : {}),
        ...(p.requiredTemperature ? { required_temperature: p.requiredTemperature } : {}),
        ...(normalizedGroup ? { cargo_group: normalizedGroup } : {}),
        ...(normalizedIncompatible.length > 0
          ? { incompatible_cargo_groups: normalizedIncompatible }
          : {}),
        ...(isHazmat ? { is_hazmat: true } : {}),
        ...(p.requiresLiftEquipment ? { requires_lift_equipment: true } : {}),
      };
    });
  });
}

export type OptimizerFleetVehicle = {
  id: string;
  source_vehicle_id?: string;
  length_cm: number;
  width_cm: number;
  height_cm: number;
  payload_limit_kg: number;
  required_license_category?: string | null;
  temperature_mode?: OptimizerTemperatureMode;
  allows_hazmat?: boolean;
  has_tail_lift?: boolean;
};

export type OptimizerLocation = InterprovincialLocationPayload & {
  id: string;
  source_location_id?: string;
  name: string;
  latitude: number;
  longitude: number;
};

export type OptimizerOrder = {
  id: string;
  source_order_id?: string;
  source_order_number?: string;
  split_group_id?: string;
  allowed_source_vehicle_ids?: string[];
  order_number: string;
  pickup_location: OptimizerLocation;
  delivery_location: OptimizerLocation;
  items: OptimizerCargoUnit[];
  ordered_at_sec: number;
  order_value_vnd: number;
  service_time_sec: number;
};

export function isCargoUnitHazmat(cargo: {
  is_hazmat?: boolean;
  required_temperature?: OptimizerCargoTemperature | null;
  cargo_group?: string | null;
}): boolean {
  return Boolean(cargo.is_hazmat) ||
    cargo.required_temperature === 'HAZMAT' ||
    cargo.cargo_group?.trim().toUpperCase() === 'HAZMAT';
}

export function vehicleAllowsHazmat(vehicle: {
  allows_hazmat?: boolean;
  temperature_mode?: OptimizerTemperatureMode;
}): boolean {
  return Boolean(vehicle.allows_hazmat) || vehicle.temperature_mode === 'HAZMAT';
}

export function isTemperatureCompatible(
  requiredTemperature: OptimizerCargoTemperature | null | undefined,
  vehicleMode: OptimizerTemperatureMode | undefined,
  allowsHazmat = false,
): boolean {
  if (!requiredTemperature || !vehicleMode) return true;
  if (requiredTemperature === 'FROZEN') return vehicleMode === 'FROZEN';
  if (requiredTemperature === 'CHILLED') return vehicleMode === 'CHILLED';
  if (requiredTemperature === 'DRY') return vehicleMode === 'DRY' || vehicleMode === 'ISOTHERMAL';
  if (requiredTemperature === 'HAZMAT') return vehicleMode === 'HAZMAT' || allowsHazmat;
  return true;
}

function itemsHaveCompatibilityConflict(cargo: OptimizerCargoUnit[]): boolean {
  for (let i = 0; i < cargo.length; i++) {
    const a = cargo[i];
    const hazA = isCargoUnitHazmat(a);
    const groupA = a.cargo_group?.trim().toUpperCase();
    const incompatA = new Set((a.incompatible_cargo_groups ?? []).map((g) => g.trim().toUpperCase()));
    const tempA = a.required_temperature ?? null;
    for (let j = i + 1; j < cargo.length; j++) {
      const b = cargo[j];
      if (hazA !== isCargoUnitHazmat(b)) {
        return true;
      }
      const groupB = b.cargo_group?.trim().toUpperCase();
      const incompatB = new Set((b.incompatible_cargo_groups ?? []).map((g) => g.trim().toUpperCase()));
      if ((groupA && incompatB.has(groupA)) || (groupB && incompatA.has(groupB))) {
        return true;
      }
      if (tempA && b.required_temperature && tempA !== b.required_temperature) {
        return true;
      }
    }
  }
  return false;
}

function cargoFitsVehicle(
  cargo: OptimizerCargoUnit,
  vehicle: OptimizerFleetVehicle,
): boolean {
  const vHazmat = vehicleAllowsHazmat(vehicle);
  if (isCargoUnitHazmat(cargo) && !vHazmat) {
    return false;
  }
  if (!isTemperatureCompatible(cargo.required_temperature, vehicle.temperature_mode, vHazmat)) {
    return false;
  }
  if (cargo.weight_kg > vehicle.payload_limit_kg) return false;
  if (cargo.height_cm > vehicle.height_cm) return false;
  const orientations = cargo.can_rotate
    ? [
        [cargo.length_cm, cargo.width_cm],
        [cargo.width_cm, cargo.length_cm],
      ]
    : [[cargo.length_cm, cargo.width_cm]];
  return orientations.some(
    ([length, width]) =>
      length <= vehicle.length_cm && width <= vehicle.width_cm,
  );
}

const GEOMETRY_TOLERANCE_CM = 0.01;
const MAX_FLOOR_PACK_SEARCH_NODES = 8_000;

type FloorPlacedRect = {
  x: number;
  y: number;
  length: number;
  width: number;
};

function rectanglesOverlap(
  x1: number,
  y1: number,
  l1: number,
  w1: number,
  x2: number,
  y2: number,
  l2: number,
  w2: number,
): boolean {
  return !(
    x1 + l1 <= x2 + GEOMETRY_TOLERANCE_CM ||
    x2 + l2 <= x1 + GEOMETRY_TOLERANCE_CM ||
    y1 + w1 <= y2 + GEOMETRY_TOLERANCE_CM ||
    y2 + w2 <= y1 + GEOMETRY_TOLERANCE_CM
  );
}

function hasStraightDoorAccess(
  candidate: FloorPlacedRect,
  placed: FloorPlacedRect[],
  floorLength: number,
): boolean {
  const corridorLength = Math.max(0, floorLength - candidate.x);
  for (const other of placed) {
    if (
      rectanglesOverlap(
        candidate.x,
        candidate.y,
        corridorLength,
        candidate.width,
        other.x,
        other.y,
        other.length,
        other.width,
      )
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Kiểm tra tập kiện có thể đặt đồng thời trên mặt sàn 2D không chồng
 * (cho phép xoay phẳng 90 độ khi can_rotate=true) và có lối xếp/dỡ qua cửa sau.
 */
export function canPackCargoOnVehicleFloor(
  cargo: OptimizerCargoUnit[],
  vehicle: OptimizerFleetVehicle,
): boolean {
  if (cargo.length === 0) return true;
  if (cargo.length === 1) return cargoFitsVehicle(cargo[0], vehicle);

  const sortedCargo = [...cargo].sort(
    (left, right) =>
      right.length_cm * right.width_cm - left.length_cm * left.width_cm ||
      Math.max(right.length_cm, right.width_cm) -
        Math.max(left.length_cm, left.width_cm) ||
      left.id.localeCompare(right.id),
  );

  const placed: FloorPlacedRect[] = [];
  let visitedNodes = 0;

  const search = (index: number): boolean => {
    if (index >= sortedCargo.length) return true;
    visitedNodes += 1;
    if (visitedNodes > MAX_FLOOR_PACK_SEARCH_NODES) return false;

    const item = sortedCargo[index];
    const orientations: Array<[number, number]> = [
      [item.length_cm, item.width_cm],
    ];
    if (
      item.can_rotate &&
      Math.abs(item.length_cm - item.width_cm) > GEOMETRY_TOLERANCE_CM
    ) {
      orientations.push([item.width_cm, item.length_cm]);
    }

    let prevIdenticalRect: FloorPlacedRect | null = null;
    if (index > 0) {
      const prev = sortedCargo[index - 1];
      if (
        Math.abs(prev.length_cm - item.length_cm) <= GEOMETRY_TOLERANCE_CM &&
        Math.abs(prev.width_cm - item.width_cm) <= GEOMETRY_TOLERANCE_CM &&
        prev.can_rotate === item.can_rotate
      ) {
        prevIdenticalRect = placed[index - 1] ?? null;
      }
    }

    const candidates: FloorPlacedRect[] = [];
    const seen = new Set<string>();
    for (const [length, width] of orientations) {
      if (
        length > vehicle.length_cm + GEOMETRY_TOLERANCE_CM ||
        width > vehicle.width_cm + GEOMETRY_TOLERANCE_CM
      ) {
        continue;
      }
      const xCoords = new Set<number>([0]);
      const yCoords = new Set<number>([0]);
      for (const rect of placed) {
        if (
          rect.x + rect.length + length <=
          vehicle.length_cm + GEOMETRY_TOLERANCE_CM
        ) {
          xCoords.add(Math.round((rect.x + rect.length) * 100) / 100);
        }
        if (
          rect.y + rect.width + width <=
          vehicle.width_cm + GEOMETRY_TOLERANCE_CM
        ) {
          yCoords.add(Math.round((rect.y + rect.width) * 100) / 100);
        }
      }
      const sortedX = [...xCoords].sort((a, b) => a - b);
      const sortedY = [...yCoords].sort((a, b) => a - b);
      for (const x of sortedX) {
        for (const y of sortedY) {
          if (
            x + length > vehicle.length_cm + GEOMETRY_TOLERANCE_CM ||
            y + width > vehicle.width_cm + GEOMETRY_TOLERANCE_CM
          ) {
            continue;
          }
          const key = `${x}:${y}:${length}:${width}`;
          if (seen.has(key)) continue;
          seen.add(key);
          candidates.push({ x, y, length, width });
        }
      }
    }

    candidates.sort(
      (a, b) =>
        a.x - b.x ||
        a.y - b.y ||
        a.length - b.length ||
        a.width - b.width,
    );

    for (const candidate of candidates) {
      if (prevIdenticalRect) {
        const cmp =
          candidate.x - prevIdenticalRect.x ||
          candidate.y - prevIdenticalRect.y ||
          candidate.length - prevIdenticalRect.length ||
          candidate.width - prevIdenticalRect.width;
        if (cmp < -GEOMETRY_TOLERANCE_CM) continue;
      }
      if (
        placed.some((other) =>
          rectanglesOverlap(
            candidate.x,
            candidate.y,
            candidate.length,
            candidate.width,
            other.x,
            other.y,
            other.length,
            other.width,
          ),
        )
      ) {
        continue;
      }
      if (!hasStraightDoorAccess(candidate, placed, vehicle.length_cm)) {
        continue;
      }

      placed.push(candidate);
      if (search(index + 1)) return true;
      placed.pop();
    }

    return false;
  };

  return search(0);
}

export function cargoSetFitsVehicle(
  cargo: OptimizerCargoUnit[],
  vehicle: OptimizerFleetVehicle,
): boolean {
  return (
    !itemsHaveCompatibilityConflict(cargo) &&
    cargo.every((item) => cargoFitsVehicle(item, vehicle)) &&
    cargo.reduce((total, item) => total + item.weight_kg, 0) <=
      vehicle.payload_limit_kg &&
    cargo.reduce((total, item) => total + item.length_cm * item.width_cm, 0) <=
      vehicle.length_cm * vehicle.width_cm &&
    canPackCargoOnVehicleFloor(cargo, vehicle)
  );
}

type VehicleBin = {
  vehicle: OptimizerFleetVehicle;
  items: OptimizerCargoUnit[];
};

type CargoAllocationResult =
  | { status: 'SOLVED'; bins: VehicleBin[] }
  | { status: 'INFEASIBLE' }
  | { status: 'SEARCH_LIMIT' };

const MAX_CARGO_ALLOCATION_STATES = 250_000;

function minimumBinCountForTotal(
  required: number,
  capacities: number[],
): number {
  let accumulated = 0;
  const sortedCapacities = [...capacities].sort((left, right) => right - left);
  for (let index = 0; index < sortedCapacities.length; index += 1) {
    accumulated += sortedCapacities[index];
    if (accumulated >= required) return index + 1;
  }
  return sortedCapacities.length + 1;
}

function allocateCargoToPhysicalVehicles(
  cargoUnits: OptimizerCargoUnit[],
  physicalVehicles: OptimizerFleetVehicle[],
): CargoAllocationResult {
  const bins: VehicleBin[] = physicalVehicles
    .map((vehicle) => ({ vehicle, items: [] }))
    .sort(
      (left, right) =>
        right.vehicle.length_cm * right.vehicle.width_cm -
          left.vehicle.length_cm * left.vehicle.width_cm ||
        right.vehicle.payload_limit_kg - left.vehicle.payload_limit_kg,
    );
  const sortedCargo = [...cargoUnits].sort((left, right) => {
    const leftCompatible = physicalVehicles.filter((vehicle) =>
      cargoFitsVehicle(left, vehicle),
    ).length;
    const rightCompatible = physicalVehicles.filter((vehicle) =>
      cargoFitsVehicle(right, vehicle),
    ).length;
    return (
      leftCompatible - rightCompatible ||
      right.length_cm * right.width_cm - left.length_cm * left.width_cm ||
      right.weight_kg - left.weight_kg
    );
  });

  const totalCargoWeight = sortedCargo.reduce(
    (total, cargo) => total + cargo.weight_kg,
    0,
  );
  const totalCargoArea = sortedCargo.reduce(
    (total, cargo) => total + cargo.length_cm * cargo.width_cm,
    0,
  );
  if (
    totalCargoWeight >
      bins.reduce((total, bin) => total + bin.vehicle.payload_limit_kg, 0) ||
    totalCargoArea >
      bins.reduce(
        (total, bin) => total + bin.vehicle.length_cm * bin.vehicle.width_cm,
        0,
      )
  ) {
    return { status: 'INFEASIBLE' };
  }

  const minimumVehicleCount = Math.max(
    1,
    minimumBinCountForTotal(
      totalCargoWeight,
      bins.map((bin) => bin.vehicle.payload_limit_kg),
    ),
    minimumBinCountForTotal(
      totalCargoArea,
      bins.map(
        (bin) => bin.vehicle.length_cm * bin.vehicle.width_cm,
      ),
    ),
  );

  let visitedStates = 0;
  let searchLimitReached = false;
  for (
    let vehicleLimit = minimumVehicleCount;
    vehicleLimit <= bins.length;
    vehicleLimit += 1
  ) {
    bins.forEach((bin) => bin.items.splice(0));

    const search = (cargoIndex: number): boolean => {
      if (cargoIndex >= sortedCargo.length) return true;
      visitedStates += 1;
      if (visitedStates > MAX_CARGO_ALLOCATION_STATES) {
        searchLimitReached = true;
        return false;
      }

      const cargo = sortedCargo[cargoIndex];
      const usedBinCount = bins.filter((bin) => bin.items.length > 0).length;
      const candidates = bins
        .filter(
          (bin) =>
            (bin.items.length > 0 || usedBinCount < vehicleLimit) &&
            cargoSetFitsVehicle([...bin.items, cargo], bin.vehicle),
        )
        .sort((left, right) => {
          const leftIsOpen = left.items.length > 0;
          const rightIsOpen = right.items.length > 0;
          if (leftIsOpen !== rightIsOpen) return leftIsOpen ? -1 : 1;

          // Khi cần mở xe mới, thử xe có sức chứa lớn hơn trước.
          if (!leftIsOpen) {
            return (
              right.vehicle.length_cm * right.vehicle.width_cm -
                left.vehicle.length_cm * left.vehicle.width_cm ||
              right.vehicle.payload_limit_kg -
                left.vehicle.payload_limit_kg
            );
          }

          const remainingArea = (bin: VehicleBin) =>
            bin.vehicle.length_cm * bin.vehicle.width_cm -
            [...bin.items, cargo].reduce(
              (total, item) => total + item.length_cm * item.width_cm,
              0,
            );
          const remainingWeight = (bin: VehicleBin) =>
            bin.vehicle.payload_limit_kg -
            [...bin.items, cargo].reduce(
              (total, item) => total + item.weight_kg,
              0,
            );
          return (
            remainingArea(left) - remainingArea(right) ||
            remainingWeight(left) - remainingWeight(right)
          );
        });

      // Hai xe có cùng sức chứa còn lại là hai nhánh tương đương ở bước này.
      const triedEquivalentBins = new Set<string>();
      for (const bin of candidates) {
        const usedArea = bin.items.reduce(
          (total, item) => total + item.length_cm * item.width_cm,
          0,
        );
        const usedWeight = bin.items.reduce(
          (total, item) => total + item.weight_kg,
          0,
        );
        const signature = [
          bin.vehicle.length_cm,
          bin.vehicle.width_cm,
          bin.vehicle.height_cm,
          bin.vehicle.payload_limit_kg - usedWeight,
          bin.vehicle.length_cm * bin.vehicle.width_cm - usedArea,
          ...bin.items.map((item) => `${item.length_cm}x${item.width_cm}`),
        ].join(':');
        if (triedEquivalentBins.has(signature)) continue;
        triedEquivalentBins.add(signature);

        bin.items.push(cargo);
        if (search(cargoIndex + 1)) return true;
        bin.items.pop();
        if (searchLimitReached) return false;
      }
      return false;
    };

    if (search(0)) return { status: 'SOLVED', bins };
    if (searchLimitReached) return { status: 'SEARCH_LIMIT' };
  }

  return { status: 'INFEASIBLE' };
}

/**
 * Chia một đơn vượt sức chứa của mọi xe thành các phần theo kiện nguyên vẹn.
 *
 * Mỗi phần được kiểm tra theo tải, kích thước kiện, diện tích sàn và bố trí 2D
 * không chồng; SpatialValidator vẫn là lớp quyết định cuối cùng về bố trí và đường xếp/dỡ.
 */
export function splitOversizedOrdersAcrossFleet<T extends OptimizerOrder>(
  orders: T[],
  vehicles: OptimizerFleetVehicle[],
): T[] {
  const physicalVehicles = Array.from(
    new Map(
      vehicles.map((vehicle) => [
        vehicle.source_vehicle_id ?? vehicle.id,
        vehicle,
      ]),
    ).values(),
  );

  return orders.flatMap((order) => {
    if (
      order.items.length <= 1 ||
      physicalVehicles.some((vehicle) =>
        cargoSetFitsVehicle(order.items, vehicle),
      )
    ) {
      return [order];
    }

    if (
      order.items.some(
        (cargo) =>
          !physicalVehicles.some((vehicle) => cargoFitsVehicle(cargo, vehicle)),
      )
    ) {
      return [order];
    }

    const allocation = allocateCargoToPhysicalVehicles(
      order.items,
      physicalVehicles,
    );
    if (allocation.status === 'SEARCH_LIMIT') {
      throw new Error(
        `Không thể chứng minh cách chia kiện cho đơn ${order.order_number} trong giới hạn tìm kiếm`,
      );
    }
    if (allocation.status === 'INFEASIBLE') return [order];

    const usedBins = allocation.bins.filter((bin) => bin.items.length > 0);
    if (usedBins.length <= 1) return [order];

    return usedBins.map((bin, index) => {
      const allocationId = `${order.id}::split:${index + 1}`;
      const share = bin.items.length / order.items.length;
      const primaryVehicleId = bin.vehicle.source_vehicle_id ?? bin.vehicle.id;
      const compatibleVehicleIds = Array.from(
        new Set([
          primaryVehicleId,
          ...physicalVehicles
            .filter((vehicle) => cargoSetFitsVehicle(bin.items, vehicle))
            .map((vehicle) => vehicle.source_vehicle_id ?? vehicle.id),
        ]),
      );
      return {
        ...order,
        id: allocationId,
        source_order_id: order.source_order_id ?? order.id,
        source_order_number: order.source_order_number ?? order.order_number,
        split_group_id: order.source_order_id ?? order.id,
        allowed_source_vehicle_ids: compatibleVehicleIds,
        order_number: `${order.order_number} (${index + 1}/${usedBins.length})`,
        pickup_location: {
          ...order.pickup_location,
          id: `${order.pickup_location.id}::split:${index + 1}`,
          source_location_id:
            order.pickup_location.source_location_id ??
            order.pickup_location.id,
        },
        delivery_location: {
          ...order.delivery_location,
          id: `${order.delivery_location.id}::split:${index + 1}`,
          source_location_id:
            order.delivery_location.source_location_id ??
            order.delivery_location.id,
        },
        items: bin.items,
        order_value_vnd: Math.round(order.order_value_vnd * share),
      };
    });
  });
}
