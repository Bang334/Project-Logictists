import { requireOptionalNativeModule } from "expo";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { Platform, Text } from "react-native";
import { Action, Screen, styles } from "../../../driver-readonly/ui";
import { fixtureMode } from "../../../features/fixture-mode";
import { useDriverV2Session } from "../../../features/driver-v2/session";

export default function EvidenceRoute() {
  const router = useRouter();
  const { id, task } = useLocalSearchParams<{ id: string; task?: string }>();
  const { session, repository } = useDriverV2Session();
  if (fixtureMode() !== "DRIVER_V2" || !session) return <Redirect href="/" />;
  const back = () => router.canGoBack() ? router.back() : router.replace("/driver-v2");
  const fail = (text: string) => <Screen title="Ảnh bàn giao">
    <Action label="Quay lại" onPress={back} />
    <Text style={styles.body}>{text}</Text>
  </Screen>;
  if (typeof id !== "string") return fail("Không tìm thấy phân công.");
  let targets: ReturnType<typeof repository.evidenceTasks>;
  try { targets = repository.evidenceTasks(session, id); }
  catch { return fail("Không tìm thấy phân công."); }
  if (!targets.length || (task !== undefined && !targets.some(row => row.taskId === task))) {
    return fail("Không tìm thấy nhiệm vụ bàn giao.");
  }
  if (Platform.OS !== "android" || !requireOptionalNativeModule("ExpoCamera") ||
    !requireOptionalNativeModule("FileSystem") || !requireOptionalNativeModule("ExpoSQLite")) {
    return fail("Bản QA này chưa hỗ trợ camera và lưu ảnh trên thiết bị.");
  }
  // The native adapter is evaluated only in this authorized Android fixture route.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { EvidenceScreen } = require("../../../features/driver-v2/evidence/native-screen") as
    typeof import("../../../features/driver-v2/evidence/native-screen");
  return <EvidenceScreen key={JSON.stringify([session.generation, id, task])} id={id}
    initialTask={task} targets={targets} back={back} />;
}
