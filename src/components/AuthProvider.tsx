import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { AuthUser } from '@/lib/types';
import { getSession, onAuthChange } from '@/lib/backend';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  refresh: async () => undefined,
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    const off = onAuthChange((next) => {
      if (!alive) return;
      setUser(next);
      setLoading(false);
    });
    void getSession()
      .then((session) => {
        if (!alive) return;
        setUser((prev) => (prev && prev.id === session?.id ? prev : session));
        setLoading(false);
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      off();
    };
  }, []);

  const refresh = useCallback(async () => {
    const session = await getSession().catch(() => null);
    setUser(session);
  }, []);

  const value = useMemo(() => ({ user, loading, refresh }), [user, loading, refresh]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}
