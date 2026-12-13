import { applicationId } from "expo-application";
import Constants from "expo-constants";
import * as N from "expo-notifications";
import storage from "expo-sqlite/kv-store";
import { AppState } from "react-native";
import { driverPush, taskEvent, type PushOptions } from "./driver-push";

export function listenDriverPush(options: PushOptions) {
  const projectId = Constants.expoConfig?.extra?.eas?.projectId;
  const app = applicationId;
  if (!options.isCurrent() || app !== "com.smarttms.driver.pushqa" || !projectId ||
      (Constants.easConfig?.projectId && Constants.easConfig.projectId !== projectId)) return;
  const key = "push-events:" + projectId + ":" + options.scope.driverId;
  const session = driverPush(options, {
    read: () => JSON.parse(storage.getItemSync(key) ?? "[]"),
    save: ids => storage.setItemSync(key, JSON.stringify(ids)),
  });
  N.setNotificationHandler({ handleNotification: async notification => {
    const show = session.valid() && !!taskEvent(notification.request.content.data);
    return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
  } });
  function respond(response: N.NotificationResponse) {
    if (response.actionIdentifier !== N.DEFAULT_ACTION_IDENTIFIER || !session.valid()) return;
    const request = response.notification.request;
    void session.tap(request.content.data).then(() => {
      if (session.valid() && N.getLastNotificationResponse()?.notification.request.identifier === request.identifier)
        N.clearLastNotificationResponse();
    }).catch(() => undefined);
  }
  const taps = N.addNotificationResponseReceivedListener(respond);
  const cold = N.getLastNotificationResponse();
  if (cold) respond(cold);

  let generation = 0;
  async function register(devicePushToken?: N.DevicePushToken) {
    const ticket = ++generation;
    if (!session.valid() || !options.binding || !(await N.getPermissionsAsync()).granted) return;
    if (!session.valid() || ticket !== generation) return;
    const token = await N.getExpoPushTokenAsync({ projectId, applicationId: app!, devicePushToken });
    if (ticket === generation) await session.sync({ projectId, applicationId: app!, token: token.data });
  }
  let ready = false;
  async function enable() {
    if (!options.binding || !session.valid()) return;
    await N.setNotificationChannelAsync("transport-tasks", {
      name: "Nhiệm vụ vận tải", importance: N.AndroidImportance.HIGH, lockscreenVisibility: N.AndroidNotificationVisibility.PRIVATE,
    });
    const permission = await N.getPermissionsAsync();
    if (session.valid() && !permission.granted && permission.canAskAgain) await N.requestPermissionsAsync();
    ready = true;
    await register();
  }
  void enable().catch(() => undefined);
  const rotate = N.addPushTokenListener(token => { if (ready) void register(token).catch(() => undefined); });
  const resume = AppState.addEventListener("change", state => {
    if (state === "active" && ready) void register().catch(() => undefined);
  });
  return async () => {
    const revoke = session.stop();
    taps.remove();
    rotate.remove();
    resume.remove();
    N.setNotificationHandler(null);
    N.clearLastNotificationResponse();
    await revoke;
  };
}
