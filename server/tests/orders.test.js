import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { errorHandler } from "../middleware/errorHandler.js";
import {
  createAdminOrderRoutes,
  createPublicOrderRoutes,
} from "../routes/orderRoutes.js";
import { createOrderService } from "../services/orderService.js";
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

const checkout = {
  items: [{ slug: "example", quantity: 1, selections: [] }],
  customer: {
    fullName: "Guest Customer",
    phone: "70123456",
    email: "guest@example.test",
    address: "Main Street 10",
    area: "Beirut",
    notes: "",
  },
  deliveryArea: "beirut",
  paymentMethod: "cash_on_delivery",
};

test("Whish placement is rejected before database, rate-limit, or email work", async () => {
  let touched = false;
  const service = createOrderService({
    pool: {
      query: async () => {
        touched = true;
        throw new Error("unexpected database access");
      },
    },
    emailDeliveryService: null,
    orderRateLimitService: {
      assertAllowed: async () => {
        touched = true;
      },
      recordAttempt: async () => {
        touched = true;
      },
    },
  });
  await assert.rejects(
    service.placeOrder(
      { ...checkout, paymentMethod: "whish" },
      "c90e1736-822d-4e88-82ed-5c1dde8ba001",
      "127.0.0.1"
    ),
    (error) => error.code === "PAYMENT_METHOD_UNAVAILABLE"
  );
  assert.equal(touched, false);
});

/* COD placement is gated on transactional email being configured: the
   confirmation carries the tracking id, which is the customer's only handle
   on a Cash-on-Delivery order. The gate is deliberate, and where it sits
   matters as much as that it exists -- it must refuse before anything is
   created, charged or reserved. */
test("placement without email delivery refuses before any database or rate-limit work", async () => {
  let touched = false;
  const service = createOrderService({
    pool: {
      // Only the idempotency replay lookup runs before the gate; it is a
      // read, and it must find nothing for a first attempt.
      query: async (sql) => {
        if (/idempotenc/i.test(String(sql))) return { rows: [], rowCount: 0 };
        touched = true;
        throw new Error("unexpected database access");
      },
      connect: async () => {
        touched = true;
        throw new Error("unexpected transaction");
      },
    },
    emailDeliveryService: null,
    orderRateLimitService: {
      assertAllowed: async () => {
        touched = true;
      },
      recordAttempt: async () => {
        touched = true;
      },
    },
  });

  await assert.rejects(
    service.placeOrder(
      checkout,
      "c90e1736-822d-4e88-82ed-5c1dde8ba002",
      "127.0.0.1"
    ),
    (error) => {
      assert.equal(error.status, 503);
      assert.equal(error.code, "ORDER_EMAIL_UNAVAILABLE");
      // Written for the customer, so it must survive the error handler.
      assert.equal(
        error.message,
        "Order confirmation is temporarily unavailable."
      );
      return true;
    }
  );
  // No transaction opened, so no order row, no inventory reservation and
  // nothing to roll back. The rate limiter is untouched too, so a failed
  // attempt cannot burn the customer's placement budget.
  assert.equal(touched, false);
});

function placementPool({ failCommit = false } = {}) {
  const productId = "33333333-3333-4333-8333-333333333333";
  const relatedProductId = "44444444-4444-4444-8444-444444444444";
  const statements = [];
  let createdOrderId = null;
  let createdTrackingId = null;
  const orderRow = () => ({
    id: createdOrderId,
    tracking_id: createdTrackingId,
    order_number: "12",
    status: "placed",
    payment_method: "cash_on_delivery",
    payment_status: "pending",
    placed_at: new Date("2026-09-09T12:00:00.000Z"),
    delivery_area: "beirut",
    delivery_fee_cents: 500,
    subtotal_cents: 2000,
    total_cents: 2500,
  });
  const query = async (sql, values = []) => {
    statements.push({ sql, values });
    if (sql === "COMMIT" && failCommit) throw new Error("commit failed");
    if (
      /^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT)/.test(
        sql
      )
    )
      return { rows: [], rowCount: 0 };
    if (sql.includes("FROM orders WHERE idempotency_key=$1"))
      return { rows: [], rowCount: 0 };
    if (
      sql.includes("SELECT id,slug,name,sellable_mode") &&
      sql.includes("FOR UPDATE")
    )
      return {
        rows: [
          {
            id: productId,
            slug: "example",
            name: "Example Product",
            sellable_mode: "simple",
            set_type: "none",
            simple_sku: "EXAMPLE-1",
          },
        ],
        rowCount: 1,
      };
    if (sql.includes("SELECT id,name FROM catalog_brands"))
      return { rows: [], rowCount: 0 };
    if (
      sql.includes("SELECT product.id,product.slug") &&
      sql.includes("WHERE product.slug=$1")
    )
      return {
        rows: [
          {
            id: productId,
            slug: "example",
            name: "Example Product",
            brand_id: null,
            brand_name: null,
            sellable_mode: "simple",
            set_type: "none",
            base_price_cents: 2000,
            simple_sale_price_cents: null,
            available_quantity: 5,
            primary_image_id: null,
          },
        ],
        rowCount: 1,
      };
    if (sql.includes("FROM store_details WHERE id=1 FOR SHARE"))
      return {
        rows: [
          {
            beirut_delivery_fee_cents: 500,
            outside_beirut_delivery_fee_cents: 800,
            order_notification_email: "orders@example.test",
          },
        ],
        rowCount: 1,
      };
    if (
      sql.includes("FROM simple_inventory_levels") &&
      sql.includes("FOR UPDATE")
    )
      return {
        rows: [
          {
            on_hand_quantity: 5,
            reserved_quantity: 0,
            available_quantity: 5,
            version: 1,
          },
        ],
        rowCount: 1,
      };
    if (sql.includes("INSERT INTO orders")) {
      createdOrderId = values[0];
      createdTrackingId = values[1];
      return {
        rows: [
          {
            tracking_id: createdTrackingId,
            order_number: "12",
            placed_at: new Date("2026-09-09T12:00:00.000Z"),
          },
        ],
        rowCount: 1,
      };
    }
    if (sql.includes("UPDATE simple_inventory_levels"))
      return { rows: [{ version: 2 }], rowCount: 1 };
    if (sql.includes("FROM custom_set_group_choices"))
      return {
        rows: [
          { product_id: productId },
          { product_id: relatedProductId },
          { product_id: relatedProductId },
        ],
        rowCount: 3,
      };
    if (sql === "SELECT * FROM orders WHERE id=$1")
      return { rows: [orderRow()], rowCount: 1 };
    if (sql.includes("FROM order_items WHERE order_id=$1"))
      return {
        rows: [
          {
            product_name_snapshot: "Example Product",
            sellable_mode_snapshot: "simple",
            set_type_snapshot: "none",
            selected_options_snapshot: [],
            regular_price_cents: 2000,
            sale_price_cents: null,
            unit_price_cents: 2000,
            quantity: 1,
            line_total_cents: 2000,
          },
        ],
        rowCount: 1,
      };
    return { rows: [], rowCount: 1 };
  };
  return {
    statements,
    productId,
    relatedProductId,
    get createdOrderId() {
      return createdOrderId;
    },
    query,
    async connect() {
      return { query, release() {} };
    },
  };
}

function placementService(pool, events) {
  return createOrderService({
    pool,
    emailDeliveryService: { enqueue: async () => {} },
    orderRateLimitService: {
      assertAllowed: async () => {},
      recordAttempt: async () => {},
    },
    adminNotificationService: { notifyNewOrder: async () => {} },
    realtimePublisher: {
      publishAdmin: (type, data) =>
        events.push({ type, data, afterCommit: pool.statements.at(-1).sql }),
      publishPublic: (type, data) =>
        events.push({ type, data, afterCommit: pool.statements.at(-1).sql }),
    },
  });
}

test("successful placement publishes one deduplicated post-commit invalidation set", async () => {
  const pool = placementPool();
  const events = [];
  const result = await placementService(pool, events).placeOrder(
    checkout,
    "c90e1736-822d-4e88-82ed-5c1dde8ba003",
    "127.0.0.1"
  );
  assert.equal(result.replayed, false);
  assert.equal(result.order.displayOrderNumber, "012");
  assert.match(result.order.trackingId, /^CB-[0-9A-HJKMNP-TV-Z]{20}$/);
  assert.deepEqual(
    events.map(({ type, afterCommit }) => [type, afterCommit]),
    [
      ["order.created", "COMMIT"],
      ["inventory.updated", "COMMIT"],
      ["product.updated", "COMMIT"],
      ["product.availability_changed", "COMMIT"],
      ["product.updated", "COMMIT"],
      ["product.availability_changed", "COMMIT"],
      ["notification.created", "COMMIT"],
    ]
  );
  assert.deepEqual(events[0].data, {
    entityId: pool.createdOrderId,
    version: 1,
  });
  assert.deepEqual(events[1].data, { entityId: pool.productId, version: 2 });
  const productEvents = events.filter(({ type }) => type === "product.updated");
  assert.deepEqual(
    new Set(productEvents.map(({ data }) => data.entityId)),
    new Set([pool.productId, pool.relatedProductId])
  );
  const serialized = JSON.stringify(events);
  for (const forbidden of [
    result.order.trackingId,
    "displayOrderNumber",
    checkout.customer.phone,
    checkout.customer.email,
    "amountCents",
    "notification body",
  ]) {
    assert.equal(serialized.includes(forbidden), false);
  }
});

test("a failed placement commit publishes no realtime invalidation", async () => {
  const pool = placementPool({ failCommit: true });
  const events = [];
  await assert.rejects(
    placementService(pool, events).placeOrder(
      checkout,
      "c90e1736-822d-4e88-82ed-5c1dde8ba004",
      "127.0.0.1"
    ),
    /commit failed/
  );
  assert.equal(pool.statements.at(-1).sql, "ROLLBACK");
  assert.deepEqual(events, []);
});

/* Refunds. The reversal is a financial event: it must write the Transaction
   that reverses the payment, copy every amount from that payment rather than
   the request, and refuse outright wherever the money cannot actually be
   returned. */

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const PAYMENT_ID = "22222222-2222-4222-8222-222222222222";

const paidOrder = (overrides = {}) => ({
  id: ORDER_ID,
  tracking_id: "CB-0123456789ABCDEFGHJK",
  order_number: "12",
  status: "delivered",
  payment_method: "cash_on_delivery",
  payment_status: "paid",
  inventory_status: "consumed",
  currency: "USD",
  delivery_fee_cents: 500,
  subtotal_cents: 5500,
  total_cents: 6000,
  version: 3,
  ...overrides,
});

const payment = {
  id: PAYMENT_ID,
  order_id: ORDER_ID,
  payment_method: "cash_on_delivery",
  amount_cents: 6000,
  subtotal_cents: 5500,
  delivery_fee_cents: 500,
  currency: "USD",
};

function refundPool({
  order = paidOrder(),
  payments = [payment],
  refunds = [],
  failCommit = false,
}) {
  const statements = [];
  const query = async (sql, values) => {
    statements.push({ sql, values });
    if (sql === "COMMIT" && failCommit) throw new Error("commit failed");
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rowCount: 0, rows: [] };
    if (sql.includes("FROM orders WHERE id=$1 FOR UPDATE"))
      return { rowCount: 1, rows: [order] };
    if (sql.includes("type='payment'"))
      return { rowCount: payments.length, rows: payments };
    if (sql.includes("related_transaction_id=$1"))
      return { rowCount: refunds.length, rows: refunds };
    if (sql.includes("UPDATE orders SET payment_status='refunded'"))
      return {
        rowCount: 1,
        rows: [{ ...order, payment_status: "refunded", status: "refunded" }],
      };
    return { rowCount: 0, rows: [] };
  };
  return {
    statements,
    query,
    async connect() {
      return { query, release: () => {} };
    },
  };
}

const refundService = (pool, realtimePublisher = null) =>
  createOrderService({
    pool,
    emailDeliveryService: null,
    orderRateLimitService: null,
    realtimePublisher,
  });

test("a refund reverses exactly the payment it names, from the ledger not the request", async () => {
  const pool = refundPool({});
  const events = [];
  const realtimePublisher = {
    publishAdmin(type, data) {
      events.push({ type, data, afterCommit: pool.statements.at(-1).sql });
    },
    publishPublic() {
      throw new Error("Refunds must not emit public events");
    },
  };
  const result = await refundService(pool, realtimePublisher).refundOrder(
    ORDER_ID,
    { expectedVersion: 3 },
    "actor"
  );

  assert.equal(result.order.paymentStatus, "refunded");
  assert.equal(result.order.status, "refunded");

  const inserted = pool.statements.find(({ sql }) =>
    sql.includes("INSERT INTO transactions")
  );
  // Amounts are copied from the payment being reversed, and the refund names
  // it, so a reversal can only ever return what was actually taken.
  assert.match(inserted.sql, /'refund'/);
  assert.deepEqual(inserted.values.slice(4, 9), [
    6000,
    5500,
    500,
    "USD",
    PAYMENT_ID,
  ]);
  // Both the money and the Order state are recorded, in one transaction.
  assert.equal(
    pool.statements.filter(({ sql }) =>
      sql.includes("INSERT INTO order_status_history")
    ).length,
    2
  );
  assert.equal(pool.statements.at(-1).sql, "COMMIT");
  assert.deepEqual(
    events.map(({ type, afterCommit }) => [type, afterCommit]),
    [
      ["order.updated", "COMMIT"],
      ["transaction.created", "COMMIT"],
      ["revenue.updated", "COMMIT"],
    ]
  );
});

test("a refund is refused wherever the money cannot actually be returned", async () => {
  const cases = [
    [{ payment_status: "pending" }, "INVALID_REFUND_TRANSITION"],
    // Whish refunds require the provider; recording one now would claim money
    // moved when nothing asked Whish to move it.
    [{ payment_method: "whish" }, "REFUND_PROVIDER_UNAVAILABLE"],
    [{ status: "out_for_delivery" }, "INVALID_REFUND_TRANSITION"],
  ];
  for (const [overrides, code] of cases) {
    const pool = refundPool({ order: paidOrder(overrides) });
    const events = [];
    await assert.rejects(
      refundService(pool, {
        publishAdmin: (...args) => events.push(args),
        publishPublic: (...args) => events.push(args),
      }).refundOrder(ORDER_ID, { expectedVersion: 3 }, "a"),
      (error) => error.code === code,
      `${JSON.stringify(overrides)} must be refused as ${code}`
    );
    // Nothing is written on a refusal.
    assert.equal(
      pool.statements.some(({ sql }) =>
        sql.includes("INSERT INTO transactions")
      ),
      false
    );
    assert.equal(pool.statements.at(-1).sql, "ROLLBACK");
    assert.deepEqual(events, []);
  }
});

test("a failed financial commit publishes no realtime event", async () => {
  const pool = refundPool({ failCommit: true });
  const events = [];
  await assert.rejects(
    refundService(pool, {
      publishAdmin: (...args) => events.push(args),
      publishPublic: (...args) => events.push(args),
    }).refundOrder(ORDER_ID, { expectedVersion: 3 }, "actor"),
    /commit failed/
  );
  assert.equal(pool.statements.at(-1).sql, "ROLLBACK");
  assert.deepEqual(events, []);
});

function orderMutationPool({ operation, failCommit = false }) {
  const statements = [];
  const base = paidOrder({
    status: operation === "status" ? "placed" : "delivered",
    payment_status: "pending",
    inventory_status: "deducted",
  });
  const query = async (sql, values) => {
    statements.push({ sql, values });
    if (sql === "COMMIT" && failCommit) throw new Error("commit failed");
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [], rowCount: 0 };
    if (sql.includes("SELECT * FROM orders WHERE id=$1 FOR UPDATE"))
      return { rows: [base], rowCount: 1 };
    if (sql.includes("UPDATE orders SET status="))
      return {
        rows: [{ ...base, status: "confirmed", version: base.version + 1 }],
        rowCount: 1,
      };
    if (sql.includes("UPDATE orders SET payment_status='paid'"))
      return {
        rows: [{ ...base, payment_status: "paid", version: base.version + 1 }],
        rowCount: 1,
      };
    return { rows: [], rowCount: 1 };
  };
  return {
    statements,
    query,
    async connect() {
      return { query, release() {} };
    },
  };
}

test("status and payment mutations publish their exact event sets only after commit", async () => {
  const statusPool = orderMutationPool({ operation: "status" });
  const statusEvents = [];
  await refundService(statusPool, {
    publishAdmin: (type, data) =>
      statusEvents.push({
        type,
        data,
        afterCommit: statusPool.statements.at(-1).sql,
      }),
    publishPublic: (...args) => statusEvents.push(args),
  }).updateStatus(
    ORDER_ID,
    { expectedVersion: 3, status: "confirmed" },
    "actor"
  );
  assert.deepEqual(statusEvents, [
    {
      type: "order.updated",
      data: { entityId: ORDER_ID, version: 4 },
      afterCommit: "COMMIT",
    },
  ]);

  const paymentPool = orderMutationPool({ operation: "payment" });
  const paymentEvents = [];
  await refundService(paymentPool, {
    publishAdmin: (type, data) =>
      paymentEvents.push({
        type,
        data,
        afterCommit: paymentPool.statements.at(-1).sql,
      }),
    publishPublic: (...args) => paymentEvents.push(args),
  }).updatePayment(ORDER_ID, { expectedVersion: 3, status: "paid" }, "actor");
  assert.deepEqual(
    paymentEvents.map(({ type, afterCommit }) => [type, afterCommit]),
    [
      ["order.updated", "COMMIT"],
      ["transaction.created", "COMMIT"],
      ["revenue.updated", "COMMIT"],
    ]
  );
  assert.deepEqual(paymentEvents[0].data, {
    entityId: ORDER_ID,
    version: 4,
  });
  assert.match(paymentEvents[1].data.entityId, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(paymentEvents[2].data, { entityId: ORDER_ID });
});

test("an Order can be refunded only once", async () => {
  const pool = refundPool({ refunds: [{ exists: 1 }] });
  await assert.rejects(
    refundService(pool).refundOrder(ORDER_ID, { expectedVersion: 3 }, "actor"),
    (error) => error.code === "ORDER_ALREADY_REFUNDED"
  );
  assert.equal(
    pool.statements.some(({ sql }) => sql.includes("INSERT INTO transactions")),
    false
  );
});

test("Deny is no longer reachable, even for a paid Order", async () => {
  // Deny is retired for new Orders: nothing transitions into it any more,
  // so this is now INVALID_ORDER_TRANSITION rather than the old
  // REFUND_REQUIRED_BEFORE_DENIAL guard, which is unreachable from a live
  // transition and is kept only so a historical denied+paid Order still
  // refunds correctly (see the legacy Refund tests above).
  const pool = refundPool({ order: paidOrder({ status: "confirmed" }) });
  await assert.rejects(
    refundService(pool).updateStatus(
      ORDER_ID,
      { expectedVersion: 3, status: "denied" },
      "actor"
    ),
    (error) => error.code === "INVALID_ORDER_TRANSITION"
  );
  // A refund is likewise not something a status edit can assert.
  await assert.rejects(
    refundService(refundPool({})).updateStatus(
      ORDER_ID,
      { expectedVersion: 3, status: "refunded" },
      "actor"
    ),
    (error) => error.code === "REFUND_REQUIRES_REFUND_ACTION"
  );
});

test("public Orders route requires JSON, forwards idempotency identity, and preserves replay status", async () => {
  const calls = [];
  const app = express();
  app.use(
    "/api/storefront/orders",
    createPublicOrderRoutes({
      getClientAddress: createGetClientAddress({ trustProxyMode: "none" }),
      orderService: {
        async placeOrder(body, key, source) {
          calls.push({ body, key, source });
          return {
            order: { trackingId: "CB-00000000000000000000" },
            replayed: calls.length > 1,
          };
        },
      },
    })
  );
  app.use(errorHandler);
  const server = await listen(app);
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/storefront/orders`;
    const key = "c90e1736-822d-4e88-82ed-5c1dde8ba002";
    const first = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify(checkout),
    });
    assert.equal(first.status, 201);
    assert.equal(first.headers.get("cache-control"), "no-store");
    const second = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify(checkout),
    });
    assert.equal(second.status, 200);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].key, key);
    assert.equal(typeof calls[0].source, "string");
    const wrongType = await fetch(url, { method: "POST", body: "{}" });
    assert.equal(wrongType.status, 415);
    const oversized = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payload: "x".repeat(33 * 1024) }),
    });
    assert.equal(oversized.status, 413);
  } finally {
    await close(server);
  }
});

test("Staff can read Orders while only Admin can mutate", async () => {
  const mutations = [];
  const orderService = {
    listOrders: async () => ({ orders: [] }),
    getOrder: async () => ({ order: { id: "order" } }),
    updateStatus: async (...args) => {
      mutations.push(["status", ...args]);
      return { order: { status: "confirmed" } };
    },
    updatePayment: async (...args) => {
      mutations.push(["payment", ...args]);
      return { order: { paymentStatus: "paid" } };
    },
    refundOrder: async (...args) => {
      mutations.push(["refund", ...args]);
      return { order: { paymentStatus: "refunded" } };
    },
  };
  const authenticateAdmin = (request, _response, next) => {
    request.adminUser = { id: "actor", role: request.get("X-Role") };
    next();
  };
  const pass = (_request, _response, next) => next();
  const app = express();
  app.use(express.json());
  app.use(
    "/api/admin/orders",
    createAdminOrderRoutes({
      orderService,
      authenticateAdmin,
      csrfProtection: pass,
      requireTrustedOrigin: pass,
    })
  );
  app.use(errorHandler);
  const server = await listen(app);
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/admin/orders`;
    assert.equal(
      (await fetch(base, { headers: { "X-Role": "staff" } })).status,
      200
    );
    assert.equal(
      (await fetch(`${base}/order`, { headers: { "X-Role": "staff" } })).status,
      200
    );
    // Status is fulfilment, and fulfilment is open to Staff: Confirm,
    // Cancel, dispatch and delivery all travel this one route, and it is
    // updateStatus's own refusal of `refunded` that keeps money off it --
    // not a role check here. Both roles must reach it.
    const staffMutation = await fetch(`${base}/order/status`, {
      method: "PATCH",
      headers: { "X-Role": "staff", "Content-Type": "application/json" },
      body: JSON.stringify({ expectedVersion: 1, status: "confirmed" }),
    });
    assert.equal(staffMutation.status, 200);
    const adminMutation = await fetch(`${base}/order/status`, {
      method: "PATCH",
      headers: { "X-Role": "admin", "Content-Type": "application/json" },
      body: JSON.stringify({ expectedVersion: 1, status: "confirmed" }),
    });
    assert.equal(adminMutation.status, 200);
    assert.equal(mutations.length, 2);
    assert.equal(mutations[0].at(-1), "actor");

    // Payment and refund are money: Admin only, unchanged.
    const staffPayment = await fetch(`${base}/order/payment`, {
      method: "PATCH",
      headers: { "X-Role": "staff", "Content-Type": "application/json" },
      body: JSON.stringify({ expectedVersion: 1, status: "paid" }),
    });
    assert.equal(staffPayment.status, 403);
    const adminPayment = await fetch(`${base}/order/payment`, {
      method: "PATCH",
      headers: { "X-Role": "admin", "Content-Type": "application/json" },
      body: JSON.stringify({ expectedVersion: 1, status: "paid" }),
    });
    assert.equal(adminPayment.status, 200);

    const staffRefund = await fetch(`${base}/order/refund`, {
      method: "PATCH",
      headers: { "X-Role": "staff", "Content-Type": "application/json" },
      body: JSON.stringify({ expectedVersion: 1 }),
    });
    assert.equal(staffRefund.status, 403);
    const adminRefund = await fetch(`${base}/order/refund`, {
      method: "PATCH",
      headers: { "X-Role": "admin", "Content-Type": "application/json" },
      body: JSON.stringify({ expectedVersion: 1 }),
    });
    assert.equal(adminRefund.status, 200);
    assert.deepEqual(mutations.at(-1), [
      "refund",
      "order",
      { expectedVersion: 1 },
      "actor",
    ]);
  } finally {
    await close(server);
  }
});

/* Staff can drive the status route, but updateStatus's own refusal of
   `refunded` is what stops them reaching money through it -- not a role
   check on the route. This is the load-bearing boundary the plan calls
   out: if that refusal is ever removed, Staff gains a way to move money
   with no test to catch it, so it is asserted directly here rather than
   only through the mocked orderService above. */
test("Staff cannot reach a refund through the status route", async () => {
  const orderService = createOrderService({
    pool: {
      query: async () => {
        throw new Error("unexpected database access");
      },
    },
  });
  const authenticateAdmin = (request, _response, next) => {
    request.adminUser = { id: "actor", role: "staff" };
    next();
  };
  const pass = (_request, _response, next) => next();
  const app = express();
  app.use(express.json());
  app.use(
    "/api/admin/orders",
    createAdminOrderRoutes({
      orderService,
      authenticateAdmin,
      csrfProtection: pass,
      requireTrustedOrigin: pass,
    })
  );
  app.use(errorHandler);
  const server = await listen(app);
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/admin/orders/11111111-1111-4111-8111-111111111111/status`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedVersion: 1, status: "refunded" }),
      }
    );
    // 409, not 403: the route let the request through (Staff may fulfil),
    // and the service refused the transition (only Refund moves money).
    const body = await response.json();
    assert.equal(response.status, 409);
    assert.equal(body.code, "REFUND_REQUIRES_REFUND_ACTION");
  } finally {
    await close(server);
  }
});

/* The state machine. Deny is retired for new Orders; Cancel replaces it,
   reachable only from `confirmed`. */
test("Cancel is reachable only from confirmed", async () => {
  function attempt(fromStatus) {
    const rows = [
      {
        id: "order",
        version: 1,
        status: fromStatus,
        payment_method: "cash_on_delivery",
        payment_status: "pending",
      },
    ];
    const service = createOrderService({
      pool: {
        connect: async () => ({
          query: async (sql) => {
            if (/^BEGIN|^COMMIT|^ROLLBACK/.test(sql)) return {};
            if (/SELECT \* FROM orders WHERE id=\$1 FOR UPDATE/.test(sql))
              return { rows, rowCount: 1 };
            throw new Error(`unexpected query for ${fromStatus}: ${sql}`);
          },
          release: () => {},
        }),
      },
    });
    return service.updateStatus(
      "11111111-1111-4111-8111-111111111111",
      { expectedVersion: 1, status: "cancelled" },
      "actor"
    );
  }

  for (const fromStatus of [
    "placed",
    "out_for_delivery",
    "delivered",
    "denied",
    "refunded",
  ]) {
    await assert.rejects(
      attempt(fromStatus),
      (error) => error.code === "INVALID_ORDER_TRANSITION",
      `cancel from ${fromStatus} must be refused`
    );
  }
});

test("Deny is retired: placed and out_for_delivery no longer accept it", async () => {
  function attempt(fromStatus) {
    const rows = [{ id: "order", version: 1, status: fromStatus }];
    const service = createOrderService({
      pool: {
        connect: async () => ({
          query: async (sql) => {
            if (/^BEGIN|^COMMIT|^ROLLBACK/.test(sql)) return {};
            if (/SELECT \* FROM orders WHERE id=\$1 FOR UPDATE/.test(sql))
              return { rows, rowCount: 1 };
            throw new Error("unexpected query");
          },
          release: () => {},
        }),
      },
    });
    return service.updateStatus(
      "11111111-1111-4111-8111-111111111111",
      { expectedVersion: 1, status: "denied" },
      "actor"
    );
  }
  for (const fromStatus of ["placed", "confirmed", "out_for_delivery"]) {
    await assert.rejects(
      attempt(fromStatus),
      (error) => error.code === "INVALID_ORDER_TRANSITION"
    );
  }
});

// F-1: a duplicated query key (?status=a&status=b) makes Express parse the
// value as an array. Without a scalar check, that array reaches PostgreSQL
// bound to a scalar comparison and PostgreSQL's type-mismatch error is not an
// AppError, so it would surface as a raw 500 instead of a clean 400.
test("listOrders rejects a non-scalar status or paymentStatus before any query runs", async () => {
  function serviceThatThrowsOnQuery() {
    return createOrderService({
      pool: {
        query: async () => {
          throw new Error("listOrders must not query the database");
        },
      },
    });
  }
  await assert.rejects(
    serviceThatThrowsOnQuery().listOrders({ status: ["a", "b"] }),
    (error) => error.code === "INVALID_ORDER_QUERY" && error.status === 400
  );
  await assert.rejects(
    serviceThatThrowsOnQuery().listOrders({ paymentStatus: ["a", "b"] }),
    (error) => error.code === "INVALID_ORDER_QUERY" && error.status === 400
  );
});

test("listOrders still accepts valid scalar status and paymentStatus", async () => {
  const seenValues = [];
  const service = createOrderService({
    pool: {
      query: async (sql, values) => {
        seenValues.push(values);
        if (/^SELECT count/.test(sql)) return { rows: [{ count: 0 }] };
        return { rows: [] };
      },
    },
  });
  const result = await service.listOrders({
    status: "confirmed",
    paymentStatus: "paid",
  });
  assert.deepEqual(result.orders, []);
  assert.ok(seenValues[0].includes("confirmed"));
  assert.ok(seenValues[0].includes("paid"));
});
