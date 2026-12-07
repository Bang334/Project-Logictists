import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { PropsWithChildren } from "react";
import { AppState } from "react-native";
import { createShopFixtureRepository, fixtureErrorText, ShopFixtureError } from "./fixture-repository";
import type { ShopFixtureRepository, ShopFixtureSession } from "./fixture-repository";

type SessionState =
  | { phase: "ANONYMOUS"; message?: string }
  | { phase: "SIGNING_IN" }
  | { phase: "ACTIVE"; session: ShopFixtureSession };
interface ShopSessionValue {
  state: SessionState;
  repository: ShopFixtureRepository;
  signIn(username: string, password: string): Promise<void>;
  logout(): void;
  expire(session: ShopFixtureSession): void;
}
const ShopSessionContext = createContext<ShopSessionValue | null>(null);

export function ShopFixtureProvider({ children, repository }: PropsWithChildren<{ repository?: ShopFixtureRepository }>) {
  const [fixture] = useState(() => repository ?? createShopFixtureRepository());
  const [state, setState] = useState<SessionState>({ phase: "ANONYMOUS" });
  const active = useRef<ShopFixtureSession | null>(null);
  const signingIn = useRef(false);
  const generation = useRef(0);
  const expire = useCallback((session: ShopFixtureSession) => {
    if (session !== active.current) return;
    active.current = null;
    fixture.logout(session);
    setState({ phase: "ANONYMOUS", message: fixtureErrorText.SESSION_EXPIRED });
  }, [fixture]);

  useEffect(() => () => {
    generation.current++;
    signingIn.current = false;
    if (active.current) fixture.logout(active.current);
    active.current = null;
  }, [fixture]);

  const session = state.phase === "ACTIVE" ? state.session : null;
  useEffect(() => {
    if (!session) return;
    const verifyExpiry = () => {
      if (Date.now() >= session.expiresAt) expire(session);
    };
    const timeout = setTimeout(verifyExpiry, Math.max(0, session.expiresAt - Date.now()));
    const subscription = AppState.addEventListener("change", status => {
      if (status === "active") verifyExpiry();
    });
    return () => { clearTimeout(timeout); subscription.remove(); };
  }, [expire, session]);

  async function signIn(username: string, password: string) {
    if (signingIn.current || active.current) return;
    signingIn.current = true;
    const request = ++generation.current;
    setState({ phase: "SIGNING_IN" });
    try {
      const signedIn = await fixture.signIn(username, password);
      if (generation.current !== request) { fixture.logout(signedIn); return; }
      active.current = signedIn;
      setState({ phase: "ACTIVE", session: signedIn });
    } catch (error) {
      if (generation.current === request) setState({
        phase: "ANONYMOUS",
        message: error instanceof ShopFixtureError ? error.message : "Không thể kiểm tra phiên fixture.",
      });
    } finally {
      if (generation.current === request) signingIn.current = false;
    }
  }

  function logout() {
    generation.current++;
    signingIn.current = false;
    if (active.current) fixture.logout(active.current);
    active.current = null;
    setState({ phase: "ANONYMOUS" });
  }

  return <ShopSessionContext.Provider value={{ state, repository: fixture, signIn, logout, expire }}>
    {children}
  </ShopSessionContext.Provider>;
}

export function useShopFixture() {
  const context = useContext(ShopSessionContext);
  if (!context) throw new Error("Shop fixture provider is missing");
  return context;
}
