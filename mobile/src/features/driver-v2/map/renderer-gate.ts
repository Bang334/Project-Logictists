export function canLoadMapRenderer(runtime: {
  driverFixture: boolean;
  driverQaRelease?: boolean;
  android: boolean;
  storeClient: boolean;
  applicationId?: string;
  hasNativeMap: () => boolean;
}) {
  const approvedPackage =
    (runtime.driverFixture && runtime.applicationId === "com.smarttms.driver.dv5qa") ||
    (runtime.driverQaRelease && runtime.applicationId === "com.smarttms.driver.releaseqa");
  return Boolean(approvedPackage) && runtime.android && !runtime.storeClient && runtime.hasNativeMap();
}
