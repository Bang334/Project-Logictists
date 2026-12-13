function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function millimeters(value: unknown) {
  const result = typeof value === 'number' ? Math.round(value * 10) : NaN;
  return Number.isSafeInteger(result) ? result : null;
}

export function driverAccessPaths(value: unknown, packageIds: ReadonlySet<string>) {
  if (!Array.isArray(value)) return [];
  return value.flatMap(raw => {
    const path = record(raw);
    if (!path) return [];
    const { item_id: packageId, is_clear: isClear, points, blocker_item_ids: blockers } = path;
    if (typeof packageId !== 'string' || !packageIds.has(packageId) || typeof isClear !== 'boolean' ||
        !Array.isArray(points) || !Array.isArray(blockers) ||
        !blockers.every(id => typeof id === 'string' && packageIds.has(id))) return [];
    const pointsMm = points.flatMap(rawPoint => {
      const point = record(rawPoint);
      if (!point) return [];
      const xMm = millimeters(point.x);
      const yMm = millimeters(point.y);
      const zMm = millimeters(point.z ?? 0);
      if (xMm === null || yMm === null || zMm === null || xMm < 0 || yMm < 0 || zMm < 0) return [];
      return [{ xMm, yMm, zMm }];
    });
    if (pointsMm.length !== points.length || (isClear && !pointsMm.length)) return [];
    return [{ packageId, isClear, points: pointsMm, blockerPackageIds: blockers as string[] }];
  });
}

export function driverLoadPlanDetails(validation: unknown, handlingPath: unknown, packageIds: ReadonlySet<string>) {
  const data = record(validation);
  const balance = record(data?.weight_balance);
  const status = balance?.status;
  const weightBalance = balance && (status === 'EMPTY' || status === 'BALANCED' || status === 'MODERATE' || status === 'IMBALANCED')
    ? {
        status,
        cgXMm: millimeters(balance.cg_x_cm),
        cgYMm: millimeters(balance.cg_y_cm),
        lateralImbalancePercent: finite(balance.lateral_imbalance_percent),
        longitudinalImbalancePercent: finite(balance.longitudinal_imbalance_percent),
        totalWeightKg: finite(balance.total_weight_kg),
      }
    : null;
  const sequence = data?.unload_sequence;
  const unload = driverAccessPaths(data?.unload_paths, packageIds);
  return {
    accessPaths: driverAccessPaths(handlingPath, packageIds),
    unloadPaths: Array.isArray(sequence) && unload.length === sequence.length &&
      unload.every((path, index) => path.isClear && path.packageId === sequence[index]) ? unload : [],
    weightBalance,
  };
}

function finite(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
