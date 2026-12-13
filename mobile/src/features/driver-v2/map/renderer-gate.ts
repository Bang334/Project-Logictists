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
    (runtime.driverQaRelease && ["com.smarttms.driver", "com.smarttms.driver.releaseqa", "com.smarttms.driver.v6qa"].includes(runtime.applicationId ?? ""));
  return Boolean(approvedPackage) && runtime.android && !runtime.storeClient && runtime.hasNativeMap();
}
