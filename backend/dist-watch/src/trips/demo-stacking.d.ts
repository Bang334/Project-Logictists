import type { Package } from '@prisma/client';
import type { FleetOptimizationResult } from './optimizer-contract';
export declare function readDemoStackingPolicy(config: Record<string, unknown>): {
    max_tiers: number;
    lift_clearance_cm: number;
    owner_mode: string;
    max_top_load_percent: number;
} | undefined;
type Placements = FleetOptimizationResult['routes'][number]['spatial_validation']['step_states'][number]['placed_items'];
type StackPackage = Pick<Package, 'id' | 'allowUpperTier' | 'cargoKind' | 'noTopLoadRequested' | 'maxTopLoadG' | 'weightG'>;
export declare function matchesDemoStackingPolicy(current: ReturnType<typeof readDemoStackingPolicy>, saved: unknown): boolean;
export declare function assertDemoStackSupports(placements: Placements, packageByCargoId: ReadonlyMap<string, StackPackage>, customerByPackageId: ReadonlyMap<string, string>, heightMm: number, policy: ReturnType<typeof readDemoStackingPolicy>): undefined;
export {};
