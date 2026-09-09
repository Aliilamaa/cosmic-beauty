import { randomUUID } from "node:crypto";

import { WebSocket, WebSocketServer } from "ws";

import { ADMIN_ROLES } from "../utils/adminPermissions.js";

export const ADMIN_REALTIME_PATH = "/api/admin/realtime";
export const STOREFRONT_REALTIME_PATH = "/api/storefront/realtime";

const CLOSE_POLICY_VIOLATION = 1008;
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
  let heartbeatRunning = false;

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
        storefrontServer.handleUpgrade(request, socket, head, (webSocket) => {
          storefrontServer.emit("connection", webSocket, request);
        });
        return;
      }
      const token = cookieValue(request.headers.cookie, sessionCookieName);
      const session = await authenticateSession(token);
      if (
        !session ||
        ![ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF].includes(session.user.role)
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
        message.roles.includes(connection.role) &&
        (!message.recipientUserId ||
          message.recipientUserId === connection.userId)
      ) {
        try {
          socket.send(serialized);
        } catch {
          socket.terminate();
        }
      }
    }
  });

  const heartbeat = setInterval(async () => {
    if (heartbeatRunning) return;
    heartbeatRunning = true;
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
        if (!socket.isAlive || connection.expiresAt <= now()) {
          socket.terminate();
          continue;
        }
        try {
          const session = await validateSession(connection.sessionId);
          if (
            !session ||
            ![ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF].includes(session.user.role)
          ) {
            socket.terminate();
            continue;
          }
          connection.role = session.user.role;
          connection.expiresAt = new Date(session.expiresAt);
        } catch {
          socket.terminate();
          continue;
        }
        socket.isAlive = false;
        socket.ping();
      }
    } finally {
      heartbeatRunning = false;
    }
  }, heartbeatMilliseconds);
  heartbeat.unref?.();

  function close() {
    clearInterval(heartbeat);
    unsubscribe();
    server.off("upgrade", upgrade);
    for (const socket of adminConnections.keys()) socket.terminate();
    for (const socket of storefrontConnections) socket.terminate();
    adminConnections.clear();
    storefrontConnections.clear();
    adminServer.close();
    storefrontServer.close();
  }

  return {
    close,
    connectionCounts: () => ({
      admin: adminConnections.size,
      storefront: storefrontConnections.size,
    }),
  };
}
