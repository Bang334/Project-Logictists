import { choices, ensure, list, nullable, object, text, time } from "./checks";

export function customerBindings(value: unknown) {
  ensure(Array.isArray(value), "INVALID_CUSTOMER_BINDING");
  const ids = new Set<string>();
  return value.map((raw: unknown) => {
    ensure(raw !== null && typeof raw === "object" && !Array.isArray(raw), "INVALID_CUSTOMER_BINDING");
    const { id: rawId, code, name } = raw as Record<string, unknown>;
    ensure(typeof rawId === "string" && typeof code === "string" && typeof name === "string", "INVALID_CUSTOMER_BINDING");
    const id = rawId.toLowerCase();
    ensure(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) && !ids.has(id) &&
      code.trim().length > 0 && name.trim().length > 0 && code.trim() === code && name.trim() === name,
    "INVALID_CUSTOMER_BINDING");
    ids.add(id);
    return { id, code, name };
  });
}

export function authResponse(value: unknown) {
  const dto = object(value), user = object(dto.user);
  return {
    accessToken: text(dto.accessToken), expiresAt: time(dto.expiresAt),
    user: { id: text(user.id), role: nullable(user.role ?? null, text),
      ...(user.customers === undefined ? {} : { customers: customerBindings(user.customers) }), grants: list(user.grants, v => {
      const g = object(v);
      const scope = choices(g.scopeType, ["COMPANY", "BRANCH", "LOCATION"]);
      const branchId = nullable(g.branchId, text), locationId = nullable(g.locationId ?? null, text);
      ensure(scope === "COMPANY" ? !branchId && !locationId : scope === "BRANCH" ? branchId && !locationId : branchId && locationId, "GRANT_SCOPE");
      return { scope, role: text(g.role), branchId, locationId, permissions: list(g.permissions, text) };
    }) },
  };
}
export function sessionState(expiresAt: string, now: string, response?: { status: number; code?: string }) {
  const end = Date.parse(time(expiresAt)), current = Date.parse(time(now));
  if (response?.status === 401 || response?.code === "SESSION_INVALID") return "AUTH_PAUSED";
  return current >= end ? "AUTH_PAUSED" : "ACTIVE";
}
export function refreshedSession(previous: ReturnType<typeof authResponse>, next: unknown) {
  const current = authResponse(next);
  ensure(previous.user.id === current.user.id, "WRONG_OWNER");
  return current;
}
export function logoutState(httpStatus: number, body?: unknown) {
  return { local: "SIGNED_OUT", server: httpStatus === 200 && typeof body === "object" && body !== null && "loggedOut" in body && body.loggedOut === true ? "REVOKED" : "UNVERIFIED" } as const;
}
