import { useCallback, useEffect, useRef, useState } from "react";
import { Text } from "react-native";
import { ShopButton, ShopCard } from "../shop/shop-ui";
import { createHubTransport, HubHttpError, type HubSession, type HubTransport } from "./transport";
import { LiveField, LivePage, liveError } from "./live-controls";
import { LiveDriver } from "./live-driver";
import { LiveShop } from "./live-shop";

export function HubLiveRoot({transport}: {transport: HubTransport}) {
  const [current, setCurrent] = useState<{ session: HubSession; name: string }>();
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [error, setError] = useState<string>();
  const epoch = useRef(0);
  const active = useRef<HubSession | undefined>(undefined);

  const onError = useCallback((reason: unknown) => {
    if (reason instanceof HubHttpError && reason.status === 401) {
      epoch.current++;
      active.current = undefined;
      setCurrent(undefined);
      setError(liveError(reason));
    }
  }, []);
  useEffect(() => {
    if (!current) return;
    const expires = Date.parse(current.session.expiresAt);
    const timer = setTimeout(() => onError(new HubHttpError(401, "SESSION_EXPIRED")),
      Math.min(2147483647, Math.max(0, expires - Date.now())));
    return () => clearTimeout(timer);
  }, [current, onError]);

  async function act(kind: "login" | "refresh" | "logout") {
    if (running.current) return;
    running.current = true;
    const request = ++epoch.current;
    setBusy(true);
    setError(undefined);
    try {
      if (kind === "logout" && current) {
        active.current = undefined;
        setCurrent(undefined);
        await transport.logout(current.session);
        return;
      }
      const next = kind === "refresh" && current ? await transport.refresh(current.session) : await transport.login(user.trim(), password);
      if (next.user.role !== "DRIVER" && next.user.role !== "CUSTOMER") throw new HubHttpError(403, "NO_SCOPE");
      const profile = await transport.profile(next);
      if (request === epoch.current) {
        const session = { ...next, user: { ...next.user, customers: profile.customers } };
        active.current = session;
        setCurrent({ session, name: profile.name });
      }
    } catch (reason) {
      if (request === epoch.current) {
        if (reason instanceof Error && ["INVALID_CUSTOMER_BINDING", "WRONG_OWNER"].includes(reason.message)) {
          active.current = undefined;
          setCurrent(undefined);
        }
        onError(reason);
        setError(liveError(reason));
      }
    } finally {
      running.current = false;
      setPassword("");
      setBusy(false);
    }
  }

  const scopedError = useCallback((reason: unknown) => {
    if (active.current === current?.session) onError(reason);
  }, [current, onError]);
  const isCurrent = useCallback((session: HubSession) => active.current === session, []);
  if (!current) return <LivePage title="Đăng nhập Hub">
    <ShopCard>
      <LiveField label="Tài khoản" value={user} onChange={setUser} />
      <LiveField label="Mật khẩu" value={password} onChange={setPassword} secret />
      {error && <Text accessibilityRole="alert">{error}</Text>}
      <ShopButton label="Đăng nhập" primary disabled={busy || !user.trim() || !password} onPress={() => void act("login")} />
    </ShopCard>
  </LivePage>;

  const account = <ShopCard><Text>{current.name}</Text>
    {error && <Text accessibilityRole="alert">{error}</Text>}
    <ShopButton label="Xác thực lại phiên" disabled={busy} onPress={() => void act("refresh")} />
    <ShopButton label="Đăng xuất" disabled={busy} onPress={() => void act("logout")} /></ShopCard>;
  const props = { transport, session: current.session, onError: scopedError, isCurrent, account };
  return current.session.user.role === "DRIVER"
    ? <LiveDriver key={current.session.user.id} {...props} />
    : <LiveShop key={current.session.user.id} {...props} />;
}

export function ConfiguredHubLive() {
  const [transport] = useState(() => {
    try { return createHubTransport(process.env.EXPO_PUBLIC_API_URL ?? ""); }
    catch { return null; }
  });
  return transport ? <HubLiveRoot transport={transport} /> : <LivePage title="Cấu hình Hub">
    <Text accessibilityRole="alert">Thiếu địa chỉ Hub API hợp lệ.</Text>
  </LivePage>;
}
