import { authResponse, refreshedSession } from "./auth";
import { ensure, object, text } from "./checks";

export type HubSession = ReturnType<typeof authResponse>;
export type HubTransport = ReturnType<typeof createHubTransport>;
export type Wire = Readonly<{ method: "POST"; path: string; body: string; key: string }>;

export class HubHttpError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

export const responseAction = (status: number, code: string) => {
  if (code === "VERSION_CONFLICT") return "REFRESH_KEEP_ORIGINAL" as const;
  if (status === 401) return "AUTH_PAUSED" as const;
  if (status === 409) return "REVIEW_CONFLICT" as const;
  return "UNCONFIRMED" as const;
};

export function createHubTransport(origin: string, request: typeof fetch = fetch) {
  const base = new URL(origin);
  ensure(!base.username && !base.password && !base.search && !base.hash &&
    (base.protocol === "https:" || (base.protocol === "http:" && ["127.0.0.1", "10.0.2.2", "localhost"].includes(base.hostname))), "UNSAFE_HUB_ORIGIN");
  const root = base.href.replace(/\/$/, "");
  async function send(path: string, method: "GET" | "POST", session?: HubSession, body?: string, key?: string) {
    if (session && Date.parse(session.expiresAt) <= Date.now()) throw new HubHttpError(401, "SESSION_EXPIRED");
    const response = await request(root + path, {
      method, redirect: "error", headers: {
        Accept: "application/json", ...(session ? { Authorization: "Bearer " + session.accessToken } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(key ? { "Idempotency-Key": key } : {}),
      }, body,
    });
    const dto: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = dto && typeof dto === "object" && "code" in dto ? dto.code : undefined;
      throw new HubHttpError(response.status, typeof error === "string" ? error : "HUB_HTTP_ERROR");
    }
    return dto;
  }
  return {
    async login(username: string, password: string) {
      return authResponse(await send("/auth/login", "POST", undefined, JSON.stringify({ username, password })));
    },
    async refresh(session: HubSession) {
      return refreshedSession(session, await send("/auth/refresh", "POST", session));
    },
    async logout(session: HubSession) {
      ensure(object(await send("/auth/logout", "POST", session)).loggedOut === true, "LOGOUT_UNCONFIRMED");
    },
    get(session: HubSession, path: string) {
      ensure(path.startsWith("/hub/") || path.startsWith("/warehouses/"), "INVALID_HUB_PATH");
      return send(path, "GET", session);
    },
    command(session: HubSession, wire: Wire) {
      ensure(text(wire.key).match(/^[a-zA-Z0-9_-]{16,100}$/) && wire.path.startsWith("/hub/"), "INVALID_HUB_WIRE");
      return send(wire.path, wire.method, session, wire.body, wire.key);
    },
  };
}
