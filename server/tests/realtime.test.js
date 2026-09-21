import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { WebSocket } from "ws";

import { createRealtimePublisher } from "../realtime/realtimePublisher.js";
import {
  ADMIN_REALTIME_PATH,
  createRealtimeWebSocketServer,
  STOREFRONT_REALTIME_PATH,
} from "../realtime/webSocketServer.js";

const ORIGIN = "http://localhost:5173";

for (const trigger of ["heartbeat", "delivery"]) {
  test(`idle timeout closes WebSocket on ${trigger} without refreshing activity`, async (t) => {
    const server = createServer((_request, response) => response.end());
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const publisher = createRealtimePublisher();
    let elapsed = 0;
    let checks = 0;
    const realtime = createRealtimeWebSocketServer({
      server,
      publisher,
      clientUrl: ORIGIN,
      sessionCookieName: "session",
      authenticateSession: async (token, options) => {
        assert.equal(token, "admin");
        assert.deepEqual(options, { passive: true });
        return sessionFor("admin");
      },
      validateSession: async (id) => {
        assert.equal(id, "session-admin");
        checks += 1;
        return elapsed < 30 * 60_000 ? sessionFor("admin") : null;
      },
      heartbeatMilliseconds: trigger === "heartbeat" ? 20 : 60_000,
    });
    t.after(async () => {
      await realtime.close();
      server.close();
    });
    const { socket, firstMessage } = await openSocket(
      `ws://127.0.0.1:${server.address().port}${ADMIN_REALTIME_PATH}`,
      {
        origin: ORIGIN,
        headers: { Cookie: "session=admin" },
      }
    );
    t.after(() => socket.terminate());
    await firstMessage;
    elapsed = 30 * 60_000 - 1;
    const delivered = nextMessage(socket);
    publisher.publishAdmin("order.updated", { entityId: "order-1" });
    await delivered;
    assert.ok(checks > 0);
    const closed = nextClose(socket);
    elapsed += 1;
    if (trigger === "delivery")
      publisher.publishAdmin("order.updated", { entityId: "order-2" });
    assert.equal((await closed).code, 4001);
  });
}

function nextMessage(socket) {
  return new Promise((resolve, reject) => {
    socket.once("message", (data) => resolve(JSON.parse(data.toString())));
    socket.once("error", reject);
  });
}

function openSocket(url, options = {}) {
  const socket = new WebSocket(url, options);
  const firstMessage = nextMessage(socket);
  return new Promise((resolve, reject) => {
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  }).then(() => ({ socket, firstMessage }));
}

function rejectedUpgradeStatus(url, options = {}) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, options);
    socket.once("unexpected-response", (_request, response) => {
      response.resume();
      resolve(response.statusCode);
    });
    socket.once("open", () => {
      socket.terminate();
      reject(new Error("Expected the WebSocket upgrade to be rejected"));
    });
    socket.once("error", reject);
  });
}

function expectNoMessage(socket, durationMilliseconds = 40) {
  return new Promise((resolve, reject) => {
    const onMessage = (data) => {
      clearTimeout(timer);
      reject(new Error(`Unexpected event: ${data.toString()}`));
    };
    const timer = setTimeout(() => {
      socket.off("message", onMessage);
      resolve();
    }, durationMilliseconds);
    socket.once("message", onMessage);
  });
}

function nextClose(socket) {
  return new Promise((resolve) => {
    socket.once("close", (code, reason) =>
      resolve({ code, reason: reason.toString() })
    );
  });
}

function sessionFor(token, overrides = {}) {
  return {
    sessionId: `session-${token}`,
    expiresAt: new Date(Date.now() + 60_000),
    user: { id: `user-${token}`, role: token },
    ...overrides,
  };
}

async function waitFor(check, timeoutMilliseconds = 1_000) {
  const expires = Date.now() + timeoutMilliseconds;
  while (!check()) {
    if (Date.now() >= expires) throw new Error("Timed out waiting for state");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("realtime events use small stable envelopes and server-owned role rules", () => {
  const delivered = [];
  const publisher = createRealtimePublisher({
    createEventId: () => "event-1",
    now: () => new Date("2026-09-07T12:00:00.000Z"),
  });
  publisher.subscribe((message) => delivered.push(message));

  publisher.publishAdmin("transaction.created", {
    entityId: "transaction-1",
  });
  publisher.publishPublic("product.availability_changed", {
    entityId: "product-1",
  });

  assert.deepEqual(delivered[0], {
    audience: "admin",
    roles: ["admin"],
    recipientUserId: null,
    event: {
      eventId: "event-1",
      type: "transaction.created",
      entityId: "transaction-1",
      occurredAt: "2026-09-07T12:00:00.000Z",
    },
  });
  assert.equal(delivered[1].audience, "storefront");
  assert.deepEqual(Object.keys(delivered[1].event), [
    "eventId",
    "type",
    "occurredAt",
    "entityId",
  ]);
  assert.throws(
    () => publisher.publishPublic("order.created", { entityId: "order-1" }),
    /Unsupported public/
  );
});

test("WebSocket role policies isolate operational, financial, and storefront events", async (t) => {
  const server = createServer((_request, response) => response.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const publisher = createRealtimePublisher();
  const realtime = createRealtimeWebSocketServer({
    server,
    publisher,
    clientUrl: ORIGIN,
    sessionCookieName: "cb_admin_session",
    authenticateSession: async (token) =>
      ["admin", "staff"].includes(token)
        ? {
            sessionId: `session-${token}`,
            expiresAt: new Date(Date.now() + 60_000),
            user: { id: `user-${token}`, role: token },
          }
        : null,
    validateSession: async (sessionId) => ({
      sessionId,
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: sessionId.replace("session-", "user-"),
        role: sessionId.replace("session-", ""),
      },
    }),
  });
  t.after(() => {
    realtime.close();
    server.close();
  });

  const address = server.address();
  const base = `ws://127.0.0.1:${address.port}`;
  const adminConnection = await openSocket(`${base}${ADMIN_REALTIME_PATH}`, {
    origin: ORIGIN,
    headers: { Cookie: "cb_admin_session=admin" },
  });
  const staffConnection = await openSocket(`${base}${ADMIN_REALTIME_PATH}`, {
    origin: ORIGIN,
    headers: { Cookie: "cb_admin_session=staff" },
  });
  const storefrontConnection = await openSocket(
    `${base}${STOREFRONT_REALTIME_PATH}`,
    { origin: ORIGIN }
  );
  const admin = adminConnection.socket;
  const staff = staffConnection.socket;
  const storefront = storefrontConnection.socket;
  t.after(() => {
    admin.terminate();
    staff.terminate();
    storefront.terminate();
  });
  assert.equal((await adminConnection.firstMessage).type, "connection.ready");
  assert.equal((await staffConnection.firstMessage).type, "connection.ready");
  assert.equal(
    (await storefrontConnection.firstMessage).type,
    "connection.ready"
  );

  const adminEvent = nextMessage(admin);
  const staffEvent = nextMessage(staff);
  const storefrontIsolation = expectNoMessage(storefront);
  publisher.publishAdmin("order.updated", {
    entityId: "order-1",
    version: 2,
  });
  const receivedAdminEvent = await adminEvent;
  assert.deepEqual(receivedAdminEvent, {
    eventId: receivedAdminEvent.eventId,
    type: "order.updated",
    occurredAt: receivedAdminEvent.occurredAt,
    entityId: "order-1",
    version: 2,
  });
  assert.equal((await staffEvent).type, "order.updated");
  await storefrontIsolation;

  const financialEvent = nextMessage(admin);
  const staffFinancialIsolation = expectNoMessage(staff);
  const storefrontFinancialIsolation = expectNoMessage(storefront);
  publisher.publishAdmin("transaction.created", {
    entityId: "transaction-1",
  });
  assert.equal((await financialEvent).type, "transaction.created");
  await Promise.all([staffFinancialIsolation, storefrontFinancialIsolation]);

  const publicEvent = nextMessage(storefront);
  const adminPublicIsolation = expectNoMessage(admin);
  const staffPublicIsolation = expectNoMessage(staff);
  publisher.publishPublic("product.availability_changed", {
    entityId: "product-1",
  });
  assert.equal((await publicEvent).type, "product.availability_changed");
  await Promise.all([adminPublicIsolation, staffPublicIsolation]);
  assert.deepEqual(realtime.connectionCounts(), { admin: 2, storefront: 1 });
});

test("WebSocket upgrades reject untrusted origins and missing Admin sessions", async (t) => {
  const server = createServer((_request, response) => response.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const realtime = createRealtimeWebSocketServer({
    server,
    publisher: createRealtimePublisher(),
    clientUrl: ORIGIN,
    sessionCookieName: "cb_admin_session",
    authenticateSession: async () => null,
    validateSession: async () => null,
  });
  t.after(() => {
    realtime.close();
    server.close();
  });
  const address = server.address();
  const base = `ws://127.0.0.1:${address.port}`;
  assert.equal(
    await rejectedUpgradeStatus(`${base}${STOREFRONT_REALTIME_PATH}`, {
      origin: "https://untrusted.example",
    }),
    403
  );
  assert.equal(
    await rejectedUpgradeStatus(`${base}${ADMIN_REALTIME_PATH}`, {
      origin: ORIGIN,
    }),
    401
  );
});

test("heartbeat removes an Admin connection whose session was revoked", async (t) => {
  const server = createServer((_request, response) => response.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const realtime = createRealtimeWebSocketServer({
    server,
    publisher: createRealtimePublisher(),
    clientUrl: ORIGIN,
    sessionCookieName: "cb_admin_session",
    authenticateSession: async () => ({
      sessionId: "session-1",
      expiresAt: new Date(Date.now() + 60_000),
      user: { id: "user-1", role: "admin" },
    }),
    validateSession: async () => null,
    heartbeatMilliseconds: 20,
  });
  t.after(() => {
    realtime.close();
    server.close();
  });
  const address = server.address();
  const connection = await openSocket(
    `ws://127.0.0.1:${address.port}${ADMIN_REALTIME_PATH}`,
    { origin: ORIGIN, headers: { Cookie: "cb_admin_session=valid" } }
  );
  const socket = connection.socket;
  t.after(() => socket.terminate());
  await connection.firstMessage;
  await waitFor(() => realtime.connectionCounts().admin === 0);
});

test("publisher sanitizes envelopes, validates versions, and generates unique UUID event IDs", () => {
  const delivered = [];
  const publisher = createRealtimePublisher({
    now: () => new Date("2026-09-09T12:34:56.000Z"),
  });
  publisher.subscribe((message) => delivered.push(message));

  for (let index = 1; index <= 100; index += 1) {
    publisher.publishAdmin("order.updated", {
      entityId: `order-${index}`,
      version: index,
      trackingId: "CB-PRIVATE",
      displayOrderNumber: "001",
      customer: { phone: "private" },
      amountCents: 12345,
      body: "private notification text",
      password: "secret-password",
      cookie: "secret-cookie",
      sessionToken: "secret-session",
      csrfToken: "secret-csrf",
      passwordHash: "secret-hash",
      config: "secret-config",
    });
  }

  const ids = new Set();
  for (const { event } of delivered) {
    assert.deepEqual(Object.keys(event), [
      "eventId",
      "type",
      "occurredAt",
      "entityId",
      "version",
    ]);
    assert.match(
      event.eventId,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
    assert.equal(event.occurredAt, "2026-09-09T12:34:56.000Z");
    ids.add(event.eventId);
    const serialized = JSON.stringify(event);
    for (const forbidden of [
      "trackingId",
      "displayOrderNumber",
      "customer",
      "amountCents",
      "private notification text",
      "secret-",
    ]) {
      assert.equal(serialized.includes(forbidden), false);
    }
  }
  assert.equal(ids.size, delivered.length);

  publisher.publishPublic("product.storefront_changed", {
    entityId: "product-public",
    trackingId: "CB-PRIVATE",
    customer: { phone: "private" },
    amountCents: 12345,
  });
  assert.deepEqual(Object.keys(delivered.at(-1).event), [
    "eventId",
    "type",
    "occurredAt",
    "entityId",
  ]);
  assert.equal(
    JSON.stringify(delivered.at(-1).event).includes("CB-PRIVATE"),
    false
  );

  for (const version of [0, -1, 1.5, "0", "01", "invalid"]) {
    assert.throws(
      () =>
        publisher.publishAdmin("order.updated", {
          entityId: "order-invalid",
          version,
        }),
      /version is invalid/
    );
  }
  assert.throws(
    () => publisher.publishAdmin("unknown.event", { entityId: "entity-1" }),
    /Unsupported Admin/
  );
  assert.throws(
    () => publisher.publishPublic("order.created", { entityId: "order-1" }),
    /Unsupported public/
  );
});

test("all realtime event types obey the Admin, Staff, and storefront audience matrix", async (t) => {
  const server = createServer((_request, response) => response.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const publisher = createRealtimePublisher();
  const realtime = createRealtimeWebSocketServer({
    server,
    publisher,
    clientUrl: ORIGIN,
    sessionCookieName: "cb_admin_session",
    authenticateSession: async (token) =>
      ["admin", "staff"].includes(token) ? sessionFor(token) : null,
    validateSession: async (sessionId) =>
      sessionFor(sessionId.replace("session-", "")),
  });
  t.after(() => {
    realtime.close();
    server.close();
  });

  const base = `ws://127.0.0.1:${server.address().port}`;
  const adminConnection = await openSocket(`${base}${ADMIN_REALTIME_PATH}`, {
    origin: ORIGIN,
    headers: { Cookie: "cb_admin_session=admin" },
  });
  const staffConnection = await openSocket(`${base}${ADMIN_REALTIME_PATH}`, {
    origin: ORIGIN,
    headers: { Cookie: "cb_admin_session=staff" },
  });
  const storefrontConnection = await openSocket(
    `${base}${STOREFRONT_REALTIME_PATH}`,
    { origin: ORIGIN }
  );
  const admin = adminConnection.socket;
  const staff = staffConnection.socket;
  const storefront = storefrontConnection.socket;
  t.after(() => {
    admin.terminate();
    staff.terminate();
    storefront.terminate();
  });

  const readyEvents = await Promise.all([
    adminConnection.firstMessage,
    staffConnection.firstMessage,
    storefrontConnection.firstMessage,
  ]);
  const readyIds = new Set();
  for (const event of readyEvents) {
    assert.deepEqual(Object.keys(event).sort(), [
      "eventId",
      "occurredAt",
      "requiresRefetch",
      "type",
    ]);
    assert.equal(event.type, "connection.ready");
    assert.equal(event.requiresRefetch, true);
    assert.match(
      event.occurredAt,
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
    );
    readyIds.add(event.eventId);
  }
  assert.equal(readyIds.size, 3);

  const operationalTypes = [
    "order.created",
    "order.updated",
    "inventory.updated",
    "product.updated",
    "notification.created",
    "notification.updated",
  ];
  const financialTypes = ["transaction.created", "revenue.updated"];
  for (const type of [...operationalTypes, ...financialTypes]) {
    const adminMessage = nextMessage(admin);
    const staffMessage = operationalTypes.includes(type)
      ? nextMessage(staff)
      : expectNoMessage(staff);
    const storefrontIsolation = expectNoMessage(storefront);
    publisher.publishAdmin(type, { entityId: `entity-${type}`, version: 3 });
    assert.equal((await adminMessage).type, type);
    if (operationalTypes.includes(type)) {
      assert.equal((await staffMessage).type, type);
    } else {
      await staffMessage;
    }
    await storefrontIsolation;
  }

  for (const type of [
    "product.availability_changed",
    "product.storefront_changed",
  ]) {
    const publicMessage = nextMessage(storefront);
    const adminIsolation = expectNoMessage(admin);
    const staffIsolation = expectNoMessage(staff);
    publisher.publishPublic(type, { entityId: `entity-${type}` });
    assert.equal((await publicMessage).type, type);
    await Promise.all([adminIsolation, staffIsolation]);
  }
});

test("recipient-targeted Admin events never leak across users", async (t) => {
  const server = createServer((_request, response) => response.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const publisher = createRealtimePublisher();
  const realtime = createRealtimeWebSocketServer({
    server,
    publisher,
    clientUrl: ORIGIN,
    sessionCookieName: "cb_admin_session",
    authenticateSession: async (token) =>
      sessionFor(token, {
        user: { id: `user-${token}`, role: "staff" },
      }),
    validateSession: async (sessionId) =>
      sessionFor(sessionId.replace("session-", ""), {
        user: { id: sessionId.replace("session-", "user-"), role: "staff" },
      }),
  });
  t.after(() => {
    realtime.close();
    server.close();
  });

  const base = `ws://127.0.0.1:${server.address().port}`;
  const first = await openSocket(`${base}${ADMIN_REALTIME_PATH}`, {
    origin: ORIGIN,
    headers: { Cookie: "cb_admin_session=first" },
  });
  const second = await openSocket(`${base}${ADMIN_REALTIME_PATH}`, {
    origin: ORIGIN,
    headers: { Cookie: "cb_admin_session=second" },
  });
  t.after(() => {
    first.socket.terminate();
    second.socket.terminate();
  });
  await Promise.all([first.firstMessage, second.firstMessage]);

  const intended = nextMessage(first.socket);
  const otherUserIsolation = expectNoMessage(second.socket);
  publisher.publishAdmin(
    "notification.updated",
    { entityId: "notification-1" },
    { recipientUserId: "user-first" }
  );
  assert.equal((await intended).entityId, "notification-1");
  await otherUserIsolation;
});

test("upgrade security covers both paths and all rejected Admin session classes", async (t) => {
  const server = createServer((_request, response) => response.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const publisher = createRealtimePublisher();
  const realtime = createRealtimeWebSocketServer({
    server,
    publisher,
    clientUrl: ORIGIN,
    sessionCookieName: "cb_admin_session",
    authenticateSession: async (token) => {
      if (token === "admin" || token === "staff") return sessionFor(token);
      if (token === "customer") {
        return sessionFor(token, {
          user: { id: "user-customer", role: "customer" },
        });
      }
      if (token === "expired-record")
        return sessionFor("admin", { expiresAt: new Date(0) });
      if (token === "malformed-expiry")
        return sessionFor("admin", { expiresAt: "invalid" });
      return null;
    },
    validateSession: async () => null,
  });
  t.after(() => {
    realtime.close();
    server.close();
  });
  const base = `ws://127.0.0.1:${server.address().port}`;

  for (const path of [ADMIN_REALTIME_PATH, STOREFRONT_REALTIME_PATH]) {
    assert.equal(await rejectedUpgradeStatus(`${base}${path}`), 403);
    assert.equal(
      await rejectedUpgradeStatus(`${base}${path}`, {
        origin: "https://hostile.example",
      }),
      403
    );
  }
  for (const token of [
    null,
    "invalid",
    "expired",
    "revoked",
    "inactive",
    "customer",
    "expired-record",
    "malformed-expiry",
  ]) {
    assert.equal(
      await rejectedUpgradeStatus(`${base}${ADMIN_REALTIME_PATH}`, {
        origin: ORIGIN,
        ...(token ? { headers: { Cookie: `cb_admin_session=${token}` } } : {}),
      }),
      401
    );
  }

  for (const token of ["admin", "staff"]) {
    const accepted = await openSocket(`${base}${ADMIN_REALTIME_PATH}`, {
      origin: ORIGIN,
      headers: { Cookie: `cb_admin_session=${token}` },
    });
    assert.equal((await accepted.firstMessage).type, "connection.ready");
    accepted.socket.terminate();
  }
  const publicConnection = await openSocket(
    `${base}${STOREFRONT_REALTIME_PATH}`,
    { origin: ORIGIN }
  );
  assert.equal((await publicConnection.firstMessage).type, "connection.ready");
  publicConnection.socket.terminate();
});

test("heartbeat retains responsive clients, removes stale clients, and applies role changes", async (t) => {
  const server = createServer((_request, response) => response.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const publisher = createRealtimePublisher();
  let currentRole = "admin";
  let validations = 0;
  const realtime = createRealtimeWebSocketServer({
    server,
    publisher,
    clientUrl: ORIGIN,
    sessionCookieName: "cb_admin_session",
    authenticateSession: async () => sessionFor("admin"),
    validateSession: async () => {
      validations += 1;
      return sessionFor(currentRole, {
        sessionId: "session-admin",
        user: { id: "user-admin", role: currentRole },
      });
    },
    heartbeatMilliseconds: 20,
  });
  t.after(() => {
    realtime.close();
    server.close();
  });
  const base = `ws://127.0.0.1:${server.address().port}`;
  const responsive = await openSocket(`${base}${ADMIN_REALTIME_PATH}`, {
    origin: ORIGIN,
    headers: { Cookie: "cb_admin_session=admin" },
  });
  const stale = await openSocket(`${base}${STOREFRONT_REALTIME_PATH}`, {
    origin: ORIGIN,
    autoPong: false,
  });
  t.after(() => {
    responsive.socket.terminate();
    stale.socket.terminate();
  });
  await Promise.all([responsive.firstMessage, stale.firstMessage]);
  await waitFor(() => validations >= 2);
  assert.equal(realtime.connectionCounts().admin, 1);
  await waitFor(() => realtime.connectionCounts().storefront === 0);

  currentRole = "staff";
  await waitFor(() => validations >= 3);
  const financialIsolation = expectNoMessage(responsive.socket);
  publisher.publishAdmin("revenue.updated", { entityId: "order-1" });
  await financialIsolation;
  const operational = nextMessage(responsive.socket);
  publisher.publishAdmin("order.updated", { entityId: "order-1" });
  assert.equal((await operational).type, "order.updated");
});

test("heartbeat terminates an Admin connection at its authenticated expiry", async (t) => {
  const server = createServer((_request, response) => response.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let validations = 0;
  const expiry = new Date("2026-09-09T12:00:01.000Z");
  let currentTime = new Date("2026-09-09T12:00:00.000Z");
  const realtime = createRealtimeWebSocketServer({
    server,
    publisher: createRealtimePublisher(),
    clientUrl: ORIGIN,
    sessionCookieName: "cb_admin_session",
    authenticateSession: async () => sessionFor("admin", { expiresAt: expiry }),
    validateSession: async () => {
      validations += 1;
      return sessionFor("admin");
    },
    heartbeatMilliseconds: 20,
    now: () => currentTime,
  });
  t.after(() => {
    realtime.close();
    server.close();
  });
  const connection = await openSocket(
    `ws://127.0.0.1:${server.address().port}${ADMIN_REALTIME_PATH}`,
    { origin: ORIGIN, headers: { Cookie: "cb_admin_session=admin" } }
  );
  t.after(() => connection.socket.terminate());
  await connection.firstMessage;
  currentTime = new Date("2026-09-09T12:00:02.000Z");
  await waitFor(() => realtime.connectionCounts().admin === 0);
  assert.equal(validations, 0);
});

test("reconnect sends a fresh ready event, rechecks authorization, and never replays events", async (t) => {
  const server = createServer((_request, response) => response.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const publisher = createRealtimePublisher();
  let authorized = true;
  let role = "admin";
  const realtime = createRealtimeWebSocketServer({
    server,
    publisher,
    clientUrl: ORIGIN,
    sessionCookieName: "cb_admin_session",
    authenticateSession: async () =>
      authorized
        ? sessionFor(role, {
            sessionId: "session-current",
            user: { id: "user-current", role },
          })
        : null,
    validateSession: async () =>
      authorized
        ? sessionFor(role, {
            sessionId: "session-current",
            user: { id: "user-current", role },
          })
        : null,
  });
  t.after(() => {
    realtime.close();
    server.close();
  });
  const url = `ws://127.0.0.1:${server.address().port}${ADMIN_REALTIME_PATH}`;
  const options = {
    origin: ORIGIN,
    headers: { Cookie: "cb_admin_session=current" },
  };

  const first = await openSocket(url, options);
  const firstReady = await first.firstMessage;
  const firstEvent = nextMessage(first.socket);
  publisher.publishAdmin("revenue.updated", { entityId: "order-before" });
  assert.equal((await firstEvent).entityId, "order-before");
  first.socket.terminate();
  await waitFor(() => realtime.connectionCounts().admin === 0);

  publisher.publishAdmin("order.updated", { entityId: "missed-order" });
  role = "staff";
  const reconnected = await openSocket(url, options);
  t.after(() => reconnected.socket.terminate());
  const nextReady = await reconnected.firstMessage;
  assert.equal(nextReady.type, "connection.ready");
  assert.notEqual(nextReady.eventId, firstReady.eventId);
  await expectNoMessage(reconnected.socket);

  const financialIsolation = expectNoMessage(reconnected.socket);
  publisher.publishAdmin("transaction.created", { entityId: "transaction-1" });
  await financialIsolation;
  const futureOperational = nextMessage(reconnected.socket);
  publisher.publishAdmin("order.updated", { entityId: "future-order" });
  assert.equal((await futureOperational).entityId, "future-order");

  reconnected.socket.terminate();
  await waitFor(() => realtime.connectionCounts().admin === 0);
  authorized = false;
  assert.equal(await rejectedUpgradeStatus(url, options), 401);
});

test("client messages close realtime sockets with a policy violation", async (t) => {
  const server = createServer((_request, response) => response.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const realtime = createRealtimeWebSocketServer({
    server,
    publisher: createRealtimePublisher(),
    clientUrl: ORIGIN,
    sessionCookieName: "cb_admin_session",
    authenticateSession: async () => null,
    validateSession: async () => null,
  });
  t.after(() => {
    realtime.close();
    server.close();
  });
  const connection = await openSocket(
    `ws://127.0.0.1:${server.address().port}${STOREFRONT_REALTIME_PATH}`,
    { origin: ORIGIN }
  );
  await connection.firstMessage;
  const closed = nextClose(connection.socket);
  connection.socket.send("clients may not publish");
  assert.deepEqual(await closed, {
    code: 1008,
    reason: "Realtime connections are server-push only",
  });
});

test("protected delivery rechecks revocation, expiry, and role before the next heartbeat", async (t) => {
  const server = createServer((_request, response) => response.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const publisher = createRealtimePublisher();
  let current = sessionFor("admin");
  let currentTime = new Date();
  const realtime = createRealtimeWebSocketServer({
    server,
    publisher,
    clientUrl: ORIGIN,
    sessionCookieName: "cb_admin_session",
    authenticateSession: async () => sessionFor("admin"),
    validateSession: async () => {
      if (current instanceof Error) throw current;
      return current;
    },
    heartbeatMilliseconds: 60_000,
    now: () => currentTime,
  });
  t.after(async () => {
    await realtime.close();
    server.close();
  });
  const url = `ws://127.0.0.1:${server.address().port}${ADMIN_REALTIME_PATH}`;
  for (const state of [
    "revoked",
    "expired",
    "downgraded",
    "validation-error",
    "identity-mismatch",
    "invalid-expiry",
  ]) {
    currentTime = new Date();
    current = sessionFor("admin");
    const connection = await openSocket(url, {
      origin: ORIGIN,
      headers: { Cookie: "cb_admin_session=admin" },
    });
    t.after(() => connection.socket.terminate());
    await connection.firstMessage;
    if (state === "revoked") current = null;
    if (state === "expired") currentTime = new Date(Date.now() + 120_000);
    if (state === "downgraded")
      current = sessionFor("admin", {
        user: { id: "user-admin", role: "staff" },
      });
    if (state === "validation-error")
      current = new Error("secret-session-config");
    if (state === "identity-mismatch")
      current = sessionFor("admin", {
        user: { id: "another-user", role: "admin" },
      });
    if (state === "invalid-expiry")
      current = sessionFor("admin", { expiresAt: "invalid" });
    const isolated = expectNoMessage(connection.socket);
    publisher.publishAdmin("revenue.updated", {
      entityId: "private-financial-event",
    });
    await isolated;
    if (state === "downgraded") {
      const allowed = nextMessage(connection.socket);
      publisher.publishAdmin("order.updated", { entityId: "shared-order" });
      assert.equal((await allowed).type, "order.updated");
      connection.socket.terminate();
    }
    await waitFor(() => realtime.connectionCounts().admin === 0);
  }
});

test("client identity claims cannot change role or notification recipient; upgrade errors reveal no secrets", async (t) => {
  const server = createServer((_request, response) => response.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const publisher = createRealtimePublisher();
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args));
  const realtime = createRealtimeWebSocketServer({
    server,
    publisher,
    clientUrl: ORIGIN,
    sessionCookieName: "cb_admin_session",
    authenticateSession: async (token) => {
      if (token === "throw") throw new Error("secret-cookie-session-config");
      assert.equal(token, "staff");
      return sessionFor("staff");
    },
    validateSession: async (sessionId) => {
      assert.equal(sessionId, "session-staff");
      return sessionFor("staff");
    },
  });
  t.after(async () => {
    await realtime.close();
    server.close();
  });
  const base = `ws://127.0.0.1:${server.address().port}${ADMIN_REALTIME_PATH}`;
  assert.equal(
    await rejectedUpgradeStatus(base, {
      origin: ORIGIN,
      headers: { Cookie: "cb_admin_session=throw" },
    }),
    500
  );
  const connection = await openSocket(
    `${base}?role=admin&userId=user-other&sessionId=session-admin&room=admin&notificationChannel=user-other`,
    {
      origin: ORIGIN,
      headers: {
        Cookie: "cb_admin_session=staff",
        "X-User-Id": "user-other",
        "X-Role": "admin",
      },
    }
  );
  t.after(() => connection.socket.terminate());
  const ready = await connection.firstMessage;
  assert.doesNotMatch(
    JSON.stringify(ready),
    /cookie|session|secret|user-other/u
  );
  const isolated = expectNoMessage(connection.socket);
  publisher.publishAdmin("revenue.updated", { entityId: "financial" });
  publisher.publishAdmin(
    "notification.updated",
    { entityId: "other-private-notification" },
    { recipientUserId: "user-other" }
  );
  await isolated;
  const own = nextMessage(connection.socket);
  publisher.publishAdmin(
    "notification.updated",
    { entityId: "own-notification" },
    { recipientUserId: "user-staff" }
  );
  assert.equal((await own).entityId, "own-notification");
  const closed = nextClose(connection.socket);
  connection.socket.send(
    JSON.stringify({
      subscribe: "admin",
      userId: "user-other",
      role: "admin",
      token: "secret-token",
    })
  );
  assert.deepEqual(await closed, {
    code: 1008,
    reason: "Realtime connections are server-push only",
  });
  assert.deepEqual(logged, []);
});

test("shutdown settles pending delivery validation without sending events after admission closes", async (t) => {
  const server = createServer((_request, response) => response.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const publisher = createRealtimePublisher();
  let release;
  let started;
  const validating = new Promise((resolve) => {
    started = resolve;
  });
  const realtime = createRealtimeWebSocketServer({
    server,
    publisher,
    clientUrl: ORIGIN,
    sessionCookieName: "cb_admin_session",
    authenticateSession: async () => sessionFor("admin"),
    validateSession: () =>
      new Promise((resolve) => {
        release = resolve;
        started();
      }),
  });
  t.after(async () => {
    release?.(sessionFor("admin"));
    await realtime.close();
    server.close();
  });
  const connection = await openSocket(
    `ws://127.0.0.1:${server.address().port}${ADMIN_REALTIME_PATH}`,
    {
      origin: ORIGIN,
      headers: { Cookie: "cb_admin_session=admin" },
    }
  );
  t.after(() => connection.socket.terminate());
  await connection.firstMessage;
  const messages = [];
  connection.socket.on("message", (data) => messages.push(data.toString()));
  publisher.publishAdmin("order.updated", { entityId: "pending-1" });
  publisher.publishAdmin("order.updated", { entityId: "pending-2" });
  await validating;
  let settled = false;
  const shutdown = realtime.close({ drainMilliseconds: 100 }).then(() => {
    settled = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  release(sessionFor("admin"));
  await shutdown;
  assert.deepEqual(messages, []);
  assert.deepEqual(realtime.connectionCounts(), { admin: 0, storefront: 0 });
});
