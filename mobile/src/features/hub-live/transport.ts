import type { SavedSession } from "./team-session";
import { authResponse, customerBindings, refreshedSession } from "./auth";
import { ensure, object, text } from "./checks";

export type ShopRegistration = { username: string; fullName: string; phone: string; password: string };
export type HubSession = ReturnType<typeof authResponse>;
export type HubTransport = ReturnType<typeof createHubTransport>;
export type Wire = Readonly<{ method: "POST" | "PATCH"; path: string; body: string; key: string }>;

export class HubHttpError extends Error {
  constructor(readonly status: number, readonly code: string, readonly retryAfterMs?: number) {
    super(code);
  }
}

export function loginFailure(error: unknown, authenticated: boolean) {
  if (error instanceof HubHttpError) {
    if (error.status === 401) return authenticated ? "SESSION_EXPIRED" : "INVALID_CREDENTIALS";
    if (error.status === 403) return "NO_ACCESS";
    if (error.status === 429) return "RATE_LIMIT";
    if (error.status === 0 || error.status === 408) return "NETWORK";
    if (error.status >= 500) return "SERVER";
  }
  return error instanceof TypeError && /network|fetch|connection/i.test(error.message) ? "NETWORK" : "INVALID_PROFILE";
}

const readTimeoutMs = 12_000;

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
  const conflictAudit = new WeakMap<HubSession, readonly Wire[]>();
  const root = base.href.replace(/\/$/, "");
  async function send(path: string, method: "GET" | "POST" | "PATCH", session?: HubSession, body?: string | FormData, key?: string,
    signal?: AbortSignal, expectedStatus?: number) {
    if (session && Date.parse(session.expiresAt) <= Date.now()) throw new HubHttpError(401, "SESSION_EXPIRED");
    const response = await request(root + path, {
      method, redirect: "error", headers: {
        Accept: "application/json", ...(session ? { Authorization: "Bearer " + session.accessToken } : {}),
        ...(session && method === "GET" ? { "Cache-Control": "no-cache, no-store" } : {}),
        ...(typeof body === "string" ? { "Content-Type": "application/json" } : {}),
        ...(key ? { "Idempotency-Key": key } : {}),
      }, body, ...(signal ? { signal } : {}),
    }).catch(error => {
      // RN fetch can reject with a plain Error. No response means no HTTP
      // status and no profile to validate. Preserve uncertain mutation errors.
      if (method === "GET" || path === "/auth/login") throw new HubHttpError(0, "NETWORK");
      throw error;
    });
    const dto: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = dto && typeof dto === "object" && "code" in dto ? dto.code : undefined;
      const retry = response.status === 429 ? response.headers?.get?.("Retry-After") : null;
      const wait = retry && (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now());
      throw new HubHttpError(response.status, typeof error === "string" ? error : "HUB_HTTP_ERROR",
        wait && Number.isFinite(wait) && wait > 0 ? wait : undefined);
    }
    if (expectedStatus && response.status !== expectedStatus) throw new HubHttpError(0, "UNCONFIRMED");
    return dto;
  }

  async function accountPost(path: string, body: object, session?: HubSession, key?: string) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const value = await Promise.race([
        send(path, "POST", session, JSON.stringify(body), key, controller.signal, key ? 201 : path === "/auth/login" ? undefined : 200),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new HubHttpError(408, "UNCONFIRMED"));
            controller.abort();
          }, readTimeoutMs);
        }),
      ]);
      return object(value);
    } finally {
      clearTimeout(timer);
    }
  }
  async function read(path: string, session: HubSession, signal?: AbortSignal) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal?.aborted) throw new HubHttpError(0, "CANCELLED");
    signal?.addEventListener("abort", cancel);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        send(path, "GET", session, undefined, undefined, controller.signal),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new HubHttpError(408, "READ_TIMEOUT"));
            controller.abort();
          }, readTimeoutMs);
        }),
      ]);
    } finally {
      signal?.removeEventListener("abort", cancel);
      clearTimeout(timer);
    }
  }
  return {
    authority: root,
    async proofImage(session:HubSession,path:string,signal:AbortSignal) {
      if (Date.parse(session.expiresAt) <= Date.now()) throw new HubHttpError(401,"SESSION_EXPIRED");
      const response = await request(root+path,{method:"GET",redirect:"error",signal,headers:{
        Accept:"image/jpeg,image/png",Authorization:"Bearer "+session.accessToken,"Cache-Control":"no-store",
      }});
      if (!response.ok) throw new HubHttpError(response.status,"PROOF_READ_FAILED");
      const mime = response.headers.get("content-type")?.split(";")[0];
      ensure(mime === "image/jpeg" || mime === "image/png","INVALID_PROOF_TYPE");
      const blob = await response.blob();
      ensure(blob.size > 0 && blob.size <= 5*1024*1024,"INVALID_PROOF_SIZE");
      return new Promise<string>((resolve,reject)=>{
        const reader = new FileReader();
        reader.onload = () => resolve(text(reader.result));
        reader.onerror = () => reject(new Error("INVALID_PROOF_FILE"));
        reader.readAsDataURL(blob);
      });
    },
    async registerShop({ username, fullName, phone, password }: ShopRegistration, key: string) {
      const response = await accountPost("/auth/register/customer", { username, fullName, phone, password }, undefined, key);
      ensure(response.username === username && response.loginRequired === true, "INVALID_REGISTRATION");
    },
    async changeShopPassword(session: HubSession, currentPassword: string, newPassword: string) {
      ensure(session.user.role === "CUSTOMER", "WRONG_OWNER");
      const response = await accountPost("/auth/change-password", { currentPassword, newPassword }, session);
      ensure(response.changed === true && response.loginRequired === true, "INVALID_PASSWORD_RESPONSE");
    },
    async login(username: string, password: string, shop = false) {
      // Keep the awaited value separate from the decoder across Hermes suspension.
      let payload: unknown;
      if (shop) {
        payload = await accountPost("/auth/login", { username, password });
      } else {
        payload = await send("/auth/login", "POST", undefined, JSON.stringify({ username, password }));
      }
      return authResponse(payload);
    },
    async resume(saved: SavedSession) {
      const { accessToken, expiresAt } = saved;
      const user = object(await read("/auth/profile", { accessToken, expiresAt,
        user: { id: saved.userId, role: saved.role, grants: [] } }));
      ensure(user.id === saved.userId && user.role === saved.role, "WRONG_OWNER");
      const auth = authResponse({ accessToken, expiresAt, user });
      return { auth, username: text(user.username), name: text(user.fullName), customers: auth.user.customers ?? [] };
    },
    async profile(session: HubSession) {
      const dto = object(await read("/auth/profile", session));
      ensure(dto.id === session.user.id && dto.role === session.user.role, "WRONG_OWNER");
      return { id: session.user.id, role: session.user.role, name: text(dto.fullName),
        customers: dto.customers === undefined ? [] : customerBindings(dto.customers) };
    },
    async refresh(session: HubSession) {
      const next = refreshedSession(session, await send("/auth/refresh", "POST", session));
      const entries = conflictAudit.get(session);
      if (entries) conflictAudit.set(next, entries);
      return next;
    },
    async logout(session: HubSession) {
      conflictAudit.delete(session);
      ensure(object(await send("/auth/logout", "POST", session)).loggedOut === true, "LOGOUT_UNCONFIRMED");
    },
    addressLookup(session: HubSession, body: object, signal: AbortSignal) {
      return send("/routing/shop-address", "POST", session, JSON.stringify(body), undefined, signal);
    },
    geocode(session: HubSession, landmarkId: string) {
      ensure(/^[a-z-]{3,40}$/.test(landmarkId), "INVALID_LANDMARK_ID");
      return read("/routing/geocode?q=" + encodeURIComponent(landmarkId), session);
    },
    get(session: HubSession, path: string, signal?: AbortSignal) {
      ensure(path.startsWith("/hub/") || path.startsWith("/warehouses/"), "INVALID_HUB_PATH");
      return read(path, session, signal);
    },
    uploadPhoto(session: HubSession, path: string, body: FormData, key: string) {
      ensure(path.startsWith("/hub/driver/") && /^[a-zA-Z0-9_-]{16,100}$/.test(key), "INVALID_HUB_WIRE");
      return send(path, "POST", session, body, key);
    },
    conflicts(session: HubSession) {
      return conflictAudit.get(session) ?? [];
    },
    async command(session: HubSession, wire: Wire, signal?: AbortSignal) {
      ensure(text(wire.key).match(/^[a-zA-Z0-9_-]{16,100}$/) && wire.path.startsWith("/hub/"), "INVALID_HUB_WIRE");
      try {
        return await send(wire.path, wire.method, session, wire.body, wire.key, signal);
      } catch (error) {
        if (error instanceof HubHttpError && error.status === 409 && error.code === "VERSION_CONFLICT") {
          const prior = conflictAudit.get(session) ?? [];
          if (!prior.some(entry => entry.key === wire.key && entry.path === wire.path && entry.body === wire.body)) {
            conflictAudit.set(session, Object.freeze([...prior, Object.freeze({ method: wire.method, path: wire.path, body: wire.body, key: wire.key })]));
          }
        }
        throw error;
      }
    },
  };
}
