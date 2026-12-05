import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { apiErrorMessage } from '../api/client';

export function useHubResource<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T>(), [error, setError] = useState(''), [loading, setLoading] = useState(false), [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision(n => n + 1), []);
  useEffect(() => {
    let live = true;
    setData(undefined); setError(''); setLoading(true);
    void load().then(value => { if (live) setData(value); }).catch(e => { if (live && !axios.isCancel(e)) setError(apiErrorMessage(e)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [load, revision]);
  return { data, error, loading, reload };
}

export function useHubMutation() {
  const [saving, setSaving] = useState(false), [error, setError] = useState('');
  const busy = useRef(false), pending = useRef(new Map<string, string>());
  const run = async <T,>(name: string, payload: unknown, write: (key: string) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> => {
    if (busy.current) return { ok: false };
    busy.current = true; setSaving(true); setError('');
    const fingerprint = JSON.stringify([name, payload]);
    const key = pending.current.get(fingerprint) ?? crypto.randomUUID();
    pending.current.set(fingerprint, key);
    try { const value = await write(key); pending.current.delete(fingerprint); return { ok: true, value }; }
    catch (e) { if (!axios.isCancel(e)) setError(apiErrorMessage(e)); return { ok: false }; }
    finally { busy.current = false; setSaving(false); }
  };
  return { run, saving, error, clearError: () => setError('') };
}
