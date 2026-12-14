import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { apiErrorMessage } from '../api/client';

async function rememberCommand(scope: string, fingerprint: string, fallbackKey: string) {
  try {
    // Persist only the fingerprint and command key, never receipt contents or session tokens.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fingerprint));
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const storageKey = `tms_pending_hub_command:${scope}:${hash}`;
    const saved = sessionStorage.getItem(storageKey);
    const key = saved && /^[a-zA-Z0-9_-]{16,100}$/.test(saved) ? saved : fallbackKey;
    if (saved !== key) sessionStorage.setItem(storageKey, key);
    return { key, forget: () => {
      try { if (sessionStorage.getItem(storageKey) === key) sessionStorage.removeItem(storageKey); }
      catch { /* Storage may become unavailable after the server has saved the receipt. */ }
    } };
  } catch {
    // The open form can still reuse its in-memory key if storage is unavailable.
    return undefined;
  }
}

export function useHubResource<T>(load: () => Promise<T>, backgroundRevision?: number, pollMs?: number) {
  const [data, setData] = useState<T>(), [error, setError] = useState(''), [loading, setLoading] = useState(false), [revision, setRevision] = useState(0);
  const refreshInBackground = useRef<() => void>(() => undefined);
  const lastBackgroundRevision = useRef(backgroundRevision);
  const reload = useCallback(() => setRevision(n => n + 1), []);
  useEffect(() => {
    let live = true;
    let inFlight = false;
    let refreshQueued = false;
    async function read() {
      inFlight = true;
      try {
        const value = await load();
        if (live) { setData(value); setError(''); }
      } catch (e) {
        if (live && !axios.isCancel(e)) setError(apiErrorMessage(e));
      } finally {
        inFlight = false;
        if (live) {
          setLoading(false);
          if (refreshQueued) {
            refreshQueued = false;
            void read();
          }
        }
      }
    }

    refreshInBackground.current = () => {
      if (inFlight) refreshQueued = true;
      else void read();
    };
    setData(undefined); setError(''); setLoading(true);
    void read();
    return () => { live = false; refreshInBackground.current = () => undefined; };
  }, [load, revision]);
  useEffect(() => {
    if (lastBackgroundRevision.current === backgroundRevision) return;
    lastBackgroundRevision.current = backgroundRevision;
    refreshInBackground.current();
  }, [backgroundRevision]);
  useEffect(() => {
    if (pollMs === undefined) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshInBackground.current();
    }, pollMs);
    return () => window.clearInterval(timer);
  }, [pollMs]);
  return { data, error, loading, reload };
}

export function useHubMutation() {
  const [saving, setSaving] = useState(false), [error, setError] = useState('');
  const busy = useRef(false), pending = useRef(new Map<string, string>());
  const run = async <T,>(name: string, payload: unknown, write: (key: string) => Promise<T>, retryScope?: string): Promise<{ ok: true; value: T } | { ok: false; status?: number }> => {
    if (busy.current) return { ok: false };
    busy.current = true; setSaving(true); setError('');
    try {
      const fingerprint = JSON.stringify([name, payload]);
      const fallbackKey = pending.current.get(fingerprint) ?? crypto.randomUUID();
      const remembered = retryScope ? await rememberCommand(retryScope, fingerprint, fallbackKey) : undefined;
      const key = remembered?.key ?? fallbackKey;
      pending.current.set(fingerprint, key);
      const value = await write(key);
      pending.current.delete(fingerprint);
      remembered?.forget();
      return { ok: true, value };
    }
    catch (e) {
      if (!axios.isCancel(e)) setError(apiErrorMessage(e));
      return { ok: false, status: axios.isAxiosError(e) ? e.response?.status : undefined };
    }
    finally { busy.current = false; setSaving(false); }
  };
  return { run, saving, error, clearError: () => setError('') };
}
