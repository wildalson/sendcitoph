import {
  createContext,
  useContext,
  useState,
  useEffect,
  ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { setAuthTokenGetter } from "@workspace/api-client-react";

interface AuthUser {
  id: number;
  username: string;
  email: string;
  phone?: string | null;
  companyName?: string | null;
  role: "admin" | "client";
  status: "active" | "suspended";
  smsRate: number;
  permissions?: import("@workspace/api-zod/permissions").PermissionMap;
  balance: number;
  emailVerified: boolean;
  phoneVerified: boolean;
  smppHost?: string | null;
  smppPort?: string | null;
  smppSystemId?: string | null;
  smppPassword?: string | null;
  httpApiKey?: string | null;
  createdAt: string;
}

interface AuthContextType {
  user: AuthUser | null;
  token: string | null;
  login: (token: string, user: AuthUser, remember?: boolean) => void;
  logout: () => void;
  updateUser: (user: AuthUser) => void;
  isLoading: boolean;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const cache = useQueryClient();
  const storage = sessionStorage.getItem("sms_token")
    ? sessionStorage
    : localStorage;
  useEffect(() => {
    const stored = storage.getItem("sms_token");
    if (!stored) {
      setIsLoading(false);
      return;
    }

    setToken(stored);
    setAuthTokenGetter(() => stored);

    fetch("/api/auth/me", { headers: { Authorization: `Bearer ${stored}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((fresh) => {
        if (fresh) {
          setUser(fresh);
          storage.setItem("sms_user", JSON.stringify(fresh));
        } else {
          storage.removeItem("sms_token");
          storage.removeItem("sms_user");
          setToken(null);
          setAuthTokenGetter(null);
        }
      })
      .catch(() => {
        const storedUser = storage.getItem("sms_user");
        if (storedUser) {
          try {
            setUser(JSON.parse(storedUser));
          } catch {
            /* ignore */
          }
        }
      })
      .finally(() => setIsLoading(false));
  }, []);

  function login(
    newToken: string,
    newUser: AuthUser,
    remember = !!localStorage.getItem("sms_token"),
  ) {
    if (user?.id !== newUser.id) cache.clear();
    const storage = remember ? localStorage : sessionStorage;
    const other = remember ? sessionStorage : localStorage;
    other.removeItem("sms_user");
    other.removeItem("sms_token");
    setToken(newToken);
    setUser(newUser);
    storage.setItem("sms_token", newToken);
    storage.setItem("sms_user", JSON.stringify(newUser));
    setAuthTokenGetter(() => newToken);
  }

  function logout() {
    cache.clear();
    setToken(null);
    setUser(null);
    storage.removeItem("sms_token");
    storage.removeItem("sms_user");
    setAuthTokenGetter(null);
  }

  function updateUser(newUser: AuthUser) {
    setUser(newUser);
    storage.setItem("sms_user", JSON.stringify(newUser));
  }

  return (
    <AuthContext.Provider
      value={{ user, token, login, logout, updateUser, isLoading }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
