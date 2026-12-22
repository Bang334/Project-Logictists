import type { OrderLineInput } from '../types/orders';
import { isFloorRotationLocked } from './packageOrientation';

export function prepareHubOrderItems(items: OrderLineInput[], { includeTopLoad = true } = {}): OrderLineInput[] {
  return items.map(item => ({
    id: item.id, sku: item.sku, description: item.description, packageType: item.packageType,
    packages: item.packages.map(pkg => ({
      id: pkg.id, lengthMm: pkg.lengthMm, widthMm: pkg.widthMm, heightMm: pkg.heightMm, weightG: String(pkg.weightG),
      cargoKind: pkg.cargoKind, allowUpperTier: pkg.cargoKind === 'STANDARD' && !!pkg.allowUpperTier,
      noTopLoadRequested: pkg.cargoKind === 'STANDARD' && !!pkg.noTopLoadRequested,
      ...(includeTopLoad ? { maxTopLoadG: pkg.cargoKind === 'STANDARD' ? pkg.maxTopLoadG ?? null : null } : {}),
      allowedOrientations: isFloorRotationLocked(pkg.allowedOrientations) ? ['LWH'] : null,
    })),
  }));
}
