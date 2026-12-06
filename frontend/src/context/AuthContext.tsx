import React, { createContext, useCallback, useContext, useState, useEffect, useRef } from 'react';
import { isAxiosError } from 'axios';
import { disconnectRealtimeSocket } from '../api/realtime';
import { User, parseUser } from '../types';
import { authApi, resetRequests, setApiSession, updateApiToken, apiErrorMessage } from '../api/client';

interface AuthContextType {
  user: User | null; token: string | null; loading: boolean; error: string | null;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>; retry: () => Promise<void>;
  branchId?: string; setBranchId: (id?: string) => void;
  can: (permission: string) => boolean; scopeVersion: number;
}
const AuthContext = createContext<AuthContextType | undefined>(undefined);
const BRANCH_STORAGE_KEY = 'tms_branch_id';
const HEARTBEAT_INTERVAL_MS = 60_000;
const FOCUS_THROTTLE_MS = 20_000;

function hasScopeChanged(prev: User | null, next: User): boolean {
  if (!prev) return false;
  return (
    prev.id !== next.id ||
    prev.role !== next.role ||
    prev.companyScope !== next.companyScope ||
    JSON.stringify(prev.grants) !== JSON.stringify(next.grants) ||
    JSON.stringify(prev.branches) !== JSON.stringify(next.branches)
  );
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(sessionStorage.getItem('tms_token'));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [branchId, setBranch] = useState<string | undefined>(
    () => sessionStorage.getItem(BRANCH_STORAGE_KEY) || undefined,
  );
  const [scopeVersion, setScopeVersion] = useState(0);
  const operation = useRef(0);
  const userRef = useRef<User | null>(null);
  const branchRef = useRef<string | undefined>(branchId);
  const lastCheckAtRef = useRef<number>(0);

  const invalidate = useCallback(() => { resetRequests(); setScopeVersion(v => v + 1); }, []);
  const clear = useCallback(() => {
    operation.current++; invalidate(); disconnectRealtimeSocket(); sessionStorage.removeItem('tms_token');
    sessionStorage.removeItem(BRANCH_STORAGE_KEY);
    localStorage.removeItem('tms_token'); setApiSession(null);
    setToken(null); setUser(null); userRef.current = null; setBranch(undefined); branchRef.current = undefined; setLoading(false);
  }, [invalidate]);

  const acceptProfile = useCallback((profile: User, nextAccessToken?: string) => {
    if (hasScopeChanged(userRef.current, profile)) invalidate();
    userRef.current = profile; setUser(profile);
    let next = branchRef.current;
    if (next && !profile.branches.some(b => b.id === next)) next = undefined;
    if (!next && !profile.companyScope && profile.branches.length === 1) next = profile.branches[0].id;
    branchRef.current = next; setBranch(next);
    if (next) sessionStorage.setItem(BRANCH_STORAGE_KEY, next);
    else sessionStorage.removeItem(BRANCH_STORAGE_KEY);
    if (nextAccessToken) {
      sessionStorage.setItem('tms_token', nextAccessToken);
      updateApiToken(nextAccessToken);
      setToken(nextAccessToken);
    }
    setApiSession(nextAccessToken ?? sessionStorage.getItem('tms_token'), next);
    lastCheckAtRef.current = Date.now();
  }, [invalidate]);

  const fetchAndSyncSession = useCallback(async () => {
    if (typeof authApi.refresh === 'function') {
      const res = await authApi.refresh();
      const body = res?.data as { accessToken?: unknown; user?: unknown } | undefined;
      if (body && typeof body === 'object' && typeof body.accessToken === 'string' && body.user) {
        return { profile: parseUser(body.user), accessToken: body.accessToken };
      }
    }
    const response = await authApi.getProfile();
    return { profile: parseUser(response.data), accessToken: undefined };
  }, []);

  const retry = useCallback(async () => {
    const saved = sessionStorage.getItem('tms_token');
    if (!saved) { setLoading(false); return; }
    const seq = ++operation.current;
    setError(null); setLoading(true); setApiSession(saved, branchRef.current);
    try {
      const { profile, accessToken } = await fetchAndSyncSession();
      if (seq === operation.current) acceptProfile(profile, accessToken);
    } catch (e) {
      if (seq === operation.current) { setError(apiErrorMessage(e)); setUser(null); }
    } finally { if (seq === operation.current) setLoading(false); }
  }, [acceptProfile, fetchAndSyncSession]);

  const hasToken = Boolean(token);
  const isAuthenticated = Boolean(user);

  useEffect(() => {
    localStorage.removeItem('tms_token');
    void retry();
    const invalid = () => { clear(); setError('Phiên đã hết hạn, bị thu hồi hoặc tài khoản đã bị khóa. Vui lòng đăng nhập lại.'); };
    window.addEventListener('tms:unauthorized', invalid);
    return () => { window.removeEventListener('tms:unauthorized', invalid); };
  }, [clear, retry]);

  useEffect(() => {
    if (!hasToken || !isAuthenticated) return;
    let disposed = false;
    let inFlight = false;
    const refresh = async (force = false) => {
      if (inFlight) return;
      if (!force && Date.now() - lastCheckAtRef.current < FOCUS_THROTTLE_MS) return;
      inFlight = true;
      const seq = operation.current;
      try {
        const { profile, accessToken } = await fetchAndSyncSession();
        if (!disposed && seq === operation.current) {
          acceptProfile(profile, accessToken);
          setError(null);
        }
      } catch (e) {
        // Only terminate an active session when the server explicitly returns 401.
        // Transient timeouts or CPU spikes during heavy optimization must never drop the session or abort requests.
        if (!disposed && seq === operation.current && isAxiosError(e) && e.response?.status === 401) {
          clear();
          setError('Phiên đã hết hạn, bị thu hồi hoặc tài khoản đã bị khóa. Vui lòng đăng nhập lại.');
        }
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => void refresh(true), HEARTBEAT_INTERVAL_MS);
    const focus = () => void refresh(false);
    const forbidden = () => { setError('Bạn không có quyền thực hiện thao tác này trong phạm vi hiện tại.'); void refresh(true); };
    window.addEventListener('focus', focus);
    window.addEventListener('tms:forbidden', forbidden);
    return () => { disposed = true; clearInterval(timer); window.removeEventListener('focus', focus); window.removeEventListener('tms:forbidden', forbidden); };
  }, [hasToken, isAuthenticated, acceptProfile, clear, fetchAndSyncSession]);

  const login = async (username: string, password: string) => {
    clear(); setError(null);
    const seq = ++operation.current;
    const response = await authApi.login(username, password);
    const profile = parseUser(response.data.user);
    if (typeof response.data.accessToken !== 'string') throw new Error('Phản hồi phiên không hợp lệ');
    if (seq !== operation.current) return;
    sessionStorage.setItem('tms_token', response.data.accessToken);
    setToken(response.data.accessToken); setApiSession(response.data.accessToken); acceptProfile(profile, response.data.accessToken);
  };

  const logout = async () => {
    // Start revocation with the current bearer token before clearing the protected UI.
    const pending = authApi.logout();
    clear(); setError(null);
    const seq = operation.current;
    try { await pending; } catch { if (seq === operation.current) setError('Đã xóa phiên trên trình duyệt; chưa xác nhận thu hồi tại server do lỗi kết nối. Token còn hiệu lực tới khi hết hạn.'); }
  };

  const setBranchId = (id?: string) => {
    if (id && !userRef.current?.branches.some(b => b.id === id)) return;
    invalidate(); branchRef.current = id; setBranch(id);
    if (id) sessionStorage.setItem(BRANCH_STORAGE_KEY, id);
    else sessionStorage.removeItem(BRANCH_STORAGE_KEY);
    setApiSession(sessionStorage.getItem('tms_token'), id);
  };

  const can = (permission: string) => !!user?.grants.some(g => g.permissions.includes(permission) && (g.scopeType === 'COMPANY' || !branchId || g.branchId === branchId));
  return <AuthContext.Provider value={{ user, token, login, logout, loading, error, retry, branchId, setBranchId, can, scopeVersion }}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
};
