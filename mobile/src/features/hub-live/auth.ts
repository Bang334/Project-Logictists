import { choices, ensure, list, nullable, object, text, time } from "./checks";

export function authResponse(value: unknown) {
  const dto = object(value), user = object(dto.user);
  return {
    accessToken: text(dto.accessToken), expiresAt: time(dto.expiresAt),
    user: { id: text(user.id), role: nullable(user.role ?? null, text), grants: list(user.grants, v => {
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
