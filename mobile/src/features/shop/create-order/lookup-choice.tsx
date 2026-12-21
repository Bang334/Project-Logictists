import { createContext, useContext, useState, useSyncExternalStore } from "react";
import { Text } from "react-native";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { ShopButton, ShopCard, styles } from "../shop-ui";

const Lookup = createContext(false);
export const useLookupEnabled = () => useContext(Lookup);
const listeners = new Set<() => void>();
const overrides = new Map<string, boolean>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function LookupChoice({ user, shop, account, children }: {
  user: string; shop: string; account?: boolean; children?: React.ReactNode;
}) {
  const scope = JSON.stringify([Constants.expoConfig?.extra?.androidQaOrigin, user, shop]);
  const key = "shop.lookup.v1." + [...scope].map(c => c.codePointAt(0)!.toString(16)).join(".");
  const [error, setError] = useState(false);
  const enabled = useSyncExternalStore(subscribe, () => {
    if (overrides.has(key)) return overrides.get(key);
    try {
      const value = SecureStore.getItem(key);
      return value == null || value === "on";
    } catch { return false; }
  });
  function choose(allow: boolean) {
    try {
      SecureStore.setItem(key, allow ? "on" : "off", { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
      overrides.delete(key);
      setError(false);
    } catch {
      overrides.set(key, false);
      setError(true);
    }
    listeners.forEach(notify => notify());
  }
  return <Lookup.Provider value={enabled === true}>
    {account && <ShopCard>
      <Text style={styles.heading}>Gợi ý địa chỉ</Text>
      <Text style={styles.meta}>Khi bật, VIETMAP nhận nội dung tìm kiếm và vị trí bạn chọn để gợi ý địa chỉ.</Text>
      {error && <Text accessibilityRole="alert" style={styles.meta}>Chưa lưu được lựa chọn. Hãy thử lại.</Text>}
      <ShopButton label={enabled ? "Tắt gợi ý" : "Bật gợi ý"} onPress={() => choose(!enabled)} />
    </ShopCard>}
    {children}
  </Lookup.Provider>;
}
