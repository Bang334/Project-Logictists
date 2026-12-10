import { useCallback, useState } from "react";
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
) {
  const { state, expire } = useShopFixture();
  const session = state.phase === "ACTIVE" ? state.session : null;
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    session: ShopFixtureSession; key: string; revision: number; outcome: Outcome<T>;
  }>();

  useFocusEffect(useCallback(() => {
    if (!session) return;
    let current = true, fetching = false;
    const read = () => {
      if (fetching) return;
      fetching = true;
      void load(session).then(data => {
        if (current) setResult({ session, key, revision, outcome: { data } });
      }, (error: unknown) => {
        if (!current) return;
        if (error instanceof ShopFixtureError && error.code === "SESSION_EXPIRED") { expire(session); return; }
        const notFound = error instanceof ShopFixtureError && error.code === "ORDER_NOT_FOUND";
        setResult({ session, key, revision, outcome: {
          notFound, message: notFound ? fixtureErrorText.ORDER_NOT_FOUND : fixtureErrorText.ORDERS_UNAVAILABLE,
        } });
      }).finally(() => { fetching = false; });
    };
    read();
    if (pollMs === undefined) return () => { current = false; };
    const timer = setInterval(() => { if (AppState.currentState === "active") read(); }, pollMs);
    const listener = AppState.addEventListener("change", state => {
      if (state === "active") {
        setResult(previous => previous?.session === session && previous.key === key ? undefined : previous);
        read();
      }
    });
    return () => { current = false; clearInterval(timer); listener.remove(); };
  }, [session, key, revision, load, expire, pollMs]));

  const saved = result?.session === session && result.key === key ? result : undefined;
  const loading = !saved || saved.revision !== revision;
  const outcome = saved?.outcome;
  return { loading, outcome, reload: () => setRevision(current => current + 1) };
}
