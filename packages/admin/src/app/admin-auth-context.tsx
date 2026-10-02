import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { bootstrapOwner as requestBootstrapOwner, login as requestLogin, logout as requestLogout, me, type AdminLoginCredentials, type AdminRole } from '../api/adminAuth';

/**
 * 管理员认证上下文（packages/admin 骨架）：
 * 挂载 GET /me 三态（loading/authed/anon）；登录成功后 refresh 身份；logout 本地清态。
 * adminToken 由后端 cookie 管理，前端不存明文。
 */

export type AdminAuthStatus = 'loading' | 'authed' | 'anon';

interface AdminAuthContextValue {
  status: AdminAuthStatus;
  email: string | null;
  role: AdminRole | null;
  bootstrapRequired: boolean;
  error: string | null;
  login: (credentials: AdminLoginCredentials) => Promise<void>;
  bootstrapOwner: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const DEFAULT_CONTEXT: AdminAuthContextValue = {
  status: 'loading',
  email: null,
  role: null,
  bootstrapRequired: false,
  error: null,
  login: async () => undefined,
  bootstrapOwner: async () => undefined,
  logout: async () => undefined,
};

const AdminAuthContext = createContext<AdminAuthContextValue>(DEFAULT_CONTEXT);

export function AdminAuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AdminAuthStatus>('loading');
  const [email, setEmail] = useState<string | null>(null);
  const [role, setRole] = useState<AdminRole | null>(null);
  const [bootstrapRequired, setBootstrapRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const refresh = useCallback(async () => {
    setStatus('loading');
    setError(null);
    try {
      const current = await me();
      if (!mountedRef.current) return;
      if (current === null) {
        setEmail(null);
        setRole(null);
        setBootstrapRequired(false);
        setStatus('anon');
        return;
      }
      setEmail(current.email);
      setRole(current.role);
      setBootstrapRequired(current.bootstrapRequired);
      setStatus('authed');
    } catch (refreshError) {
      if (!mountedRef.current) return;
      setEmail(null);
      setRole(null);
      setBootstrapRequired(false);
      setStatus('anon');
      setError(`无法连接服务器：${messageOf(refreshError)}`);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleLogin = useCallback(async (credentials: AdminLoginCredentials) => {
    await requestLogin(credentials);
    await refresh();
  }, [refresh]);

  const handleLogout = useCallback(async () => {
    try {
      await requestLogout();
    } catch {
      // best-effort：登出请求失败也本地清态
    }
    if (!mountedRef.current) return;
    setEmail(null);
    setRole(null);
    setBootstrapRequired(false);
    setStatus('anon');
    setError(null);
  }, []);

  const handleBootstrapOwner = useCallback(async (ownerEmail: string, password: string) => {
    await requestBootstrapOwner(ownerEmail, password);
    await refresh();
  }, [refresh]);

  return (
    <AdminAuthContext.Provider value={{
      status,
      email: status === 'authed' ? email : null,
      role: status === 'authed' ? role : null,
      bootstrapRequired: status === 'authed' && bootstrapRequired,
      error,
      login: handleLogin,
      bootstrapOwner: handleBootstrapOwner,
      logout: handleLogout,
    }}>
      {children}
    </AdminAuthContext.Provider>
  );
}

export function useAdminAuth(): AdminAuthContextValue {
  return useContext(AdminAuthContext);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
