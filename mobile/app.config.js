const withQaAndroidRelease = require("./with-qa-android-release");

module.exports = ({ config }) => {
  if (process.env.SMART_TMS_ANDROID_QA_ROLE !== undefined) return withQaAndroidRelease(config);
  if (process.env.SMART_TMS_DV5B_NATIVE_BUILD !== "1") return config;
  return {
    ...config,
    name: "Smart TMS DV5 GPS QA",
    scheme: "smart-tms-dv5qa",
    android: {
      ...config.android,
      package: "com.smarttms.driver.dv5qa",
      permissions: [...(config.android?.permissions ?? []), "android.permission.POST_NOTIFICATIONS",
        "android.permission.RECEIVE_BOOT_COMPLETED"],
      allowBackup: false,
    },
    plugins: [
      ...(config.plugins ?? []),
      ["expo-location", {
        isAndroidBackgroundLocationEnabled: true,
        isAndroidForegroundServiceEnabled: true,
      }],
      ["expo-dev-client", { addGeneratedScheme: false }],
      ...(process.env.SMART_TMS_DV7_NATIVE_BUILD === "1" ? [["expo-camera", {
        recordAudioAndroid: false, barcodeScannerEnabled: false,
      }]] : []),
      ...(process.env.SMART_TMS_DV6_NATIVE_BUILD === "1" ? ["@maplibre/maplibre-react-native"] : []),
    ],
  };
};
