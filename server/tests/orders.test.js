import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { errorHandler } from "../middleware/errorHandler.js";
import {
  createAdminOrderRoutes,
  createPublicOrderRoutes,
} from "../routes/orderRoutes.js";
import { createOrderService } from "../services/orderService.js";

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

/* Refunds. The reversal is a financial event: it must write the Transaction
   that reverses the payment, copy every amount from that payment rather than
   the request, and refuse outright wherever the money cannot actually be
   returned. */

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const PAYMENT_ID = "22222222-2222-4222-8222-222222222222";

const paidOrder = (overrides = {}) => ({
  id: ORDER_ID,
  tracking_id: "CB-0123456789ABCDEFGHJK",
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

function refundPool({ order = paidOrder(), payments = [payment], refunds = [] }) {
  const statements = [];
  const query = async (sql, values) => {
    statements.push({ sql, values });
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

const refundService = (pool) =>
  createOrderService({
    pool,
    emailDeliveryService: null,
    orderRateLimitService: null,
  });

test("a refund reverses exactly the payment it names, from the ledger not the request", async () => {
  const pool = refundPool({});
  const result = await refundService(pool).refundOrder(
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
  assert.deepEqual(inserted.values.slice(4, 9), [6000, 5500, 500, "USD", PAYMENT_ID]);
  // Both the money and the Order state are recorded, in one transaction.
  assert.equal(
    pool.statements.filter(({ sql }) =>
      sql.includes("INSERT INTO order_status_history")
    ).length,
    2
  );
  assert.equal(pool.statements.at(-1).sql, "COMMIT");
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
    await assert.rejects(
      refundService(pool).refundOrder(ORDER_ID, { expectedVersion: 3 }, "a"),
      (error) => error.code === code,
      `${JSON.stringify(overrides)} must be refused as ${code}`
    );
    // Nothing is written on a refusal.
    assert.equal(
      pool.statements.some(({ sql }) => sql.includes("INSERT INTO transactions")),
      false
    );
    assert.equal(pool.statements.at(-1).sql, "ROLLBACK");
  }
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

  for (const fromStatus of ["placed", "out_for_delivery", "delivered", "denied", "refunded"]) {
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
