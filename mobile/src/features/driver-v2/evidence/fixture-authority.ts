import { EvidenceError, fingerprint, scopeKey, targetKey, validateBytes,
  type EvidenceReceipt, type EvidenceScope, type HandoverTarget, type TransferIdentity } from "./model";

export function createFixtureEvidenceAuthority(now: () => number, digest: (bytes: Uint8Array) => Promise<string>) {
  const uploads = new Map<string, EvidenceReceipt>();
  const byId = new Map<string, EvidenceReceipt>();
  const superseded = new Set<string>();
  const identity = (scope: EvidenceScope, id: string) => JSON.stringify([scopeKey(scope), id]);
  const active = (receipt: EvidenceReceipt) => !superseded.has(identity(receipt.scope, receipt.evidenceId));

  return {
    async confirm(request: TransferIdentity, input: Uint8Array, authorize: (req: TransferIdentity, replay: boolean) => void) {
      const req = { ...request, scope: { ...request.scope }, target: { ...request.target } };
      const key = JSON.stringify([req.scope.ownerId, req.idempotencyKey]);
      authorize(req, uploads.has(key));
      validateBytes(req, input, now());
      const bytes = input.slice();
      const actualHash = await digest(bytes);
      const prior = uploads.get(key);
      authorize(req, Boolean(prior));
      if (actualHash !== req.contentHash) throw new EvidenceError("INVALID");
      if (prior) {
        if (fingerprint(prior) !== fingerprint(req)) throw new EvidenceError("CONFLICT");
        return prior;
      }
      const id = identity(req.scope, req.evidenceId);
      if (byId.has(id)) throw new EvidenceError("CONFLICT");
      if ([...byId.values()].some(row => active(row) && scopeKey(row.scope) === scopeKey(req.scope) &&
        targetKey(row.target) === targetKey(req.target) && row.type === req.type && row.contentHash === req.contentHash)) {
        throw new EvidenceError("CONFLICT");
      }
      const replacedId = req.replacesId ? identity(req.scope, req.replacesId) : undefined;
      const replaced = replacedId ? byId.get(replacedId) : undefined;
      if (replacedId && (!replaced || !active(replaced) || replaced.type !== req.type ||
        targetKey(replaced.target) !== targetKey(req.target))) throw new EvidenceError("CONFLICT");
      const receipt: EvidenceReceipt = Object.freeze({ ...req, scope: Object.freeze(req.scope), target: Object.freeze(req.target),
        authority: "DV7_FIXTURE", confirmedAt: now() });
      if (replacedId) superseded.add(replacedId);
      uploads.set(key, receipt);
      byId.set(id, receipt);
      return receipt;
    },
    activeFor(scope: EvidenceScope, target: HandoverTarget) {
      const owner = scopeKey(scope), stop = targetKey(target);
      return [...byId.values()].filter(row => scopeKey(row.scope) === owner && targetKey(row.target) === stop && active(row));
    },
  };
}
