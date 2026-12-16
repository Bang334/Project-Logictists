export declare const TOP_LOAD_PROTECTION_CHARGE = "TOP_LOAD_PROTECTION";
export declare function readTopLoadProtectionFee(config: Record<string, unknown>): number | undefined;
type ProtectionItem = {
    packages: Array<{
        cargoKind?: string;
        noTopLoadRequested?: boolean;
        maxTopLoadG?: number | null;
    }>;
};
export declare function hasOptionalTopLoadProtection(items: ProtectionItem[]): boolean;
export {};
