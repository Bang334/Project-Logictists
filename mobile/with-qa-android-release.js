const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

function withLoopbackHttp(config) {
  config = withAndroidManifest(config, value => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(value.modResults);
    application.$["android:networkSecurityConfig"] = "@xml/smart_tms_qa_network_security";
    return value;
  });
  return withDangerousMod(config, ["android", value => {
    const xml = join(value.modRequest.platformProjectRoot, "app", "src", "main", "res", "xml");
    mkdirSync(xml, { recursive: true });
    writeFileSync(join(xml, "smart_tms_qa_network_security.xml"), `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="false" />
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">127.0.0.1</domain>
    </domain-config>
</network-security-config>
`);
    return value;
  }]);
}

module.exports = config => {
  const role = process.env.SMART_TMS_ANDROID_QA_ROLE;
  const channel = process.env.SMART_TMS_ANDROID_QA_CHANNEL;
  const origin = process.env.EXPO_PUBLIC_API_URL;
  if (role !== "shop" && role !== "driver") throw new Error("Invalid Smart TMS Android QA role");
  const team = channel === "team";
  const review = channel === "review" && role === "shop";
  if ((channel !== undefined && channel !== "v6" && !review && !team) || channel !== process.env.EXPO_PUBLIC_ANDROID_QA_CHANNEL) {
    throw new Error("Android QA requires a matching build channel");
  }
  if (process.env.EXPO_PUBLIC_ANDROID_QA_ROLE !== role || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin ?? "") ||
      Number(origin.split(":").at(-1)) > 65535) {
    throw new Error("Android QA requires matching role and a loopback HTTP port");
  }
  if (["EXPO_PUBLIC_HUB_LIVE", "EXPO_PUBLIC_SHOP_LIVE", "EXPO_PUBLIC_DRIVER_LIVE",
    "EXPO_PUBLIC_SHOP_FIXTURE", "EXPO_PUBLIC_DRIVER_V2_FIXTURE", "EXPO_PUBLIC_DRIVER_V2_BACKGROUND_QA",
    "EXPO_PUBLIC_DRIVER_V2_EVIDENCE_HTTP_QA"].some(key => process.env[key] === "1")) {
    throw new Error("Legacy live, diagnostics and fixture flags cannot be enabled in Android QA release");
  }
  const driver = role === "driver";
  const v6 = channel === "v6";
  const suffix = team ? "" : review ? "-review-qa" : v6 ? "-v6-qa" : "-qa";
  const result = withLoopbackHttp({
    ...config,
    name: (driver ? "Smart TMS Driver" : "Smart TMS Shop") + (team ? "" : review ? " Review QA" : v6 ? " v6 QA" : " QA"),
    slug: "smart-tms-" + role + suffix,
    icon: driver ? "./assets/qa-release-driver.png" : "./assets/qa-release-shop.png",
    scheme: "smart-tms-" + role + suffix,
    updates: { ...config.updates, enabled: false },
    extra: { ...config.extra, androidQaRole: role, androidQaOrigin: origin, ...(team || v6 || review ? { androidQaChannel: channel } : {}) },
    android: {
      ...config.android,
      package: "com.smarttms." + role + (team ? "" : review ? ".reviewqa" : v6 ? ".v6qa" : ".releaseqa"),
      versionCode: team ? (driver ? 15 : 13) : review ? 7 : v6 ? 6 : 4,
      allowBackup: false,
      adaptiveIcon: { foregroundImage: driver ? "./assets/qa-release-driver.png" : "./assets/qa-release-shop.png",
        backgroundColor: driver ? "#172D74" : "#0E5475" },
      permissions: driver ? ["android.permission.POST_NOTIFICATIONS", "android.permission.RECEIVE_BOOT_COMPLETED"] :
        team ? ["android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION"] : [],
      blockedPermissions: driver ? ["android.permission.WRITE_EXTERNAL_STORAGE", "android.permission.READ_EXTERNAL_STORAGE", "android.permission.RECORD_AUDIO"] :
        ["android.permission.WRITE_EXTERNAL_STORAGE", "android.permission.READ_EXTERNAL_STORAGE", "android.permission.CAMERA", "android.permission.RECORD_AUDIO",
          ...(team ? [] : ["android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION"]), "android.permission.ACCESS_BACKGROUND_LOCATION",
          "android.permission.FOREGROUND_SERVICE_LOCATION", "android.permission.POST_NOTIFICATIONS"],
    },
    plugins: [
      ...(config.plugins ?? []),
      ["expo-dev-client", { addGeneratedScheme: false }],
      "@maplibre/maplibre-react-native",
      ...(driver ? [
        ["expo-location", { isAndroidBackgroundLocationEnabled: true, isAndroidForegroundServiceEnabled: true }],
        ["expo-camera", { recordAudioAndroid: false, barcodeScannerEnabled: false }],
      ] : []),
    ],
  });
  return result;
};
