export interface PackageMeasurements {
    lengthMm: number;
    widthMm: number;
    heightMm: number;
    weightG: bigint;
}
export declare function packageTotals(packages: readonly PackageMeasurements[]): {
    totalPackages: number;
    weightG: bigint;
    volumeMm3: bigint;
};
export declare function serializePackageTotals(packages: readonly PackageMeasurements[]): {
    totalPackages: number;
    totalWeightG: string;
    totalVolumeMm3: string;
};
