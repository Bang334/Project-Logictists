import React, { createContext, useCallback, useContext, useState, useEffect, useRef } from 'react';
import { isAxiosError } from 'axios';
import { disconnectRealtimeSocket } from '../api/realtime';
import { User, parseUser } from '../types';
import { authApi, resetRequests, setApiSession, apiErrorMessage } from '../api/client';
import type { DemoRole } from '../types/demoAuth';

type ResourceScope = { branchId?: string | null; locationId?: string };

interface AuthContextType {
  user: User | null; token: string | null; loading: boolean; error: string | null;
  login: (username: string, password: string) => Promise<void>;
  loginDemo: (role: DemoRole) => Promise<void>;
  logout: () => Promise<void>; retry: () => Promise<void>;
  branchId?: string; setBranchId: (id?: string) => void;
  can: (permission: string, scope?: ResourceScope) => boolean; scopeVersion: number;
}
const AuthContext = createContext<AuthContextType | undefined>(undefined);
const BRANCH_STORAGE_KEY = 'tms_branch_id';

function accessScopeKey(profile: User): string {
  return JSON.stringify({
    id: profile.id,
    role: profile.role,
    companyScope: profile.companyScope,
    locationId: profile.locationId ?? null,
    branches: profile.branches.map(branch => branch.id).sort(),
    warehouses: [...(profile.warehouseIds ?? [])].sort(),
    permissions: [...profile.permissions].sort(),
    grants: profile.grants.map(grant => JSON.stringify([
      grant.role,
      grant.scopeType,
      grant.branchId,
      grant.locationId ?? null,
      [...grant.permissions].sort(),
    ])).sort(),
  });
}

async function fetchSession() {
  if (typeof authApi.refresh === 'function') {
    try {
      const result = await authApi.refresh();
      if (result?.data && typeof result.data.accessToken === 'string') {
        return { profile: parseUser(result.data.user), accessToken: result.data.accessToken };
      }
    } catch (error) {
      if (!isAxiosError(error) || error.response?.status !== 404) throw error;
    }
  }
  const result = await authApi.getProfile();
  return { profile: parseUser(result.data), accessToken: undefined };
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
  const invalidate = useCallback(() => { resetRequests(); setScopeVersion(v => v + 1); }, []);
  const clear = useCallback(() => {
    operation.current++; invalidate(); disconnectRealtimeSocket(); sessionStorage.removeItem('tms_token');
    sessionStorage.removeItem(BRANCH_STORAGE_KEY);
    localStorage.removeItem('tms_token'); setApiSession(null);
    setToken(null); setUser(null); userRef.current = null; setBranch(undefined); branchRef.current = undefined; setLoading(false);
  }, [invalidate]);
  const acceptProfile = useCallback((profile: User, accessToken?: string) => {
    const previous = userRef.current;
    const savedBranch = !previous ? sessionStorage.getItem(`tms_branch:${profile.id}`) : null;
    let next = savedBranch ? (savedBranch === 'ALL' ? undefined : savedBranch) : branchRef.current;
    if (next && !profile.branches.some(b => b.id === next)) {
      sessionStorage.removeItem(`tms_branch:${profile.id}`);
      clear(); setError('Chi nhánh đang chọn không còn được cấp. Vui lòng đăng nhập lại và chọn phạm vi hợp lệ.'); return;
    }
    if (!next && !profile.companyScope && profile.branches.length === 1) next = profile.branches[0].id;
    // A session refresh can return the same access in a different order.
    if (!previous || accessScopeKey(previous) !== accessScopeKey(profile) || next !== branchRef.current) invalidate();
    userRef.current = profile; setUser(profile);
    branchRef.current = next; setBranch(next);
    sessionStorage.setItem(`tms_branch:${profile.id}`, next || 'ALL');
    if (next) sessionStorage.setItem(BRANCH_STORAGE_KEY, next);
    else sessionStorage.removeItem(BRANCH_STORAGE_KEY);
    if (accessToken) {
      sessionStorage.setItem('tms_token', accessToken);
      setToken(accessToken);
    }
    setApiSession(accessToken ?? sessionStorage.getItem('tms_token'), next);
  }, [invalidate, clear]);
  const retry = useCallback(async () => {
    const saved = sessionStorage.getItem('tms_token');
    if (!saved) { setLoading(false); return; }
    const seq = ++operation.current;
    setError(null); setLoading(true); setApiSession(saved, branchRef.current);
    try {
      const { profile, accessToken } = await fetchSession();
      if (seq === operation.current) acceptProfile(profile, accessToken);
    } catch (e) {
      if (seq === operation.current) { setError(apiErrorMessage(e)); setUser(null); }
    } finally { if (seq === operation.current) setLoading(false); }
  }, [acceptProfile]);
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
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      const seq = operation.current;
      try {
        const { profile, accessToken } = await fetchSession();
        if (!disposed && seq === operation.current) acceptProfile(profile, accessToken);
      } catch (error) {
        if (!disposed && seq === operation.current && isAxiosError(error) && error.response?.status === 401) {
          clear();
          setError('Phiên đã hết hạn, bị thu hồi hoặc tài khoản đã bị khóa. Vui lòng đăng nhập lại.');
        }
      } finally { inFlight = false; }
    };
    const timer = window.setInterval(() => void refresh(), 60000);
    const focus = () => void refresh();
    const forbidden = () => { setError('Bạn không có quyền thực hiện thao tác này trong phạm vi hiện tại.'); void refresh(); };
    window.addEventListener('focus', focus);
    window.addEventListener('tms:forbidden', forbidden);
    return () => { disposed = true; clearInterval(timer); window.removeEventListener('focus', focus); window.removeEventListener('tms:forbidden', forbidden); };
  }, [hasToken, isAuthenticated, acceptProfile, clear]);
  const startSession = async (request: () => Promise<{ data: { user: unknown; accessToken: unknown } }>) => {
    clear(); setError(null);
    const seq = ++operation.current;
    const response = await request();
    const profile = parseUser(response.data.user);
    if (typeof response.data.accessToken !== 'string') throw new Error('Phản hồi phiên không hợp lệ');
    if (seq !== operation.current) return;
    sessionStorage.setItem('tms_token', response.data.accessToken);
    setToken(response.data.accessToken); setApiSession(response.data.accessToken); acceptProfile(profile);
  };
  const login = (username: string, password: string) => startSession(() => authApi.login(username, password));
  const loginDemo = (role: DemoRole) => startSession(() => authApi.demoLogin(role));
  const logout = async () => {
    // Start revocation with the current bearer token before clearing the protected UI.
    const pending = authApi.logout();
    clear(); setError(null);
    const seq = operation.current;
    try { await pending; } catch { if (seq === operation.current) setError('Đã xóa phiên trên trình duyệt; chưa xác nhận thu hồi tại server do lỗi kết nối. Token còn hiệu lực tới khi hết hạn.'); }
  };
  const setBranchId = (id?: string) => {
    const profile = userRef.current;
    if (!profile || (id && !profile.branches.some(b => b.id === id))) return;
    if (!id && !profile.companyScope && profile.branches.length === 1) id = profile.branches[0].id;
    if (id === branchRef.current) return;
    invalidate(); branchRef.current = id; setBranch(id);
    if (id) sessionStorage.setItem(BRANCH_STORAGE_KEY, id);
    else sessionStorage.removeItem(BRANCH_STORAGE_KEY);
    sessionStorage.setItem(`tms_branch:${profile.id}`, id || 'ALL');
    setApiSession(sessionStorage.getItem('tms_token'), id);
  };
  const can = (permission: string, scope?: ResourceScope) => {
    if (branchId && scope?.branchId && branchId !== scope.branchId) return false;
    const targetBranch = scope?.branchId || branchId;
    return !!user?.grants.some(grant => {
      if (!grant.permissions.includes(permission)) return false;
      if (grant.scopeType === 'COMPANY') return true;
      if (targetBranch && grant.branchId !== targetBranch) return false;
      return grant.scopeType !== 'LOCATION' || !scope?.locationId || grant.locationId === scope.locationId;
    });
  };
  return <AuthContext.Provider value={{ user, token, login, loginDemo, logout, loading, error, retry, branchId, setBranchId, can, scopeVersion }}>{children}</AuthContext.Provider>;
};
export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
};
