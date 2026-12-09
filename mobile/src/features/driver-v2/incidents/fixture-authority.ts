import { EvidenceError, scopeKey, targetKey, type EvidenceScope, type HandoverTarget } from "../evidence/model";

import type { Custody } from "../stop-execution/policy";

export const incidentTypes = ["MISSING_PACKAGE", "DAMAGED_PACKAGE", "WRONG_PACKAGE", "WRONG_HUB",
  "WAREHOUSE_REFUSED", "OTHER"] as const;
export type IncidentType = typeof incidentTypes[number];
export type IncidentTarget = Readonly<{ kind: "TRIP" }> | Readonly<{ kind: "STOP"; stopId: string }> |
  (HandoverTarget & Readonly<{ kind: "PACKAGE" }>);
export type IncidentRequest = Readonly<{
  scope: EvidenceScope;
  target: IncidentTarget;
  expectedTripVersion: number;
  idempotencyKey: string;
  type: IncidentType;
  description: string;
  observedAt: number;
  observedCondition?: "MISSING" | "DAMAGED" | "WRONG_ITEM" | "REFUSED" | "UNKNOWN";
  evidenceIds?: readonly string[];
}>;
export type IncidentReceipt = IncidentRequest & Readonly<{
  id: string;
  reportedAt: number;
  state: "OPEN";
  authority: "DV7_FIXTURE";
  recordedCustody?: Exclude<Custody, "UNKNOWN">;
}>;
export function incidentTargetKey(t: IncidentTarget) {
  return t.kind === "PACKAGE" ? targetKey(t) : t.kind === "STOP" ? t.stopId : "TRIP";
}
export function incidentFingerprint(req: IncidentRequest) {
  return JSON.stringify([scopeKey(req.scope), req.target.kind, incidentTargetKey(req.target),
    req.expectedTripVersion, req.type, req.description.trim(), req.observedAt, req.observedCondition, req.evidenceIds ?? []]);
}
export function validIncidentReceipt(req: IncidentRequest, receipt: IncidentReceipt) {
  return receipt?.state === "OPEN" && receipt.authority === "DV7_FIXTURE" && receipt.idempotencyKey === req.idempotencyKey &&
    /^dv7-incident-\d+$/.test(receipt.id) && Number.isSafeInteger(receipt.reportedAt) &&
    receipt.reportedAt >= req.observedAt && incidentFingerprint(req) === incidentFingerprint(receipt) &&
    (receipt.recordedCustody === undefined || ["DESTINATION_HUB", "DRIVER_AT_HUB", "VEHICLE",
      "DRIVER_AT_ORIGIN", "ORIGIN_HUB"].includes(receipt.recordedCustody));
}
export function createFixtureIncidents(now: () => number) {
  const records = new Map<string, { fingerprint: string; receipt: IncidentReceipt }>();
  const keyOf = (req: IncidentRequest) => JSON.stringify([req.scope.ownerId, req.idempotencyKey]);
  return {
    snapshot: () => [...records.values()].map(row => row.receipt),
    restore(receipts: readonly IncidentReceipt[]) {
      records.clear();
      for (const receipt of receipts) records.set(keyOf(receipt), { fingerprint: incidentFingerprint(receipt), receipt });
    },
    report(request: IncidentRequest, authorize: (req: IncidentRequest, replay: boolean) => Custody | undefined) {
      const req = { ...request, description: request.description.trim(), scope: Object.freeze({ ...request.scope }),
        target: Object.freeze({ ...request.target }), evidenceIds: Object.freeze([...(request.evidenceIds ?? [])]) };
      const key = keyOf(req);
      const prior = records.get(key);
      const custody = authorize(req, Boolean(prior));
      if (!(incidentTypes as readonly string[]).includes(req.type) ||
        !["TRIP", "STOP", "PACKAGE"].includes(req.target.kind) ||
        !/^[A-Za-z0-9_-]{8,128}$/.test(req.idempotencyKey) ||
        !req.description || req.description.length > 1000 || !Number.isSafeInteger(req.observedAt) ||
        req.observedAt <= 0 || req.observedAt > now() || new Set(req.evidenceIds).size !== req.evidenceIds.length ||
        (req.observedCondition !== undefined && !["MISSING", "DAMAGED", "WRONG_ITEM", "REFUSED", "UNKNOWN"].includes(req.observedCondition))) {
        throw new EvidenceError("INVALID");
      }
      const fingerprint = incidentFingerprint(req);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new EvidenceError("CONFLICT");
        return prior.receipt;
      }
      const receipt = Object.freeze({ ...req, id: "dv7-incident-" + (records.size + 1), state: "OPEN",
        authority: "DV7_FIXTURE", reportedAt: now(),
        ...(custody && custody !== "UNKNOWN" ? { recordedCustody: custody } : {}) } as const);
      records.set(key, { fingerprint, receipt });
      return receipt;
    },
    list(scope: EvidenceScope) {
      const scoped = scopeKey(scope);
      return [...records.values()].map(row => row.receipt).filter(row => scopeKey(row.scope) === scoped);
    },
  };
}
