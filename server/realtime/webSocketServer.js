import { randomUUID } from "node:crypto";

import { WebSocket, WebSocketServer } from "ws";

import { ADMIN_ROLES } from "../utils/adminPermissions.js";

export const ADMIN_REALTIME_PATH = "/api/admin/realtime";
export const STOREFRONT_REALTIME_PATH = "/api/storefront/realtime";

const CLOSE_POLICY_VIOLATION = 1008;
const CLOSE_AUTH_EXPIRED = 4001;
const HEARTBEAT_MILLISECONDS = 30_000;
const MAX_INBOUND_PAYLOAD_BYTES = 1_024;

function cookieValue(header, name) {
  if (typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    if (key !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

function rejectUpgrade(socket, status, message) {
  if (!socket.destroyed) {
    socket.write(
      `HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
    );
    socket.destroy();
  }
}

function readyEvent(now) {
  return {
    eventId: randomUUID(),
    type: "connection.ready",
    occurredAt: now().toISOString(),
    requiresRefetch: true,
  };
}

function safeSend(socket, event) {
  if (socket.readyState !== WebSocket.OPEN) return;
  try {
    socket.send(JSON.stringify(event));
  } catch {
    socket.terminate();
  }
}

export function createRealtimeWebSocketServer({
  server,
  publisher,
  clientUrl,
  sessionCookieName,
  authenticateSession,
  validateSession,
  heartbeatMilliseconds = HEARTBEAT_MILLISECONDS,
  now = () => new Date(),
}) {
  if (!server?.on || !publisher?.subscribe) {
    throw new TypeError("Realtime server dependencies are invalid");
  }

  const adminServer = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    perMessageDeflate: false,
    maxPayload: MAX_INBOUND_PAYLOAD_BYTES,
  });
  const storefrontServer = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    perMessageDeflate: false,
    maxPayload: MAX_INBOUND_PAYLOAD_BYTES,
  });
  const adminConnections = new Map();
  const storefrontConnections = new Set();
  const pendingDeliveries = new Set();
  let heartbeatRunning = false;
  /* Set by stopAccepting() so admission stops before anything is torn down. The
     upgrade handler awaits authentication, so it is checked on both sides of that
     await: otherwise an upgrade already in flight resumes afterwards and registers a
     socket into a registry close() has already cleared. */
  let closing = false;
  let heartbeatSweep = null;

  function registerSocket(socket, registry, connection = null) {
    socket.isAlive = true;
    socket.on("pong", () => {
      socket.isAlive = true;
    });
    socket.on("message", () => {
      socket.close(
        CLOSE_POLICY_VIOLATION,
        "Realtime connections are server-push only"
      );
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      if (registry instanceof Map) registry.delete(socket);
      else registry.delete(socket);
    });
    if (registry instanceof Map) registry.set(socket, connection);
    else registry.add(socket);
    safeSend(socket, readyEvent(now));
  }

  adminServer.on("connection", (socket, _request, session) => {
    registerSocket(socket, adminConnections, {
      sessionId: session.sessionId,
      userId: session.user.id,
      role: session.user.role,
      expiresAt: new Date(session.expiresAt),
    });
  });
  storefrontServer.on("connection", (socket) => {
    registerSocket(socket, storefrontConnections);
  });

  async function upgrade(request, socket, head) {
    try {
      if (closing) {
        rejectUpgrade(socket, 503, "Service Unavailable");
        return;
      }
      const path = new URL(request.url, "http://localhost").pathname;
      if (![ADMIN_REALTIME_PATH, STOREFRONT_REALTIME_PATH].includes(path)) {
        rejectUpgrade(socket, 404, "Not Found");
        return;
      }
      if (request.headers.origin !== clientUrl) {
        rejectUpgrade(socket, 403, "Forbidden");
        return;
      }
      if (path === STOREFRONT_REALTIME_PATH) {
        if (closing) {
          rejectUpgrade(socket, 503, "Service Unavailable");
          return;
        }
        storefrontServer.handleUpgrade(request, socket, head, (webSocket) => {
          storefrontServer.emit("connection", webSocket, request);
        });
        return;
      }
      const token = cookieValue(request.headers.cookie, sessionCookieName);
      const session = await authenticateSession(token, { passive: true });
      // Shutdown may have begun while authentication was in flight.
      if (closing) {
        rejectUpgrade(socket, 503, "Service Unavailable");
        return;
      }
      if (
        !session ||
        ![ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF].includes(session.user?.role) ||
        !(new Date(session.expiresAt) > now())
      ) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }
      adminServer.handleUpgrade(request, socket, head, (webSocket) => {
        adminServer.emit("connection", webSocket, request, session);
      });
    } catch {
      rejectUpgrade(socket, 500, "Internal Server Error");
    }
  }

  server.on("upgrade", upgrade);

  async function refreshSession(socket, connection) {
    try {
      if (!(connection.expiresAt > now())) {
        socket.close(CLOSE_AUTH_EXPIRED, "Authentication required");
        return null;
      }
      const session = await validateSession(connection.sessionId);
      if (
        !session ||
        session.sessionId !== connection.sessionId ||
        session.user?.id !== connection.userId ||
        ![ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF].includes(session.user.role) ||
        !(new Date(session.expiresAt) > now())
      ) {
        socket.close(CLOSE_AUTH_EXPIRED, "Authentication required");
        return null;
      }
      connection.role = session.user.role;
      connection.expiresAt = new Date(session.expiresAt);
      return session;
    } catch {
      socket.terminate();
      return null;
    }
  }

  const unsubscribe = publisher.subscribe((message) => {
    const serialized = JSON.stringify(message.event);
    if (message.audience === "storefront") {
      for (const socket of storefrontConnections) {
        if (socket.readyState !== WebSocket.OPEN) continue;
        try {
          socket.send(serialized);
        } catch {
          socket.terminate();
        }
      }
      return;
    }
    for (const [socket, connection] of adminConnections) {
      if (
        socket.readyState === WebSocket.OPEN &&
        (!message.recipientUserId ||
          message.recipientUserId === connection.userId)
      ) {
        // Revalidate before protected delivery, not just every 30s. Chain per
        // connection to retain event order; shutdown settles all pending checks.
        const delivery = (connection.delivery ?? Promise.resolve())
          .then(async () => {
            if (closing || socket.readyState !== WebSocket.OPEN) return;
            const session = await refreshSession(socket, connection);
            if (
              !closing &&
              session &&
              message.roles.includes(session.user.role)
            )
              safeSend(socket, message.event);
          })
          .catch(() => socket.terminate());
        connection.delivery = delivery;
        pendingDeliveries.add(delivery);
        void delivery.finally(() => pendingDeliveries.delete(delivery));
      }
    }
  });

  async function heartbeatSweepOnce() {
    try {
      for (const socket of storefrontConnections) {
        if (!socket.isAlive) {
          socket.terminate();
          continue;
        }
        socket.isAlive = false;
        socket.ping();
      }
      for (const [socket, connection] of adminConnections) {
        if (!socket.isAlive) {
          socket.terminate();
          continue;
        }
        if (!(await refreshSession(socket, connection))) continue;
        socket.isAlive = false;
        socket.ping();
      }
    } finally {
      heartbeatRunning = false;
    }
  }

  const heartbeat = setInterval(() => {
    if (heartbeatRunning || closing) return;
    heartbeatRunning = true;
    /* Retained so shutdown can await a sweep that is mid validateSession() -- a
       database query that would otherwise still be running when the pool is ended. */
    heartbeatSweep = heartbeatSweepOnce();
  }, heartbeatMilliseconds);
  heartbeat.unref?.();

  /* Stop admitting, without tearing anything down. Separating this from close()
     is what makes a drain possible: existing sockets remain registered until
     close(), while new upgrades and protected deliveries are refused. */
  function stopAccepting() {
    closing = true;
    server.off("upgrade", upgrade);
  }

  function openSocketCount() {
    return adminConnections.size + storefrontConnections.size;
  }

  /* Returns a promise now. A blanket terminate() destroys the TCP connection with no
     close frame and no flush, so clients see a transport error rather than a clean
     shutdown; 1001 "going away" lets them settle and reconnect elsewhere. Stragglers
     are still terminated once the drain budget is gone. */
  async function close({ drainMilliseconds = 0, pollMilliseconds = 25 } = {}) {
    stopAccepting();
    clearInterval(heartbeat);
    unsubscribe();

    // Heartbeat and delivery validation can hold database clients; settle both
    // before the caller ends the pool.
    await Promise.all([heartbeatSweep, ...pendingDeliveries]).catch(() => {});

    for (const socket of adminConnections.keys())
      socket.close(1001, "Server shutting down");
    for (const socket of storefrontConnections)
      socket.close(1001, "Server shutting down");

    const drainUntil = Date.now() + drainMilliseconds;
    while (openSocketCount() > 0 && Date.now() < drainUntil) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, pollMilliseconds);
        timer.unref?.();
      });
    }

    for (const socket of adminConnections.keys()) socket.terminate();
    for (const socket of storefrontConnections) socket.terminate();
    adminConnections.clear();
    storefrontConnections.clear();
    adminServer.close();
    storefrontServer.close();
  }

  return {
    close,
    stopAccepting,
    connectionCounts: () => ({
      admin: adminConnections.size,
      storefront: storefrontConnections.size,
    }),
  };
}
