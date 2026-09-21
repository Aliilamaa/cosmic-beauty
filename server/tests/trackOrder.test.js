import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { errorHandler } from "../middleware/errorHandler.js";
import { createStorefrontRoutes } from "../routes/storefrontRoutes.js";
import { createTrackOrderService } from "../services/trackOrderService.js";
import { createTrackOrderRateLimitService } from "../services/loginRateLimitService.js";
import { createGetClientAddress } from "../utils/clientAddress.js";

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

const TRACKING_ID = "CB-0123456789ABCDEFGHJK";
const ORDER_ROW = {
  id: "11111111-1111-4111-8111-111111111111",
  tracking_id: TRACKING_ID,
  order_number: "12",
  status: "out_for_delivery",
  payment_method: "cash_on_delivery",
  payment_status: "pending",
  placed_at: "2026-08-30T10:00:00.000Z",
  subtotal_cents: 4000,
  delivery_fee_cents: 500,
  total_cents: 4500,
  currency: "USD",
};
const ITEM_ROWS = [
  {
    id: "item-1",
    display_order: 0,
    product_name_snapshot: "Moon Serum",
    sellable_mode_snapshot: "configurable",
    set_type_snapshot: "none",
    selected_options_snapshot: [{ optionName: "Size", value: "100 ml" }],
    unit_price_cents: 4000,
    quantity: 1,
    line_total_cents: 4000,
  },
];
const COMPONENT_ROWS = [
  {
    order_item_id: "item-1",
    product_name_snapshot: "Gift Pouch",
    selected_options_snapshot: [],
    total_quantity: 2,
  },
];
const HISTORY_ROWS = [
  {
    event_type: "order_status",
    to_value: "placed",
    occurred_at: "2026-08-30T10:00:00.000Z",
  },
  {
    event_type: "order_status",
    to_value: "confirmed",
    occurred_at: "2026-08-30T11:00:00.000Z",
  },
  {
    event_type: "order_status",
    to_value: "out_for_delivery",
    occurred_at: "2026-08-30T12:00:00.000Z",
  },
];

// Minimal pool stand-in returning the fixture rows for whichever table the
// service asks about, and recording every statement for parameterization checks.
function stubPool({ order = ORDER_ROW, status = order?.status } = {}) {
  const statements = [];
  return {
    statements,
    async query(sql, values) {
      statements.push({ sql, values });
      if (sql.includes("FROM orders"))
        return order
          ? { rowCount: 1, rows: [{ ...order, status }] }
          : { rowCount: 0, rows: [] };
      if (sql.includes("FROM order_items"))
        return { rowCount: ITEM_ROWS.length, rows: ITEM_ROWS };
      if (sql.includes("order_item_components"))
        return { rowCount: COMPONENT_ROWS.length, rows: COMPONENT_ROWS };
      if (sql.includes("order_status_history"))
        return { rowCount: HISTORY_ROWS.length, rows: HISTORY_ROWS };
      return { rowCount: 0, rows: [] };
    },
  };
}

function allowAll() {
  const attempts = [];
  return {
    attempts,
    assertAllowed: async () => {},
    recordAttempt: async (identity) => attempts.push(identity),
  };
}

function service(pool, limiter = allowAll()) {
  return {
    service: createTrackOrderService({
      pool,
      trackOrderRateLimitService: limiter,
    }),
    limiter,
  };
}

test("valid Tracking ID and matching phone return the guest receipt", async () => {
  const pool = stubPool();
  const { service: tracker } = service(pool);
  const { order } = await tracker.trackOrder(
    { trackingId: TRACKING_ID, phone: "70 123-456" },
    "127.0.0.1"
  );
  assert.equal(order.trackingId, TRACKING_ID);
  assert.equal(order.statusLabel, "Out for delivery");
  assert.equal(order.paymentMethodLabel, "Cash on Delivery");
  assert.equal(order.paymentStatusLabel, "Pending");
  assert.equal(order.subtotalCents, 4000);
  assert.equal(order.deliveryFeeCents, 500);
  assert.equal(order.totalCents, 4500);
  assert.equal(order.currency, "USD");
  assert.equal(order.items.length, 1);
  assert.equal(order.items[0].name, "Moon Serum");
  assert.deepEqual(order.items[0].selections, [
    { optionName: "Size", value: "100 ml" },
  ]);
  assert.equal(order.items[0].quantity, 1);
  assert.equal(order.items[0].unitPriceCents, 4000);
  assert.equal(order.items[0].lineTotalCents, 4000);
  assert.deepEqual(order.items[0].components, [
    { name: "Gift Pouch", selections: [], quantity: 2 },
  ]);
  // The lookup demands both facts in one parameterized predicate.
  const lookup = pool.statements.find((entry) =>
    entry.sql.includes("FROM orders")
  );
  assert.match(lookup.sql, /tracking_id=\$1 AND customer_phone=\$2/);
  assert.deepEqual(lookup.values, [TRACKING_ID, "70123456"]);
});

test("the phone is normalized exactly like Checkout before matching", async () => {
  for (const variant of [
    "70123456",
    "70 123 456",
    "70-123-456",
    " 70123456 ",
  ]) {
    const pool = stubPool();
    const { service: tracker } = service(pool);
    await tracker.trackOrder(
      { trackingId: TRACKING_ID, phone: variant },
      "127.0.0.1"
    );
    const lookup = pool.statements.find((entry) =>
      entry.sql.includes("FROM orders")
    );
    assert.equal(lookup.values[1], "70123456", `failed for ${variant}`);
  }
});

test("every failure mode returns one identical generic response", async () => {
  const misses = [];
  // Wrong phone / wrong Tracking ID: the row simply does not match.
  for (const body of [
    { trackingId: TRACKING_ID, phone: "70999999" },
    { trackingId: "CB-ZZZZZZZZZZZZZZZZZZZZ", phone: "70123456" },
  ]) {
    const { service: tracker } = service(stubPool({ order: null }));
    misses.push(await tracker.trackOrder(body, "127.0.0.1").catch((e) => e));
  }
  // Malformed values must not produce a distinguishable validation error.
  for (const body of [
    { trackingId: "not-a-tracking-id", phone: "70123456" },
    { trackingId: TRACKING_ID, phone: "12" },
    { trackingId: TRACKING_ID, phone: "not-a-phone" },
    { trackingId: TRACKING_ID },
    { trackingId: TRACKING_ID, phone: "70123456", extra: "x" },
  ]) {
    const { service: tracker } = service(stubPool());
    misses.push(await tracker.trackOrder(body, "127.0.0.1").catch((e) => e));
  }
  for (const error of misses) {
    assert.equal(error.status, 404);
    assert.equal(error.code, "ORDER_NOT_FOUND");
    assert.equal(
      error.message,
      "We couldn't find an Order matching those details."
    );
  }
  // Byte-identical wording across every case: nothing distinguishes them.
  assert.equal(new Set(misses.map((error) => error.message)).size, 1);
  assert.equal(new Set(misses.map((error) => error.code)).size, 1);
});

test("the response never leaks customer PII or internal metadata", async () => {
  const pool = stubPool({
    order: {
      ...ORDER_ROW,
      customer_name: "Maya Rose",
      customer_email: "maya@example.test",
      customer_phone: "70123456",
      delivery_address: "12 Cedar Street",
      delivery_area_text: "Beirut",
      inventory_status: "deducted",
      version: 3,
      idempotency_key: "11111111-1111-4111-8111-111111111111",
      request_fingerprint: "abc",
    },
  });
  const { service: tracker } = service(pool);
  const result = await tracker.trackOrder(
    { trackingId: TRACKING_ID, phone: "70123456" },
    "127.0.0.1"
  );
  const serialized = JSON.stringify(result);
  for (const forbidden of [
    "Maya Rose",
    "maya@example.test",
    "70123456",
    "12 Cedar Street",
    "deducted",
    "idempotency",
    "fingerprint",
    ORDER_ROW.id,
    "sku",
    "version",
  ]) {
    assert.doesNotMatch(
      serialized,
      new RegExp(forbidden, "i"),
      `leaked: ${forbidden}`
    );
  }
});

test("timeline reflects real progress and never invents timestamps", async () => {
  const { service: tracker } = service(stubPool());
  const { order } = await tracker.trackOrder(
    { trackingId: TRACKING_ID, phone: "70123456" },
    "127.0.0.1"
  );
  assert.deepEqual(
    order.timeline.map(({ step, state }) => [step, state]),
    [
      ["placed", "complete"],
      ["confirmed", "complete"],
      ["out_for_delivery", "current"],
      ["delivered", "upcoming"],
    ]
  );
  assert.equal(order.timeline[0].occurredAt, "2026-08-30T10:00:00.000Z");
  // Delivered has not happened, so it carries no fabricated timestamp.
  assert.equal(order.timeline[3].occurredAt, null);
});

test("each lifecycle state maps to customer-safe wording", async () => {
  const expected = {
    placed: "Placed",
    confirmed: "Confirmed",
    out_for_delivery: "Out for delivery",
    delivered: "Delivered",
    denied: "Cancelled",
    cancelled: "Cancelled",
  };
  for (const [status, label] of Object.entries(expected)) {
    const { service: tracker } = service(stubPool({ status }));
    const { order } = await tracker.trackOrder(
      { trackingId: TRACKING_ID, phone: "70123456" },
      "127.0.0.1"
    );
    assert.equal(order.statusLabel, label);
    // Every customer-facing label is human wording; only the machine `step`
    // key retains the raw value for the client to key off.
    for (const entry of order.timeline)
      assert.doesNotMatch(entry.label, /_/, `raw label leaked for ${status}`);
    // An unreached step must never display a timestamp.
    for (const entry of order.timeline)
      if (entry.state === "upcoming") assert.equal(entry.occurredAt, null);
  }
});

test("a cancelled Order never implies future delivery", async () => {
  const { service: tracker } = service(stubPool({ status: "denied" }));
  const { order } = await tracker.trackOrder(
    { trackingId: TRACKING_ID, phone: "70123456" },
    "127.0.0.1"
  );
  const steps = order.timeline.map(({ step, state }) => [step, state]);
  assert.deepEqual(steps, [
    ["placed", "complete"],
    ["confirmed", "complete"],
    ["out_for_delivery", "complete"],
    ["denied", "complete"],
  ]);
  assert.equal(order.statusLabel, "Cancelled");
  // Delivered is omitted entirely rather than shown as still upcoming.
  assert.ok(!order.timeline.some(({ step }) => step === "delivered"));
  assert.ok(!order.timeline.some(({ state }) => state === "upcoming"));
  // Denial/restock mechanics stay internal.
  assert.doesNotMatch(JSON.stringify(order), /restock|inventory|denial/i);
});

test("a genuinely cancelled Order (new status) is terminal, same as legacy denied", async () => {
  const { service: tracker } = service(stubPool({ status: "cancelled" }));
  const { order } = await tracker.trackOrder(
    { trackingId: TRACKING_ID, phone: "70123456" },
    "127.0.0.1"
  );
  const steps = order.timeline.map(({ step, state }) => [step, state]);
  assert.deepEqual(steps, [
    ["placed", "complete"],
    ["confirmed", "complete"],
    ["out_for_delivery", "complete"],
    ["cancelled", "complete"],
  ]);
  assert.equal(order.statusLabel, "Cancelled");
  assert.ok(!order.timeline.some(({ step }) => step === "delivered"));
  assert.ok(!order.timeline.some(({ state }) => state === "upcoming"));
  assert.doesNotMatch(
    JSON.stringify(order),
    /restock|inventory|cancellation_return/i
  );
});

test("lookups are throttled before the Order is read", async () => {
  const limiter = {
    assertAllowed: async () => {
      const error = new Error("Too many lookups. Try again later.");
      error.status = 429;
      error.code = "TRACK_ORDER_THROTTLED";
      throw error;
    },
    recordAttempt: async () => {},
  };
  const pool = stubPool();
  const tracker = createTrackOrderService({
    pool,
    trackOrderRateLimitService: limiter,
  });
  await assert.rejects(
    tracker.trackOrder(
      { trackingId: TRACKING_ID, phone: "70123456" },
      "127.0.0.1"
    ),
    (error) => error.code === "TRACK_ORDER_THROTTLED"
  );
  // Nothing was queried, so a throttled caller learns nothing about existence.
  assert.equal(pool.statements.length, 0);
});

test("attempts are recorded against hashed identifiers, not raw phones", async () => {
  const limiter = allowAll();
  const { service: tracker } = service(stubPool(), limiter);
  await tracker.trackOrder(
    { trackingId: TRACKING_ID, phone: "70123456" },
    "127.0.0.1"
  );
  assert.equal(limiter.attempts.length, 1);
  // The limiter identity carries the Tracking ID and source only; the phone is
  // never handed to the rate limiter at all.
  assert.deepEqual(Object.keys(limiter.attempts[0]).sort(), [
    "sourceAddress",
    "trackingId",
  ]);
});

test("Track Order limiter stores independent HMAC source and target scopes", async () => {
  const statements = [];
  const pool = {
    async query(sql, values) {
      statements.push({ sql, values });
      return { rowCount: 0, rows: [] };
    },
  };
  const limiter = createTrackOrderRateLimitService({
    pool,
    hmacKey: "gate-4-test-hmac-key",
  });
  const identity = { trackingId: TRACKING_ID, sourceAddress: "127.0.0.1" };
  await limiter.assertAllowed(identity);
  await limiter.recordAttempt(identity);

  const assertedHashes = statements[0].values[0];
  assert.equal(assertedHashes.length, 2);
  assert.ok(assertedHashes.every((value) => /^[a-f0-9]{64}$/.test(value)));
  assert.ok(!JSON.stringify(statements).includes(TRACKING_ID));
  assert.ok(!JSON.stringify(statements).includes("127.0.0.1"));
  assert.deepEqual(
    statements.slice(1).map(({ values }) => [values[1], values[2]]),
    [
      ["track_order_source", 30],
      ["track_order_target", 10],
    ]
  );
});

test("the public route is bounded, JSON-only, and never cached", async () => {
  const app = express();
  app.use(
    "/api/storefront",
    createStorefrontRoutes({
      getClientAddress: createGetClientAddress({ trustProxyMode: "none" }),
      storefrontService: {},
      cartService: {},
      imageService: {},
      trackOrderService: createTrackOrderService({
        pool: stubPool(),
        trackOrderRateLimitService: allowAll(),
      }),
    })
  );
  app.use(errorHandler);
  const server = await listen(app);
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/storefront/track-order`;
    const ok = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trackingId: TRACKING_ID, phone: "70123456" }),
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("cache-control"), "no-store");

    const miss = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trackingId: "bad", phone: "70123456" }),
    });
    assert.equal(miss.status, 404);
    assert.equal(miss.headers.get("cache-control"), "no-store");
    assert.equal(
      (await miss.json()).message,
      "We couldn't find an Order matching those details."
    );

    const oversized = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trackingId: "x".repeat(9 * 1024) }),
    });
    assert.equal(oversized.status, 413);
    assert.equal(oversized.headers.get("cache-control"), "no-store");

    const malformedJson = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"trackingId":',
    });
    assert.equal(malformedJson.status, 400);
    assert.equal(malformedJson.headers.get("cache-control"), "no-store");
    assert.equal((await malformedJson.json()).message, "Invalid request body");
  } finally {
    await close(server);
  }
});

/* Batch 1 reconciliation: a refund is a financial event, not a fulfilment
   one. A delivered Order that was later refunded was still delivered, and the
   customer's timeline must keep saying so -- the refund shows up as a payment
   status, which is where a customer would look for it. */
test("a delivered Order that was refunded still tracks as Delivered", async () => {
  const pool = stubPool({
    order: {
      ...ORDER_ROW,
      status: "delivered",
      payment_status: "refunded",
    },
  });
  const { service: tracker } = service(pool);
  const { order } = await tracker.trackOrder(
    { trackingId: TRACKING_ID, phone: "70 123-456" },
    "127.0.0.1"
  );
  const timeline = order.timeline;

  assert.equal(order.status, "delivered");
  assert.equal(order.statusLabel, "Delivered");
  // The money is reported where money belongs.
  assert.equal(order.paymentStatus, "refunded");
  assert.equal(order.paymentStatusLabel, "Refunded");

  // The full progression is shown, ending on Delivered as the current step --
  // not truncated the way a genuinely terminal state like Cancelled is.
  assert.deepEqual(
    timeline.map(({ step }) => step),
    ["placed", "confirmed", "out_for_delivery", "delivered"]
  );
  assert.equal(timeline.at(-1).state, "current");
  assert.equal(
    timeline.some(({ step }) => step === "refunded"),
    false,
    "refunded must never appear as a fulfilment step"
  );
});

/* Legacy compatibility: Orders refunded under the old behaviour still carry
   `refunded` as their order status. They must keep rendering, with the
   terminal treatment they were written with. */
test("a legacy Order stored as refunded still renders as a terminal step", async () => {
  const pool = stubPool({
    order: { ...ORDER_ROW, status: "refunded", payment_status: "refunded" },
  });
  const { service: tracker } = service(pool);
  const { order } = await tracker.trackOrder(
    { trackingId: TRACKING_ID, phone: "70 123-456" },
    "127.0.0.1"
  );
  const timeline = order.timeline;

  assert.equal(order.statusLabel, "Refunded");
  assert.equal(timeline.at(-1).step, "refunded");
  assert.equal(timeline.at(-1).state, "complete");
});
