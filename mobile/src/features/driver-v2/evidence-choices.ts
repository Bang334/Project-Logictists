import { compactReference } from "../../shared/format-reference";
import type { LiveDetail } from "./task-first";

type Ready = Awaited<ReturnType<ReturnType<typeof import("../hub-live/driver-adapter").createDriverHubAdapter>["proofReadiness"]>>;
export function evidenceTargets(detail: LiveDetail, ready?:Ready) {
  return detail.stops.flatMap(stop => stop.tasks.flatMap(task =>
    task.package && task.allocation?.packageId === task.package.id ?
      [{ warehouse: stop.locationId ?? stop.id, address: stop.address ?? "Điểm " + stop.sequence,
        rights: ready?.items.find(t=> t.stopId === stop.id && t.taskId === task.id && t.action === task.action &&
          t.packageId === task.package?.id && t.allocationId === task.allocation?.id)?.rights, departedAt: stop.departedAt, action: task.action, stopId: stop.id, taskId: task.id, packageId: task.package.id, allocationId: task.allocation.id,
        fullLabel: task.package.code + " · Điểm " + stop.sequence,
        label: compactReference(task.package.code) + " · #" + stop.sequence + (task.action === "LOAD" ? " · Xếp" : " · Dỡ") }] : []
  ));
}

export function evidenceChoices(targets: ReturnType<typeof evidenceTargets>, currentId: string | undefined,
  warehouse: string, action: string, search: string) {
  const term = search.trim().toUpperCase();
  return targets.filter(t => (!warehouse || warehouse === t.warehouse) && (!action || action === t.action) &&
    t.fullLabel.toUpperCase().includes(term))
    .sort((a,b) => Number(b.stopId === currentId) - Number(a.stopId === currentId));
}

export function operationalCargo(detail:LiveDetail, ids: readonly string[]) {
  return ids.map(id => detail.stops.find(stop => stop.id === id)).find(stop =>
    stop && !stop.departedAt && stop.tasks.some(t => t.actualQuantity !== t.plannedQuantity));
}
