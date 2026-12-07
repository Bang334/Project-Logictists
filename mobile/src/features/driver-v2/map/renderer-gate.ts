export function canLoadMapRenderer(runtime: {
  driverFixture: boolean;
  android: boolean;
  storeClient: boolean;
  applicationId?: string;
  hasNativeMap: () => boolean;
}) {
  return runtime.driverFixture && runtime.android && !runtime.storeClient &&
    runtime.applicationId === "com.smarttms.driver.dv5qa" && runtime.hasNativeMap();
}
