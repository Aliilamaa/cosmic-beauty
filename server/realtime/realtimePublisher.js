import { randomUUID } from "node:crypto";

import { ADMIN_ROLES } from "../utils/adminPermissions.js";

const ADMIN_EVENT_ROLES = Object.freeze({
  "order.created": [ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF],
  "order.updated": [ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF],
  "inventory.updated": [ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF],
  "product.updated": [ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF],
  "notification.created": [ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF],
  "notification.updated": [ADMIN_ROLES.ADMIN, ADMIN_ROLES.STAFF],
  "transaction.created": [ADMIN_ROLES.ADMIN],
  "revenue.updated": [ADMIN_ROLES.ADMIN],
});

const PUBLIC_EVENT_TYPES = new Set([
  "product.availability_changed",
  "product.storefront_changed",
]);

function requiredText(value, name) {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError(`${name} is required`);
  }
  return value.trim();
}

function eventVersion(value) {
  if (value === undefined || value === null) return undefined;
  if (
    (typeof value === "number" && Number.isSafeInteger(value) && value >= 1) ||
    (typeof value === "string" && /^[1-9]\d*$/.test(value))
  ) {
    return value;
  }
  throw new TypeError("Realtime event version is invalid");
}

export function createRealtimePublisher({
  createEventId = randomUUID,
  now = () => new Date(),
} = {}) {
  const listeners = new Set();

  function buildEvent(type, { entityId, version } = {}) {
    const event = {
      eventId: requiredText(createEventId(), "Realtime event ID"),
      type: requiredText(type, "Realtime event type"),
      occurredAt: now().toISOString(),
    };
    if (entityId !== undefined && entityId !== null) {
      event.entityId = requiredText(entityId, "Realtime entity ID");
    }
    const normalizedVersion = eventVersion(version);
    if (normalizedVersion !== undefined) event.version = normalizedVersion;
    return Object.freeze(event);
  }

  function dispatch(message) {
    for (const listener of listeners) {
      try {
        listener(message);
      } catch {
        // Realtime delivery must never turn a committed REST mutation into an
        // apparent failure. A broken subscriber is isolated from the writer.
      }
    }
    return message.event;
  }

  function publishAdmin(type, data = {}, { recipientUserId = null } = {}) {
    const roles = ADMIN_EVENT_ROLES[type];
    if (!roles) throw new TypeError("Unsupported Admin realtime event type");
    return dispatch({
      audience: "admin",
      roles,
      recipientUserId,
      event: buildEvent(type, data),
    });
  }

  function publishPublic(type, data = {}) {
    if (!PUBLIC_EVENT_TYPES.has(type)) {
      throw new TypeError("Unsupported public realtime event type");
    }
    return dispatch({
      audience: "storefront",
      roles: [],
      recipientUserId: null,
      event: buildEvent(type, data),
    });
  }

  function subscribe(listener) {
    if (typeof listener !== "function") {
      throw new TypeError("Realtime subscriber must be a function");
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return { publishAdmin, publishPublic, subscribe };
}

export const REALTIME_ADMIN_EVENT_TYPES = Object.freeze(
  Object.keys(ADMIN_EVENT_ROLES)
);
export const REALTIME_PUBLIC_EVENT_TYPES = Object.freeze([
  ...PUBLIC_EVENT_TYPES,
]);
