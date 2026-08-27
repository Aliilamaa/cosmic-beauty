import { useEffect, useMemo, useState } from "react";
import * as authApi from "../services/authApi.js";
import { AuthContext } from "../hooks/useAuth.js";

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    authApi
      .restoreSession()
      .then(
        (sessionUser) => active && setUser(sessionUser),
        () => active && setUser(null)
      )
      .finally(() => active && setLoading(false));
    const clear = () => setUser(null);
    window.addEventListener("admin:unauthorized", clear);
    return () => {
      active = false;
      window.removeEventListener("admin:unauthorized", clear);
    };
  }, []);

  const value = useMemo(
    () => ({
      user,
      loading,
      async login(credentials) {
        const authenticatedUser = await authApi.login(credentials);
        setUser(authenticatedUser);
      },
      async logout() {
        try {
          await authApi.logout();
        } finally {
          setUser(null);
        }
      },
      requireReauthentication() {
        authApi.clearLocalSession();
        setUser(null);
      },
    }),
    [loading, user]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
