import { createContext, useCallback, useContext, useEffect, useRef, useState, type PropsWithChildren } from "react";
import { backgroundQaEnabled } from "./gps/background-mode";
import { createDriverV2Repository, type Session } from "./repository";
import type { connectEvidenceFixture } from "./evidence/http";

function useLocalSession() {
  const [repository, setRepository] = useState(createDriverV2Repository);
  const [evidenceHttp, setEvidenceHttp] = useState<Awaited<ReturnType<typeof connectEvidenceFixture>>>();
  const connecting = useRef(false);
  const [session, setSession] = useState<Session>();
  const [fixtureUsername, setFixtureUsername] = useState<string>();
  const [error, setError] = useState<string>();
  const active = useRef<Session | undefined>(undefined);

  useEffect(() => {
    if (backgroundQaEnabled()) {
      void import("./gps/native-background").then(({ backgroundLocation }) => backgroundLocation.initializeForeground())
        .catch(() => console.warn("DV5B_QA could not reconcile the persisted GPS lease"));
    }
  }, []);

  const logout = useCallback((message?: string) => {
    if (active.current) repository.signOut(active.current);
    active.current = undefined;
    void evidenceHttp?.logout();
    setEvidenceHttp(undefined);
    if (backgroundQaEnabled()) {
      void import("./gps/native-background").then(({ backgroundLocation }) => backgroundLocation.stop())
        .catch(() => undefined);
    }
    setSession(undefined);
    setFixtureUsername(undefined);
    setError(message);
  }, [repository, evidenceHttp]);
  useEffect(() => {
    if (!session) return;
    const timer = setTimeout(() => {
      if (active.current === session) logout("Phiên fixture đã hết hạn.");
    }, Math.max(0, session.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [session, logout]);

  async function login(username: string, password: string) {
    if (!__DEV__) return;
    if (active.current || connecting.current) return;
    connecting.current = true;
    try {
      if (password !== "fixture") throw new Error("Invalid fixture password");
      let current = repository;
      if (__DEV__ && process.env.EXPO_PUBLIC_DRIVER_V2_EVIDENCE_HTTP_QA === "1") {
        const { connectEvidenceFixture: connect } = await import("./evidence/http");
        const connection = await connect(username.trim(), password);
        current = createDriverV2Repository({ seedTime: connection.seedTime, remote: connection });
        current.restoreHttpExecution(connection.snapshot);
        setEvidenceHttp(connection);
        setRepository(current);
      }
      const next = current.signIn(username.trim());
      active.current = next;
      setSession(next);
      setFixtureUsername(username.trim());
      setError(undefined);
    } catch {
      setError(__DEV__ && process.env.EXPO_PUBLIC_DRIVER_V2_EVIDENCE_HTTP_QA === "1"
        ? "Không đăng nhập được. Kiểm tra tài khoản và kết nối fixture." : "Thông tin đăng nhập fixture không hợp lệ.");
    } finally {
      connecting.current = false;
    }
  }

  const isCurrent = useCallback((candidate: Session) => active.current === candidate, []);
  return { repository, session, fixtureUsername, error, login, logout, isCurrent, evidenceHttp };
}

const Context = createContext<ReturnType<typeof useLocalSession> | null>(null);

export function DriverV2SessionProvider({ children }: PropsWithChildren) {
  return <Context.Provider value={useLocalSession()}>{children}</Context.Provider>;
}

export function useDriverV2Session() {
  const context = useContext(Context);
  if (!context) throw new Error("Driver V2 fixture provider missing");
  return context;
}
