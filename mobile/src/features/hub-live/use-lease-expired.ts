import { useEffect, useState } from "react";
import { AppState } from "react-native";

export function useLeaseExpired(expiresAt?: string) {
  const [now, setNow] = useState(() => Date.now());
  const deadline = expiresAt === undefined ? undefined : Date.parse(expiresAt);
  useEffect(() => {
    if (!deadline) return;
    const tick = () => setNow(Date.now());
    const delay = deadline - Date.now();
    const timer = deadline > now ? setTimeout(tick, Math.max(0, Math.min(2147483647, delay + 1))) : undefined;
    const listener = AppState.addEventListener("change", state => { if (state === "active") tick(); });
    return () => { clearTimeout(timer); listener.remove(); };
  }, [deadline, now]);
  return deadline !== undefined && !(deadline > now);
}
