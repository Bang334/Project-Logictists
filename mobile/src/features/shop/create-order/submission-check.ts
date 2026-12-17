import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { validOrderId } from "../order-management/order-projections";

// Keep only an opaque reconciliation reference. Never store an address, body or auth token.
type Marker = { attempt: string; orderId?: string };
export function submissionCheck(authority: string, user: string, customer: string) {
  const cfg = Constants.expoConfig;
  const enabled = cfg?.extra?.androidQaChannel === "team" && cfg.android?.package === "com.smarttms.shop";
  const scope = JSON.stringify([authority,user,customer]);
  const key = "smarttms.shop.submission." + [...scope].map(c => c.codePointAt(0)!.toString(16)).join(".");
  function read(): Marker | undefined {
    if (!enabled) return;
    const raw = SecureStore.getItem(key);
    if (!raw) return;
    const value = JSON.parse(raw);
    if (typeof value?.attempt !== "string" || (value.orderId !== undefined && !validOrderId(value.orderId)))
      throw new Error("INVALID_SUBMISSION_MARKER");
    return value;
  }
  function store(value: string) {
    if (enabled) SecureStore.setItem(key,value,{keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY});
  }
  return {
    read,
    mark(attempt: string, orderId?: string) {
      const current = read();
      if (current && current.attempt !== attempt) throw new Error("UNRESOLVED_SUBMISSION");
      store(JSON.stringify({attempt,orderId:orderId ?? current?.orderId}));
    },
    clear(attempt: string) {
      if (read()?.attempt === attempt) store("");
    },
  };
}
