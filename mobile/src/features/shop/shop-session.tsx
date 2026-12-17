import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { PropsWithChildren } from "react";
import { AppState } from "react-native";
import { createShopFixtureRepository, fixtureErrorText, ShopFixtureError } from "./fixture-repository";
import type { ShopFixtureRepository, ShopFixtureSession } from "./fixture-repository";

type SessionState =
  | { phase: "ANONYMOUS"; message?: string }
  | { phase: "SIGNING_IN" }
  | { phase: "CHOOSE_SHOP"; selection: ShopSelection }
  | { phase: "ACTIVE"; session: ShopFixtureSession };
export type ShopSelection = {
  customers: readonly { id: string; code: string; name: string }[];
  choose(id: string): ShopFixtureSession;
  cancel(): void;
};
export type ShopRepository = Omit<ShopFixtureRepository, "signIn"> & {
  signIn(username: string, password: string): Promise<ShopFixtureSession | ShopSelection>;
  live?: true;
  registerShop?: import("../hub-live/transport").HubTransport["registerShop"];
  changeShopPassword?(session: ShopFixtureSession, current: string, next: string): Promise<void>;
  submissionCheck?(session:ShopFixtureSession): ReturnType<typeof import("./create-order/submission-check").submissionCheck>;
  lookupFor?(session: ShopFixtureSession): import("./create-order/address-provider").AddressProvider;
  addressProvider?: import("./create-order/address-provider").AddressProvider;
  geocode?(session: ShopFixtureSession, address: string): Promise<unknown>;
  restore?(): Promise<ShopFixtureSession | ShopSelection> | undefined;
  resumeSubmit?(session: ShopFixtureSession, id: string, version: number, key: string): Promise<void>;
  editDraft?(session: ShopFixtureSession, id: string, version: number): import("./create-order/draft").ShopDraft;
  refreshCatalog?(session: ShopFixtureSession): Promise<ReturnType<ShopFixtureRepository["hubCatalog"]>>;
  decideIntake?(session: ShopFixtureSession, orderId: string, input: import("../hub-live/shop-intake").IntakeCommand, key: string, receipt: string): Promise<void>;
  cancelDraft?(session:ShopFixtureSession,id:string,version:number,reason:string,key:string):Promise<void>;
  confirmService?(session: ShopFixtureSession, orderId: string, version: number, fee: number, key: string, estimate?: number | null): Promise<void>;
};
interface ShopSessionValue {
  state: SessionState;
  repository: ShopRepository;
  signIn(username: string, password: string): Promise<void>;
  chooseShop(id: string): void;
  passwordChanged(session: ShopFixtureSession): void;
  logout(): void;
  expire(session: ShopFixtureSession): void;
}
const ShopSessionContext = createContext<ShopSessionValue | null>(null);

export function ShopFixtureProvider({ children, repository }: PropsWithChildren<{ repository?: ShopRepository }>) {
  const [fixture] = useState<ShopRepository>(() => repository ?? createShopFixtureRepository());
  const [state, setState] = useState<SessionState>({ phase: "ANONYMOUS" });
  const active = useRef<ShopFixtureSession | null>(null);
  const signingIn = useRef(false);
  const choice = useRef<ShopSelection | null>(null);
  const generation = useRef(0);
  const expire = useCallback((session: ShopFixtureSession) => {
    if (session !== active.current) return;
    active.current = null;
    fixture.logout(session);
    setState({ phase: "ANONYMOUS", message: fixtureErrorText.SESSION_EXPIRED });
  }, [fixture]);

  const authenticate = useCallback(async (result: Promise<ShopFixtureSession | ShopSelection>) => {
    signingIn.current = true;
    const request = ++generation.current;
    setState({ phase: "SIGNING_IN" });
    try {
      const signedIn = await result;
      if ("choose" in signedIn) {
        if (generation.current !== request) { signedIn.cancel(); return; }
        choice.current = signedIn;
        setState({ phase: "CHOOSE_SHOP", selection: signedIn });
        return;
      }
      if (generation.current !== request) { fixture.logout(signedIn); return; }
      active.current = signedIn;
      setState({ phase: "ACTIVE", session: signedIn });
    } catch (error) {
      if (generation.current === request) setState({
        phase: "ANONYMOUS",
        message: error instanceof ShopFixtureError ? error.message : "Không thể xác thực phiên Shop. Vui lòng thử lại.",
      });
    } finally {
      if (generation.current === request) signingIn.current = false;
    }
  }, [fixture]);

  useEffect(() => {
    let disposed = false;
    void Promise.resolve().then(() => {
      if (disposed || active.current || signingIn.current) return;
      const restored = fixture.restore?.();
      if (restored) void authenticate(restored);
    });
    return () => { disposed = true; };
  }, [authenticate, fixture]);

  useEffect(() => () => {
    generation.current++;
    signingIn.current = false;
    if (active.current) fixture.logout(active.current);
    choice.current?.cancel();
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
    if (signingIn.current || active.current || choice.current) return;
    return authenticate(fixture.signIn(username, password));
  }

  function logout() {
    generation.current++;
    signingIn.current = false;
    if (active.current) fixture.logout(active.current);
    choice.current?.cancel();
    choice.current = null;
    active.current = null;
    setState({ phase: "ANONYMOUS" });
  }

  function passwordChanged(owner: ShopFixtureSession) {
    if (active.current !== owner) return;
    logout();
    setState({ phase: "ANONYMOUS", message: "Đã đổi mật khẩu và đăng xuất mọi thiết bị. Hãy đăng nhập lại." });
  }

  function chooseShop(id: string) {
    const selected = choice.current;
    if (!selected) return;
    try {
      const next = selected.choose(id);
      choice.current = null;
      active.current = next;
      setState({ phase: "ACTIVE", session: next });
    } catch { logout(); }
  }

  return <ShopSessionContext.Provider value={{ state, repository: fixture, signIn, chooseShop, logout, expire, passwordChanged }}>
    {children}
  </ShopSessionContext.Provider>;
}

export function useShopFixture() {
  const context = useContext(ShopSessionContext);
  if (!context) throw new Error("Shop fixture provider is missing");
  return context;
}

export function useOptionalShopRepository() {
  return useContext(ShopSessionContext)?.repository;
}
