import { useContext, createContext } from "react";

export const RealtimeContext = createContext(null);

const NOOP_REALTIME = { subscribe: () => () => {} };

/**
 * subscribe(eventType, handler) -> unsubscribe
 *
 * eventType  a server realtime event type (e.g. "order.updated").
 * handler    called with the event whenever it arrives. Every event is a
 *            refetch signal, never entity data -- handlers should trigger
 *            the page's own REST refetch, not merge the event into state.
 *            A "connection.ready" event (initial connect or resync after a
 *            reconnect) is broadcast to every subscriber regardless of the
 *            eventType it registered for, since it means "you may have
 *            missed something, refetch."
 *
 * Realtime is a best-effort enhancement, not a requirement (REST is always
 * the authoritative fallback), so this degrades to a no-op subscribe outside
 * a RealtimeProvider rather than throwing -- the same reasoning several
 * pages already apply to the optional ToastContext.
 */
export function useRealtime() {
  return useContext(RealtimeContext) ?? NOOP_REALTIME;
}
