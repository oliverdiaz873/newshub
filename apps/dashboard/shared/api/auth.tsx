'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getApiBase } from '@/shared/api/config';

const API_BASE = getApiBase();

// CSRF custom header (Fase 4): cookie-authenticated endpoints require it
// API-side (CookieCsrfGuard). A cross-site simple request cannot set custom
// headers, so its presence proves a cooperating same-origin caller. Sent on
// every API call; harmless for Bearer-authenticated endpoints.
const CSRF_HEADERS = { 'X-Requested-With': 'XMLHttpRequest' } as const;

export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
  role: string;
}

export type ApiFetch = (path: string, init?: RequestInit) => Promise<Response>;

interface AuthState {
  user: SessionUser | null;
  ready: boolean;
  login: (email: string, password: string) => Promise<string | null>;
  logout: () => Promise<void>;
  apiFetch: ApiFetch;
}

const AuthContext = createContext<AuthState | null>(null);

function loadToken(): string | null {
  try {
    return sessionStorage.getItem('nh_access');
  } catch {
    return null;
  }
}

function saveToken(token: string | null) {
  try {
    if (token) sessionStorage.setItem('nh_access', token);
    else sessionStorage.removeItem('nh_access');
  } catch {
    // Storage unavailable (SSR/private mode): session simply won't persist.
  }
}

/**
 * M1 single-flight: concurrent callers (boot restore racing a 401 retry)
 * share one Promise and produce a single HTTP refresh. Rotation + reuse
 * detection would burn the family on a double spend. Cleared on settle so
 * later legitimate refreshes still work.
 */
let refreshInflight: Promise<string | null> | null = null;

async function tryRefresh(): Promise<string | null> {
  if (refreshInflight) return refreshInflight;
  refreshInflight = (async () => {
    try {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: { ...CSRF_HEADERS },
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { accessToken: string; user: SessionUser };
      saveToken(body.accessToken);
      return body.accessToken;
    } catch {
      return null;
    }
  })();
  try {
    return await refreshInflight;
  } finally {
    refreshInflight = null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [ready, setReady] = useState(false);
  const booted = useRef(false);

  // M1 silent restore: fresh tabs recover the session from the HttpOnly
  // refresh cookie. Runs once per mount (StrictMode-safe); anonymous +
  // ready when there is no valid session.
  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    (async () => {
      try {
        let token = loadToken();
        if (!token) {
          token = await tryRefresh();
        } else {
          // A stored access token alone does not populate the session:
          // validate it so full-page loads hydrate `user` instead of
          // bouncing to /login. On expiry, fall back to refresh.
          try {
            const me = await fetch(`${API_BASE}/auth/me`, {
              headers: { Authorization: `Bearer ${token}` },
              credentials: 'include',
            });
            if (me.status === 401) {
              saveToken(null);
              token = await tryRefresh();
            } else if (me.ok) {
              setUser(((await me.json()) as SessionUser | null) ?? null);
              return;
            } else {
              return;
            }
          } catch {
            // Profile is best-effort; fall through to refresh below.
          }
        }
        if (token) {
          try {
            const me = await fetch(`${API_BASE}/auth/me`, {
              headers: { Authorization: `Bearer ${token}` },
              credentials: 'include',
            });
            if (me.ok) setUser(((await me.json()) as SessionUser | null) ?? null);
          } catch {
            // Profile is best-effort; token alone still unlocks requests.
          }
        }
      } finally {
        setReady(true);
      }
    })();
  }, []);

  const apiFetch = useCallback(async (path: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set('X-Requested-With', CSRF_HEADERS['X-Requested-With']);
    const token = loadToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    // Never override Content-Type for FormData: the browser must set the
    // multipart boundary itself, otherwise uploads break.
    const isForm = typeof FormData !== 'undefined' && init.body instanceof FormData;
    if (init.body !== undefined && !isForm && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    let res = await fetch(`${API_BASE}${path}`, { ...init, headers, credentials: 'include' });
    if (res.status === 401 && token) {
      const fresh = await tryRefresh();
      if (fresh) {
        const retry = new Headers(headers);
        retry.set('Authorization', `Bearer ${fresh}`);
        res = await fetch(`${API_BASE}${path}`, { ...init, headers: retry, credentials: 'include' });
      }
    }
    return res;
  }, []);

  const login = useCallback(async (email: string, password: string): Promise<string | null> => {
    const res = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...CSRF_HEADERS },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { code?: string } | null;
      return body?.code ?? `http_${res.status}`;
    }
    const body = (await res.json()) as { accessToken: string; user: SessionUser };
    saveToken(body.accessToken);
    setUser(body.user);
    setReady(true);
    try {
      const me = await fetch(`${API_BASE}/auth/me`, {
        headers: { Authorization: `Bearer ${body.accessToken}` },
        credentials: 'include',
      });
      if (me.ok) setUser(((await me.json()) as SessionUser) ?? body.user);
    } catch {
      // Login already succeeded; profile refresh is best-effort.
    }
    return null;
  }, []);

  const logout = useCallback(async () => {
    try {
      await fetch(`${API_BASE}/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: { ...CSRF_HEADERS },
      });
    } catch {
      // Logout is best-effort; local session is cleared regardless.
    }
    saveToken(null);
    setUser(null);
    setReady(true);
  }, []);

  const value = useMemo(
    () => ({ user, ready, login, logout, apiFetch }),
    [user, ready, login, logout, apiFetch],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider.');
  return ctx;
}
