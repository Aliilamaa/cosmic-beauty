import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { errorHandler } from "../middleware/errorHandler.js";
import { createAdminNotificationRoutes } from "../routes/adminNotificationRoutes.js";
import {
  createAdminNotificationService,
  NOTIFICATION_TYPES,
} from "../services/adminNotificationService.js";

function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
    server.once("error", reject);
  });
}

function close(server) {
  return new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
}

const OWNER = "11111111-1111-4111-8111-111111111111";
const ORDER_ID = "22222222-2222-4222-8222-222222222222";
const NOTIFICATION_ID = "33333333-3333-4333-8333-333333333333";
const SESSION_ID = "44444444-4444-4444-8444-444444444444";

const orderRow = {
  id: NOTIFICATION_ID,
  type: "new_order",
  title: "New order received",
  body: "CB-0123456789ABCDEFGHJK",
  source_reference_id: ORDER_ID,
  order_number: "12",
  created_at: "2026-09-01T10:00:00.000Z",
  read_at: null,
};

const loginRow = {
  id: "55555555-5555-4555-8555-555555555555",
  type: "new_login",
  title: "New login to your account",
  body: "",
  source_reference_id: SESSION_ID,
  created_at: "2026-09-01T09:00:00.000Z",
  read_at: null,
};

function stubPool({ rows = [orderRow], unread = 1, updated = 1 } = {}) {
  const statements = [];
  return {
    statements,
    async query(sql, values) {
      statements.push({ sql, values });
      if (sql.includes("count(*)"))
        return { rowCount: 1, rows: [{ count: unread }] };
      if (sql.includes("UPDATE admin_notifications"))
        return {
          rowCount: rows.length ? updated : 0,
          rows: rows.slice(0, updated).map((row) => ({
            ...row,
            read_at: "2026-09-01T11:00:00.000Z",
          })),
        };
      return { rowCount: rows.length, rows };
    },
  };
}

test("notifications are listed newest first and scoped to their owner", async () => {
  const pool = stubPool({ rows: [orderRow, loginRow], unread: 2 });
  const result = await createAdminNotificationService({
    pool,
  }).listNotifications(OWNER, {});

  assert.equal(result.notifications.length, 2);
  assert.equal(result.unreadCount, 2);
  const listing = pool.statements.find(({ sql }) =>
    sql.includes("FROM admin_notifications")
  );
  // Ownership is a predicate, not a check applied after fetching.
  assert.match(listing.sql, /WHERE notification\.recipient_user_id = \$1/);
  assert.match(
    listing.sql,
    /ORDER BY notification\.created_at DESC, notification\.id DESC/
  );
  assert.equal(listing.values[0], OWNER);
  // The unread count is not limited by the page size, so the badge is truthful.
  const counting = pool.statements.find(({ sql }) => sql.includes("count(*)"));
  assert.match(counting.sql, /read_at IS NULL/);
  assert.equal(counting.values[0], OWNER);
});

test("the projection exposes only safe display fields", async () => {
  const pool = stubPool({ rows: [orderRow, loginRow] });
  const { notifications } = await createAdminNotificationService({
    pool,
  }).listNotifications(OWNER, {});

  const [order, login] = notifications;
  assert.deepEqual(Object.keys(order).sort(), [
    "body",
    "createdAt",
    "displayOrderNumber",
    "id",
    "orderId",
    "readAt",
    "title",
    "type",
  ]);
  // A login notification carries no navigation target and, critically, never
  // leaks the session id it is deduplicated by.
  assert.deepEqual(Object.keys(login).sort(), [
    "body",
    "createdAt",
    "id",
    "readAt",
    "title",
    "type",
  ]);
  const serialized = JSON.stringify(notifications);
  assert.ok(!serialized.includes(SESSION_ID), "session id must never ship");
  for (const forbidden of [
    "recipient_user_id",
    "recipientUserId",
    "source_reference_type",
    "sourceReferenceType",
  ])
    assert.ok(!serialized.includes(forbidden), `${forbidden} must not ship`);
  // Only the Order id the protected Admin route needs is projected.
  assert.equal(order.orderId, ORDER_ID);
  assert.equal(order.displayOrderNumber, "012");
});

test("the notification list is strictly bounded", async () => {
  const pool = stubPool();
  const service = createAdminNotificationService({ pool });

  await service.listNotifications(OWNER, {});
  const listing = pool.statements.find(({ sql }) => sql.includes("LIMIT"));
  assert.equal(listing.values[1], 10);

  await service.listNotifications(OWNER, { limit: "50" });
  for (const bad of [
    { limit: "0" },
    { limit: "51" },
    { limit: "abc" },
    { limit: "-1" },
    { limit: ["5", "6"] },
    { unsupported: "x" },
    { page: "2" },
  ])
    await assert.rejects(
      service.listNotifications(OWNER, bad),
      (error) => error.status === 400,
      `expected rejection for ${JSON.stringify(bad)}`
    );
});

test("marking read is owner-scoped and hides existence from others", async () => {
  const pool = stubPool();
  const service = createAdminNotificationService({ pool });
  await service.markRead(OWNER, NOTIFICATION_ID);

  const update = pool.statements.find(({ sql }) =>
    sql.includes("UPDATE admin_notifications")
  );
  assert.match(update.sql, /WHERE id = \$1 AND recipient_user_id = \$2/);
  assert.deepEqual(update.values, [NOTIFICATION_ID, OWNER, ["new_order"]]);
  // Repeated clicks must not move the timestamp.
  assert.match(update.sql, /COALESCE\(read_at, now\(\)\)/);

  // Another account's notification and an unknown id are indistinguishable.
  const empty = createAdminNotificationService({
    pool: stubPool({ rows: [] }),
  });
  await assert.rejects(
    empty.markRead(OWNER, NOTIFICATION_ID),
    (error) => error.status === 404 && error.code === "NOT_FOUND"
  );
  // A malformed id is rejected before any query runs.
  const guarded = stubPool();
  await assert.rejects(
    createAdminNotificationService({ pool: guarded }).markRead(
      OWNER,
      "not-a-uuid"
    ),
    (error) => error.status === 404
  );
  assert.equal(guarded.statements.length, 0);
});

test("mark all read only touches the caller's unread rows", async () => {
  const pool = stubPool({ updated: 4 });
  const result = await createAdminNotificationService({ pool }).markAllRead(
    OWNER
  );
  assert.equal(result.updated, 4);
  const update = pool.statements.at(-1);
  assert.match(update.sql, /WHERE recipient_user_id = \$1 AND read_at IS NULL/);
  assert.deepEqual(update.values, [OWNER, ["new_order"]]);
});

test("notification updates publish only after a successful owner-scoped write", async () => {
  const events = [];
  const publisher = {
    publishAdmin(type, data, options) {
      events.push({ type, data, options });
    },
  };
  const service = createAdminNotificationService({
    pool: stubPool(),
    realtimePublisher: publisher,
  });

  await service.markRead(OWNER, NOTIFICATION_ID);
  assert.deepEqual(events, [
    {
      type: "notification.updated",
      data: { entityId: NOTIFICATION_ID },
      options: { recipientUserId: OWNER },
    },
  ]);

  const refusedEvents = [];
  const refused = createAdminNotificationService({
    pool: stubPool({ rows: [] }),
    realtimePublisher: {
      publishAdmin: (...args) => refusedEvents.push(args),
    },
  });
  await assert.rejects(
    refused.markRead(OWNER, NOTIFICATION_ID),
    (error) => error.status === 404
  );
  assert.deepEqual(refusedEvents, []);

  const noOpEvents = [];
  const noOp = createAdminNotificationService({
    pool: stubPool({ updated: 0 }),
    realtimePublisher: {
      publishAdmin: (...args) => noOpEvents.push(args),
    },
  });
  assert.deepEqual(await noOp.markAllRead(OWNER), { updated: 0 });
  assert.deepEqual(noOpEvents, []);
});

test("a new Order fans out to active accounts in one conflict-safe statement", async () => {
  const pool = stubPool();
  await createAdminNotificationService({ pool }).notifyNewOrder(pool, {
    orderId: ORDER_ID,
    trackingId: "CB-0123456789ABCDEFGHJK",
    totalCents: 12345,
  });

  assert.equal(pool.statements.length, 1, "one set-based insert, never N+1");
  const { sql, values } = pool.statements[0];
  assert.match(sql, /INSERT INTO admin_notifications/);
  assert.match(sql, /FROM admin_users users/);
  assert.match(sql, /WHERE users\.is_active/);
  // Replays and concurrent identical placements collide in the database.
  assert.match(
    sql,
    /ON CONFLICT \(recipient_user_id, type, source_reference_id\) DO NOTHING/
  );
  assert.deepEqual(values, [
    "new_order",
    "Order #CB-0123456789ABCDEFGHJK placed for USD 123.45",
    ORDER_ID,
  ]);
  // The panel shows operational order detail, never customer contact details.
  assert.ok(!sql.includes("customer"));
});

test("the service can no longer create a login notification", async () => {
  const service = createAdminNotificationService({ pool: stubPool() });
  // Login notices were withdrawn: the bell is for operational events only.
  assert.equal(service.notifyNewLogin, undefined);
  assert.deepEqual(Object.keys(service).sort(), [
    "dismiss",
    "listNotifications",
    "markAllRead",
    "markRead",
    "markUnread",
    "notifyNewOrder",
  ]);
  assert.equal(NOTIFICATION_TYPES.NEW_LOGIN, undefined);
  assert.deepEqual(Object.values(NOTIFICATION_TYPES), ["new_order"]);
});

test("historical login rows are excluded by the server, not hidden by the UI", async () => {
  const pool = stubPool({ rows: [orderRow, loginRow], unread: 1 });
  await createAdminNotificationService({ pool }).listNotifications(OWNER, {});

  // Both the list and the unread count carry the same active-type predicate,
  // so a legacy new_login row can neither appear nor inflate the badge.
  const listing = pool.statements.find(({ sql }) =>
    sql.includes("ORDER BY notification.created_at DESC")
  );
  assert.match(listing.sql, /type = ANY\(\$3\)/);
  assert.deepEqual(listing.values[2], ["new_order"]);

  const counting = pool.statements.find(({ sql }) => sql.includes("count(*)"));
  assert.match(counting.sql, /read_at IS NULL AND type = ANY\(\$2\)/);
  assert.deepEqual(counting.values[1], ["new_order"]);
});

test("a legacy login row cannot be marked read through the API", async () => {
  const pool = stubPool();
  const service = createAdminNotificationService({ pool });
  await service.markRead(OWNER, NOTIFICATION_ID);
  const update = pool.statements.find(({ sql }) =>
    sql.includes("UPDATE admin_notifications")
  );
  assert.match(update.sql, /AND type = ANY\(\$3\)/);
  assert.deepEqual(update.values[2], ["new_order"]);

  // Mark-all is scoped too, so the reported count matches what was visible.
  const bulk = stubPool({ updated: 2 });
  await createAdminNotificationService({ pool: bulk }).markAllRead(OWNER);
  const all = bulk.statements.at(-1);
  assert.match(all.sql, /read_at IS NULL AND type = ANY\(\$2\)/);
  assert.deepEqual(all.values[1], ["new_order"]);
});

test("the notification API is authenticated, owner-scoped and create-free", async () => {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/admin/notifications",
    createAdminNotificationRoutes({
      adminNotificationService: createAdminNotificationService({
        pool: stubPool(),
      }),
      authenticateAdmin: (request, _response, next) => {
        const id = request.get("X-User");
        if (!id) {
          const error = new Error("Authentication required");
          error.name = "AppError";
          error.status = 401;
          error.code = "AUTHENTICATION_REQUIRED";
          error.expose = true;
          return next(error);
        }
        request.adminUser = { id, role: request.get("X-Role") || "admin" };
        next();
      },
      csrfProtection: (_request, _response, next) => next(),
      requireTrustedOrigin: (_request, _response, next) => next(),
    })
  );
  app.use(errorHandler);
  const server = await listen(app);
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/admin/notifications`;
    assert.equal((await fetch(base)).status, 401);

    for (const role of ["admin", "staff"]) {
      const response = await fetch(base, {
        headers: { "X-User": OWNER, "X-Role": role },
      });
      assert.equal(response.status, 200, `${role} may read their own bell`);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const body = await response.json();
      assert.equal(typeof body.unreadCount, "number");
      assert.ok(Array.isArray(body.notifications));
    }

    // Notifications are server-generated only: no create route exists.
    const created = await fetch(base, {
      method: "POST",
      headers: { "X-User": OWNER, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "new_order", title: "forged" }),
    });
    assert.equal(created.status, 404, "clients cannot create notifications");

    const rejected = await fetch(`${base}?unsupported=x`, {
      headers: { "X-User": OWNER },
    });
    assert.equal(rejected.status, 400);
    const body = await rejected.json();
    assert.doesNotMatch(
      JSON.stringify(body),
      /SELECT|INSERT|UPDATE|admin_notifications|recipient_user_id|pg/i
    );
  } finally {
    await close(server);
  }
});
