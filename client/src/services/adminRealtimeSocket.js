import API_URL, { apiRequest, PASSIVE_REQUEST } from "./api.js";

const ADMIN_REALTIME_PATH = "/api/admin/realtime";
// Capped exponential backoff. Resets to the first step whenever the server
// confirms the connection with connection.ready.
const BACKOFF_STEPS_MS = [1000, 2000, 4000, 8000, 16000, 30000];
// Bounded FIFO de-dupe of eventIds, so a reconnect replay (or any duplicate
// delivery) is dropped instead of re-triggering every subscriber's refetch.
const DEDUPE_LIMIT = 200;

function realtimeUrl() {
  const base = API_URL || window.location.origin;
  const url = new URL(ADMIN_REALTIME_PATH, base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

// One shared connection for the authenticated Admin session. Server-push
// only: the socket is never sent a message (the server closes the
// connection if it receives one), so there is no client-side heartbeat to
// implement -- the browser answers protocol-level pings on its own.
export function createAdminRealtimeSocket({
  onEvent,
  onAuthExpired = () => {},
}) {
  let socket = null;
  let reconnectTimer = null;
  let backoffIndex = 0;
  let closedByCaller = false;
  const seenEventIds = new Set();
  const seenOrder = [];

  function remember(eventId) {
    if (seenEventIds.has(eventId)) return false;
    seenEventIds.add(eventId);
    seenOrder.push(eventId);
    if (seenOrder.length > DEDUPE_LIMIT) seenEventIds.delete(seenOrder.shift());
    return true;
  }

  function scheduleReconnect() {
    if (closedByCaller) return;
    const delay =
      BACKOFF_STEPS_MS[Math.min(backoffIndex, BACKOFF_STEPS_MS.length - 1)];
    backoffIndex += 1;
    reconnectTimer = setTimeout(open, delay);
  }

  function expireSession() {
    if (closedByCaller) return;
    closedByCaller = true;
    clearTimeout(reconnectTimer);
    socket?.close();
    socket = null;
    onAuthExpired();
  }

  function open() {
    if (closedByCaller) return;
    socket = new WebSocket(realtimeUrl());
    socket.onmessage = (message) => {
      let event;
      try {
        event = JSON.parse(message.data);
      } catch {
        return;
      }
      if (event.type === "connection.ready") {
        backoffIndex = 0;
        onEvent(event);
        return;
      }
      if (!event.eventId || !remember(event.eventId)) return;
      onEvent(event);
    };
    socket.onclose = async (event) => {
      socket = null;
      if (closedByCaller) return;
      if (event?.code === 4001) {
        expireSession();
        return;
      }
      scheduleReconnect();
      // Browsers hide an upgrade's HTTP 401 behind an abnormal close. Confirm
      // it with a passive HTTP check; network errors still use normal backoff.
      try {
        await apiRequest("/api/admin/auth/session", {
          ...PASSIVE_REQUEST,
          signal: AbortSignal.timeout(5000),
        });
      } catch (error) {
        if (error.status === 401) {
          expireSession();
        }
      }
    };
    socket.onerror = () => {
      socket?.close();
    };
  }

  open();

  return {
    close() {
      closedByCaller = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      socket?.close();
      socket = null;
    },
  };
}
