import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { object, text, time } from "./checks";
import type { HubSession } from "./transport";

export type SavedSession = {
  accessToken: string;
  expiresAt: string;
  userId: string;
  scopeId: string;
  role: "CUSTOMER" | "DRIVER";
};

// Only the two standalone apps can resume. A stored token never grants access
// without a new profile and a fresh check of the selected customer/driver.
export function teamSession(role: SavedSession["role"], authority: string) {
  const config = Constants.expoConfig;
  const app = role === "CUSTOMER" ? "shop" : "driver";
  const enabled = config?.extra?.androidQaChannel === "team" && config.android?.package === "com.smarttms." + app;
  const key = "smarttms.team." + role;
  function write(value: string) {
    if (!enabled) return;
    try {
      SecureStore.setItem(key, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    } catch {
      // Never fall back to plaintext storage.
      void SecureStore.deleteItemAsync(key).catch(() => undefined);
    }
  }
  return {
    clear: () => write(""),
    save(auth: HubSession, scopeId: string) {
      if (auth.user.role !== role) return;
      write(JSON.stringify({ authority, role, scopeId, userId: auth.user.id,
        expiresAt: auth.expiresAt, accessToken: auth.accessToken }));
    },
    read(strictStorage = false): SavedSession | undefined {
      if (!enabled) return;
      let stored: string | null;
      try { stored = SecureStore.getItem(key); }
      catch {
        if (strictStorage) throw new Error("SESSION_STORAGE_UNAVAILABLE");
        return;
      }
      try {
        if (!stored) return;
        const row = object(JSON.parse(stored));
        const expiresAt = time(row.expiresAt);
        if (row.role === role && row.authority === authority && Date.parse(expiresAt) > Date.now()) {
          return { role, expiresAt, userId: text(row.userId), scopeId: text(row.scopeId), accessToken: text(row.accessToken) };
        }
      } catch { /* Unreadable or invalid session: require interactive login. */ }
      write("");
    },
  };
}
