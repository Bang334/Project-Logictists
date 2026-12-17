import { useCallback, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { AppState } from "react-native";
import { ShopFixtureError, fixtureErrorText } from "../fixture-repository";
import type { ShopFixtureSession } from "../fixture-repository";
import { useShopFixture } from "../shop-session";

type Outcome<T> = { data: T } | { message: string; notFound: boolean };

export function useOrderRead<T>(
  key: string,
  load: (session: ShopFixtureSession) => Promise<T>,
  pollMs?: number,
  paused = false,
  retainOnError?: (data: T) => boolean,
  settled?: (data: T) => boolean,
) {
  const { state, expire } = useShopFixture();
  const session = state.phase === "ACTIVE" ? state.session : null;
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    session: ShopFixtureSession; key: string; revision: number; stale?: boolean; outcome: Outcome<T>;
  }>();

  const inFlight = useRef<Promise<void> | undefined>(undefined);
  useFocusEffect(useCallback(() => {
    if (!session || paused) return;
    let current = true, active = !pollMs || AppState.currentState !== "background" && AppState.currentState !== "inactive";
    let epoch = 0;
    let terminal = false;
    const read = (immediate = false) => {
      if (!current || !active || (terminal && !immediate)) return;
      const token = epoch;
      if (inFlight.current) {
        if (immediate) void inFlight.current.then(() => { if (token === epoch) read(); });
        return;
      }
      inFlight.current = load(session).then(data => {
        if (current && active && token === epoch) {
          terminal = !!settled?.(data);
          setResult({ session, key, revision, outcome: { data } });
        }
      }, (error: unknown) => {
        if (!current || !active || token !== epoch) return;
        if (error instanceof ShopFixtureError && error.code === "SESSION_EXPIRED") { expire(session); return; }
        const notFound = error instanceof ShopFixtureError && ["ORDER_NOT_FOUND", "NO_SHOP_ACCESS"].includes(error.code);
        setResult(previous => !notFound && previous?.session === session && previous.key === key &&
          "data" in previous.outcome && retainOnError?.(previous.outcome.data)
          ? { ...previous, revision, stale: true }
          : { session, key, revision, outcome: {
          notFound, message: notFound ? fixtureErrorText.ORDER_NOT_FOUND : fixtureErrorText.ORDERS_UNAVAILABLE,
        } });
      }).finally(() => { inFlight.current = undefined; });
    };
    read(true);
    if (pollMs === undefined) return () => { current = false; };
    const timer = setInterval(() => read(), pollMs);
    const listener = AppState.addEventListener("change", state => {
      active = state === "active";
      epoch++;
      if (active) read(true);
    });
    return () => { current = false; clearInterval(timer); listener.remove(); };
  }, [session, key, revision, load, expire, pollMs, paused, retainOnError, settled]));

  const saved = result?.session === session && result.key === key ? result : undefined;
  const loading = !saved || saved.revision !== revision;
  const outcome = saved?.outcome;
  return { loading, outcome, ...(saved?.stale ? { stale: true } : {}), reload: () => setRevision(current => current + 1) };
}
