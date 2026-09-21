import { useCallback, useEffect, useRef } from "react";
import { useAuth } from "../hooks/useAuth.js";
import { RealtimeContext } from "../hooks/useRealtime.js";
import { createAdminRealtimeSocket } from "../services/adminRealtimeSocket.js";

export function RealtimeProvider({ children }) {
  const { user, requireReauthentication } = useAuth();
  const listenersRef = useRef(new Map());

  const dispatch = useCallback((event) => {
    if (event.type === "connection.ready") {
      for (const handlers of listenersRef.current.values())
        for (const handler of handlers) handler(event);
      return;
    }
    const handlers = listenersRef.current.get(event.type);
    if (handlers) for (const handler of handlers) handler(event);
  }, []);

  // One connection per authenticated session. Closed on logout (user
  // becomes null) and on unmount -- nothing outlives the provider.
  useEffect(() => {
    if (!user) return undefined;
    const socket = createAdminRealtimeSocket({
      onEvent: dispatch,
      onAuthExpired: requireReauthentication,
    });
    return () => socket.close();
  }, [user, dispatch, requireReauthentication]);

  const subscribe = useCallback((type, handler) => {
    let handlers = listenersRef.current.get(type);
    if (!handlers) {
      handlers = new Set();
      listenersRef.current.set(type, handlers);
    }
    handlers.add(handler);
    return () => handlers.delete(handler);
  }, []);

  return (
    <RealtimeContext.Provider value={{ subscribe }}>
      {children}
    </RealtimeContext.Provider>
  );
}
