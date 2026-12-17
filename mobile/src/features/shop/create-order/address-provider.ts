import type { Place } from "./place-picker";
import { validCoordinates, type Coordinates } from "./hub-core";

// Only an authorized, authenticated first-party transport may be supplied. No public fallback.
export type Suggestion = Place | {handle:string;label:string};
export type AddressProvider = {
  resolve?(handle:string, signal:AbortSignal): Promise<Place[]>;
  forward(text: string, signal: AbortSignal): Promise<Suggestion[]>;
  reverse(point: Coordinates, signal: AbortSignal): Promise<Place[]>;
};
export function vietnamLookup(request: (body: {query:string} | Coordinates, signal:AbortSignal) => Promise<unknown>): AddressProvider {
  async function lookup(body:{query:string} | Coordinates, signal: AbortSignal) {
    const data = await request(body,signal);
    if (!Array.isArray(data) || signal.aborted) return [];
    return data.flatMap(row => validCoordinates(row) && typeof row.label === "string" && row.label.trim()
      ? [{latitude:row.latitude,longitude:row.longitude,label:row.label.trim()}] : []).slice(0,5);
  }
  return {
    forward: (text, signal) => lookup({query:text.trim()},signal),
    reverse: ({latitude,longitude},signal) => lookup({latitude,longitude},signal),
  };
}
export function searchController() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: AbortController | undefined;
  function cancel() { clearTimeout(timer); last?.abort(); }
  return { cancel, schedule<T>(request:(signal:AbortSignal)=>Promise<T>, apply:(rows:T)=>void, fail:()=>void) {
    cancel();
    const controller = last = new AbortController();
    const {signal} = controller;
    timer = setTimeout(async () => {
      const timeout = setTimeout(() => {controller.abort(); fail();},8000);
      signal.addEventListener("abort", () => clearTimeout(timeout), {once:true});
      try {
        const rows = await request(signal);
        if (!signal.aborted) apply(rows);
      } catch { if (!signal.aborted) fail(); }
      finally {clearTimeout(timeout);}
    },400);
  }};
}

export function vietmapProvider(request: (body: object, signal: AbortSignal) => Promise<unknown>): AddressProvider {
  async function places(body: object, signal: AbortSignal) {
    const rows = await request({ ...body, consent:true }, signal);
    if (!Array.isArray(rows) || signal.aborted) return [];
    return rows.flatMap(row => validCoordinates(row) && typeof row.label === "string" &&
      row.label.trim() && row.label.length <= 160
      ? [{ latitude:row.latitude, longitude:row.longitude, label:row.label.trim() }] : []).slice(0,1);
  }
  return {
    async forward(query,signal) {
      const rows = await request({action:"suggest",query:query.trim(),consent:true},signal);
      if (!Array.isArray(rows) || signal.aborted) return [];
      return rows.flatMap(row => typeof row?.handle === "string" && row.handle &&
        typeof row.label === "string" && row.label.trim() && row.label.length <= 160
        ? [{handle:String(row.handle),label:String(row.label)}] : []).slice(0,5);
    },
    resolve: (handle,signal) => places({action:"place",handle},signal),
    reverse: ({latitude,longitude},signal) => places({action:"reverse",latitude,longitude},signal),
  };
}
