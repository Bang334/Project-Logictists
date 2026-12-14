import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";

export function useForegroundRefresh(enabled: boolean, refresh: (signal: AbortSignal) => void, refreshOnFocus = false) {
  const latestRefresh = useRef(refresh);
  useEffect(() => { latestRefresh.current = refresh; }, [refresh]);

  useFocusEffect(useCallback(() => {
    if (!enabled) return;
    const scope = new AbortController();
    const refreshIfActive = () => {
      if (AppState.currentState === "active") latestRefresh.current(scope.signal);
    };
    if (refreshOnFocus) refreshIfActive();
    const timer = setInterval(refreshIfActive, 15_000);
    const subscription = AppState.addEventListener("change", state => {
      if (state === "active") refreshIfActive();
    });
    return () => { scope.abort(); clearInterval(timer); subscription.remove(); };
  }, [enabled, refreshOnFocus]));
}
