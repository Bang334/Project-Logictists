type Visit = { stopId: string; stopIds: string[]; locationId: string; isFinal: boolean };
export type Readiness = { visit: Visit | null; action: "arrive" | "depart" | null; canFinish: boolean; reason: string; reasonCode?: string };
type Stop = { id: string; locationId: string | null; stopType: string; sequence: number; arrivedAt: string | null; departedAt: string | null };
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
const unknownState: Readiness = { visit: null, action: null, canFinish: false, reason: "Chưa xác minh được điều kiện thao tác. Hãy tải lại chuyến." };
export function readReadiness(dto: Record<string, unknown>, stops: Stop[]): Readiness {
  const a = record(dto.arrivalReadiness), b = record(dto.departureReadiness), f = record(dto.finishReadiness);
  const v = record(a.visit), w = record(b.visit);
  const ids = v.stopIds;
  if (!Array.isArray(ids) || !ids.length || ids[0] !== v.stopId || new Set(ids).size !== ids.length ||
      !v.locationId || typeof v.locationId !== "string" || typeof v.isFinal !== "boolean" ||
      w.stopId !== v.stopId || w.locationId !== v.locationId || w.isFinal !== v.isFinal ||
      JSON.stringify(w.stopIds) !== JSON.stringify(ids)) return unknownState;
  const sorted = [...stops].sort((l,r) => l.sequence - r.sequence);
  const start = sorted.findIndex(stop => stop.id === v.stopId);
  const rows = sorted.slice(start, start + ids.length);
  if (start < 0 || rows.length !== ids.length || rows.some((row,i) => row.id !== ids[i] || row.locationId !== v.locationId)
    || v.isFinal !== rows.some(row => row.stopType === "DEPOT_END")) return unknownState;
  const visit = { stopId: rows[0].id, stopIds: rows.map(row => row.id), locationId: v.locationId, isFinal: v.isFinal };
  const flags = [a.canArrive, b.canDepart, f.canFinish];
  if (!flags.every(x => typeof x === "boolean") || flags.filter(Boolean).length > 1) return unknownState;
  const missing = rows.some(row => !row.arrivedAt);
  const gate = missing ? a : visit.isFinal ? f : b;
  const allow = gate.reasonCode === null && gate.message === null;
  const action = allow && missing && a.canArrive ? "arrive" : allow && !missing && !visit.isFinal &&
    b.canDepart && rows.some(row => !row.departedAt) ? "depart" : null;
  const canFinish = allow && !missing && visit.isFinal && f.canFinish === true;
  return { visit, action, canFinish,
    reasonCode: !allow && typeof gate.reasonCode === "string" ? gate.reasonCode : undefined,
    reason: action || canFinish ? "" :
    typeof gate.message === "string" && gate.message.trim() ? gate.message : unknownState.reason };
}

export function visitCommand(tripId: string, version: number, readiness: Readiness, key: string) {
  const { action, visit } = readiness;
  if (!visit || !action || (action === "depart" && visit.isFinal)) throw new Error("VISIT_NOT_READY");
  return { key, method: "POST" as const, body: JSON.stringify({ version }),
    path: "/hub/driver/assignments/" + encodeURIComponent(tripId) + "/visits/" + encodeURIComponent(visit.stopId) + "/" + action };
}
