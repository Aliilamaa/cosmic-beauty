/* Batch 1: the Order lifecycle after Deny was retired.
 *
 *   Placed -> Confirmed -> Out for Delivery -> Delivered
 *   Cancelled        (from Placed or Confirmed only)
 *   Delivery Failed  (from Out for Delivery only)
 *
 * Three separate actions credit stock back -- Cancel, Confirm Returned Stock
 * and Refund -- and every one of them must do it exactly once. These tests
 * drive the service against a recording fake pool, so they assert the actual
 * SQL issued: which inventory source was written, how many allocation rows
 * were reversed, and whether the customer email was queued inside the
 * transaction or after it. No database, no network.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createOrderService } from "../services/orderService.js";

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const PRODUCT_ID = "33333333-3333-4333-8333-333333333333";
const PAYMENT_ID = "22222222-2222-4222-8222-222222222222";

const allocation = (overrides = {}) => ({
  id: "44444444-4444-4444-8444-444444444444",
  order_id: ORDER_ID,
  product_id: PRODUCT_ID,
  variant_id: null,
  catalog_product_id: PRODUCT_ID,
  sellable_kind_snapshot: "simple",
  product_name_snapshot: "Example",
  sku_snapshot: "SKU-1",
  quantity: 2,
  state: "deducted",
  ...overrides,
});

const order = (overrides = {}) => ({
  id: ORDER_ID,
  tracking_id: "CB-0123456789ABCDEFGHJK",
  order_number: "12",
  customer_name: "Guest Customer",
  customer_email: "guest@example.test",
  status: "confirmed",
  payment_method: "cash_on_delivery",
  payment_status: "pending",
  inventory_status: "deducted",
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

function lifecyclePool({
  current = order(),
  allocations = [allocation()],
  payments = [payment],
  refunds = [],
  failCommit = false,
} = {}) {
  const statements = [];
  const rows = allocations.map((row) => ({ ...row }));
  const query = async (sql, values) => {
    statements.push({ sql, values });
    if (sql === "COMMIT" && failCommit) throw new Error("commit failed");
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [], rowCount: 0 };
    if (sql.includes("SELECT * FROM orders WHERE id=$1 FOR UPDATE"))
      return { rows: [current], rowCount: 1 };
    if (sql.includes("FROM order_inventory_allocations allocation"))
      return { rows, rowCount: rows.length };
    if (sql.includes("FROM simple_inventory_levels"))
      return {
        rows: [
          { on_hand_quantity: 5, reserved_quantity: 0, available_quantity: 5 },
        ],
        rowCount: 1,
      };
    if (sql.startsWith("UPDATE simple_inventory_levels"))
      return { rows: [{ version: 2 }], rowCount: 1 };
    if (sql.includes("UPDATE orders SET"))
      return {
        rows: [{ ...current, version: current.version + 1 }],
        rowCount: 1,
      };
    if (sql.includes("type='payment'"))
      return { rows: payments, rowCount: payments.length };
    if (sql.includes("related_transaction_id=$1"))
      return { rows: refunds, rowCount: refunds.length };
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

/* Records each queued message together with the statement that had just run,
   which is what proves the email was written inside the Order's transaction
   rather than fired off beside it. */
function emailQueue(pool) {
  const queued = [];
  return {
    queued,
    enqueue: async (_queryable, message) => {
      queued.push({ ...message, afterStatement: pool.statements.at(-1).sql });
      return { deliveryId: "delivery", state: "pending", created: true };
    },
  };
}

function serviceFor(pool, email = emailQueue(pool)) {
  return {
    email,
    service: createOrderService({
      pool,
      emailDeliveryService: email,
      orderRateLimitService: null,
    }),
  };
}

const restockSources = (pool) =>
  pool.statements
    .filter(({ sql }) => sql.includes("INSERT INTO inventory_history"))
    .map(({ values }) => values[10]);

const restockedAllocations = (pool) =>
  pool.statements.filter(({ sql }) =>
    sql.startsWith("UPDATE order_inventory_allocations SET state='restocked'")
  );

// ---------------------------------------------------------------------------
// Transitions
// ---------------------------------------------------------------------------

/* Every cell of the state machine, asserted as a table rather than as prose,
   so a transition cannot be quietly added or removed without this failing.
   `refunded` is absent from both axes on purpose: it is not a fulfilment
   state, and the test below proves updateStatus refuses it outright. */
test("the Order state machine allows exactly the approved transitions", async () => {
  const allowed = {
    placed: ["confirmed", "cancelled"],
    confirmed: ["out_for_delivery", "cancelled"],
    out_for_delivery: ["delivered", "delivery_failed"],
    delivered: [],
    delivery_failed: [],
    denied: [],
    cancelled: [],
    refunded: [],
  };
  const targets = [
    "placed",
    "confirmed",
    "out_for_delivery",
    "delivered",
    "delivery_failed",
    "cancelled",
    "denied",
  ];

  for (const [from, permitted] of Object.entries(allowed)) {
    for (const to of targets) {
      const pool = lifecyclePool({ current: order({ status: from }) });
      const { service } = serviceFor(pool);
      const attempt = service.updateStatus(
        ORDER_ID,
        { expectedVersion: 3, status: to },
        "actor"
      );
      if (permitted.includes(to)) {
        await attempt;
        assert.equal(
          pool.statements.at(-1).sql,
          "COMMIT",
          `${from} -> ${to} must be allowed`
        );
      } else {
        await assert.rejects(
          attempt,
          (error) => error.code === "INVALID_ORDER_TRANSITION",
          `${from} -> ${to} must be refused`
        );
      }
    }
  }
});

/* Refund is a financial event. It is not reachable as a fulfilment status
   from anywhere, and the refusal names the action that actually does it
   rather than reading as an ordinary illegal transition. */
test("refunded is not a fulfilment status and cannot be set from any state", async () => {
  for (const from of [
    "placed",
    "confirmed",
    "out_for_delivery",
    "delivered",
    "delivery_failed",
    "cancelled",
    "denied",
    "refunded",
  ]) {
    const pool = lifecyclePool({ current: order({ status: from }) });
    const { service, email } = serviceFor(pool);
    await assert.rejects(
      service.updateStatus(
        ORDER_ID,
        { expectedVersion: 3, status: "refunded" },
        "actor"
      ),
      (error) => error.code === "REFUND_REQUIRES_REFUND_ACTION",
      `refunded from ${from} must be refused`
    );
    assert.deepEqual(restockSources(pool), []);
    assert.deepEqual(email.queued, []);
  }
});

/* Deny is retired. Nothing in the service knows how to write it any more, so
   every source state -- including the ones that could once reach it -- is
   refused as an ordinary illegal transition, and no inventory or audit row is
   written on the way out. */
test("no live transition can reach denied", async () => {
  for (const from of [
    "placed",
    "confirmed",
    "out_for_delivery",
    "delivered",
    "delivery_failed",
    "cancelled",
    "denied",
    "refunded",
  ]) {
    const pool = lifecyclePool({ current: order({ status: from }) });
    const { service, email } = serviceFor(pool);
    await assert.rejects(
      service.updateStatus(
        ORDER_ID,
        { expectedVersion: 3, status: "denied" },
        "actor"
      ),
      (error) => error.code === "INVALID_ORDER_TRANSITION",
      `deny from ${from} must be refused`
    );
    assert.deepEqual(restockSources(pool), []);
    assert.deepEqual(email.queued, []);
    assert.equal(pool.statements.at(-1).sql, "ROLLBACK");
  }
  // A paid Order is refused for the same reason as any other: the transition
  // does not exist, so the old "refund before denying" guard is not merely
  // unused but unreachable.
  const paid = lifecyclePool({
    current: order({ status: "confirmed", payment_status: "paid" }),
  });
  await assert.rejects(
    serviceFor(paid).service.updateStatus(
      ORDER_ID,
      { expectedVersion: 3, status: "denied" },
      "actor"
    ),
    (error) => error.code === "INVALID_ORDER_TRANSITION"
  );
});

// ---------------------------------------------------------------------------
// Cancellation
// ---------------------------------------------------------------------------

test("cancelling restores stock once and queues the cancellation email in the same transaction", async () => {
  for (const from of ["placed", "confirmed"]) {
    const pool = lifecyclePool({ current: order({ status: from }) });
    const { service, email } = serviceFor(pool);
    await service.updateStatus(
      ORDER_ID,
      { expectedVersion: 3, status: "cancelled", reason: "Customer asked" },
      "actor"
    );

    // One reversal per allocation, under the cancellation source name.
    assert.deepEqual(restockSources(pool), ["order_cancellation_return"]);
    assert.equal(restockedAllocations(pool).length, 1);

    const history = pool.statements.find(({ sql }) =>
      sql.includes("INSERT INTO inventory_history")
    );
    // Positive movement, attributed to an actor and to this Order.
    assert.equal(history.values[5], 2);
    assert.equal(history.values[11], ORDER_ID);
    assert.equal(history.values[12], "actor");

    // Reason, actor and time are recorded against the Order itself too.
    const statusEvent = pool.statements.find(({ sql }) =>
      sql.includes("INSERT INTO order_status_history")
    );
    assert.deepEqual(statusEvent.values.slice(2), [
      from,
      "cancelled",
      "Customer asked",
      "actor",
    ]);
    assert.match(
      pool.statements.find(({ sql }) =>
        sql.includes("UPDATE orders SET status=")
      ).sql,
      /cancelled_at=CASE WHEN \$2::varchar='cancelled' THEN now\(\)/
    );

    assert.equal(email.queued.length, 1);
    assert.equal(email.queued[0].messageType, "customer_order_cancelled");
    assert.equal(
      email.queued[0].deduplicationKey,
      `order-cancelled/${ORDER_ID}`
    );
    assert.equal(email.queued[0].recipientEmail, "guest@example.test");
    // Queued before the commit, so a rollback takes the message with it and
    // the worker can never see a cancellation that did not happen.
    assert.notEqual(email.queued[0].afterStatement, "COMMIT");
    assert.equal(pool.statements.at(-1).sql, "COMMIT");
  }
});

test("a cancellation whose transaction fails restores nothing and sends nothing", async () => {
  const pool = lifecyclePool({ failCommit: true });
  const { service, email } = serviceFor(pool);
  await assert.rejects(
    service.updateStatus(
      ORDER_ID,
      { expectedVersion: 3, status: "cancelled" },
      "actor"
    ),
    /commit failed/
  );
  // The message was queued in the transaction that just rolled back, so it
  // rolled back with it -- nothing durable was written.
  assert.equal(pool.statements.at(-1).sql, "ROLLBACK");
  assert.equal(email.queued[0].afterStatement !== "COMMIT", true);
});

test("cancelling an Order whose stock already came back is refused, not repeated", async () => {
  const pool = lifecyclePool({
    current: order({ inventory_status: "restocked" }),
    allocations: [allocation({ state: "restocked" })],
  });
  const { service, email } = serviceFor(pool);
  await assert.rejects(
    service.updateStatus(
      ORDER_ID,
      { expectedVersion: 3, status: "cancelled" },
      "actor"
    ),
    (error) => error.code === "ORDER_INVENTORY_RESOLVED"
  );
  assert.deepEqual(restockSources(pool), []);
  assert.deepEqual(email.queued, []);
  assert.equal(pool.statements.at(-1).sql, "ROLLBACK");
});

// ---------------------------------------------------------------------------
// Delivery Failed and Returned Stock
// ---------------------------------------------------------------------------

test("a failed delivery settles the Order but leaves the stock out", async () => {
  const pool = lifecyclePool({
    current: order({ status: "out_for_delivery" }),
  });
  const { service, email } = serviceFor(pool);
  const result = await service.updateStatus(
    ORDER_ID,
    { expectedVersion: 3, status: "delivery_failed", reason: "No answer" },
    "actor"
  );

  // The goods are with the courier, not on the shelf: nothing is credited
  // back and no allocation is touched until someone confirms the return.
  assert.deepEqual(restockSources(pool), []);
  assert.equal(restockedAllocations(pool).length, 0);
  assert.equal(
    pool.statements.some(({ sql }) =>
      sql.includes("FROM order_inventory_allocations")
    ),
    false
  );
  // Inventory stays exactly where it was.
  assert.equal(
    pool.statements.find(({ sql }) => sql.includes("UPDATE orders SET status="))
      .values[2],
    "deducted"
  );
  assert.equal(result.order.status, "out_for_delivery"); // fake pool echoes input row
  // A failed delivery is not a cancellation, so the customer is not told one
  // happened.
  assert.deepEqual(email.queued, []);
  assert.equal(pool.statements.at(-1).sql, "COMMIT");
});

test("Confirm Returned Stock restores once, records the return, and leaves the status alone", async () => {
  const pool = lifecyclePool({ current: order({ status: "delivery_failed" }) });
  const { service, email } = serviceFor(pool);
  await service.confirmReturnedStock(
    ORDER_ID,
    { expectedVersion: 3, reason: "Courier returned 2" },
    "actor"
  );

  assert.deepEqual(restockSources(pool), ["failed_delivery_return"]);
  assert.equal(restockedAllocations(pool).length, 1);

  // The Order row records the inventory outcome only; its customer-facing
  // status is never rewritten by an internal warehouse action.
  const update = pool.statements.find(({ sql }) =>
    sql.includes("UPDATE orders SET inventory_status='restocked'")
  );
  assert.ok(update);
  assert.equal(update.sql.includes("status=$2"), false);

  // Recorded as an inventory event, which keeps it off the customer timeline.
  const event = pool.statements.find(({ sql }) =>
    sql.includes("INSERT INTO order_status_history")
  );
  assert.match(event.sql, /'inventory_status','deducted','restocked'/);
  assert.deepEqual(event.values.slice(2), ["Courier returned 2", "actor"]);

  assert.match(
    pool.statements.find(({ sql }) => sql.includes("INSERT INTO audit_events"))
      .values[2],
    /^order\.returned_stock$/
  );
  assert.deepEqual(email.queued, []);
  assert.equal(pool.statements.at(-1).sql, "COMMIT");
});

test("Returned Stock cannot be confirmed twice, nor outside a failed delivery", async () => {
  // Second confirmation: the Order already says the stock is back.
  const repeated = lifecyclePool({
    current: order({
      status: "delivery_failed",
      inventory_status: "restocked",
    }),
    allocations: [allocation({ state: "restocked" })],
  });
  await assert.rejects(
    serviceFor(repeated).service.confirmReturnedStock(
      ORDER_ID,
      { expectedVersion: 3 },
      "actor"
    ),
    (error) => error.code === "ORDER_INVENTORY_RESOLVED"
  );
  assert.deepEqual(restockSources(repeated), []);
  assert.equal(repeated.statements.at(-1).sql, "ROLLBACK");

  // And it is meaningless anywhere else in the lifecycle.
  for (const status of [
    "placed",
    "confirmed",
    "out_for_delivery",
    "delivered",
    "cancelled",
    "refunded",
  ]) {
    const pool = lifecyclePool({ current: order({ status }) });
    await assert.rejects(
      serviceFor(pool).service.confirmReturnedStock(
        ORDER_ID,
        { expectedVersion: 3 },
        "actor"
      ),
      (error) => error.code === "INVALID_RETURNED_STOCK",
      `Returned Stock from ${status} must be refused`
    );
    assert.deepEqual(restockSources(pool), []);
  }
});

test("Returned Stock respects the Order's version, like every other mutation", async () => {
  const pool = lifecyclePool({ current: order({ status: "delivery_failed" }) });
  await assert.rejects(
    serviceFor(pool).service.confirmReturnedStock(
      ORDER_ID,
      { expectedVersion: 2 },
      "actor"
    ),
    (error) => error.code === "ORDER_CONFLICT"
  );
  assert.deepEqual(restockSources(pool), []);
});

// ---------------------------------------------------------------------------
// Refunds
// ---------------------------------------------------------------------------

test("a completed refund restores stock once, writes its ledger row, and queues the refund email", async () => {
  const pool = lifecyclePool({
    current: order({
      status: "delivered",
      payment_status: "paid",
      inventory_status: "consumed",
    }),
    allocations: [allocation({ state: "consumed" })],
  });
  const { service, email } = serviceFor(pool);
  await service.refundOrder(
    ORDER_ID,
    { expectedVersion: 3, reason: "Damaged" },
    "actor"
  );

  assert.deepEqual(restockSources(pool), ["refund_return"]);
  assert.equal(restockedAllocations(pool).length, 1);

  // The Order stays delivered. The refund is recorded on payment_status and
  // in the ledger; nothing writes `refunded` to the fulfilment status, and
  // nothing records a fulfilment transition that never happened.
  const orderUpdate = pool.statements.find(({ sql }) =>
    sql.includes("UPDATE orders SET payment_status='refunded'")
  );
  assert.ok(orderUpdate);
  // The word boundary matters: `payment_status='refunded'` is exactly what
  // this refund SHOULD write, so a plain substring check would pass while
  // the fulfilment status was being clobbered.
  assert.equal(
    pool.statements.some(({ sql }) =>
      sql
        .replace(/payment_status/g, "paymentStatus")
        .includes("status='refunded'")
    ),
    false,
    "no statement may move the Order into a refunded fulfilment status"
  );
  const events = pool.statements.filter(({ sql }) =>
    sql.includes("INSERT INTO order_status_history")
  );
  assert.equal(events.length, 1);
  assert.match(events[0].sql, /'payment_status','paid','refunded'/);

  // Financial behaviour is unchanged: one refund row, amounts copied from the
  // payment being reversed, never from the request.
  const ledger = pool.statements.find(({ sql }) =>
    sql.includes("INSERT INTO transactions")
  );
  assert.match(ledger.sql, /'refund'/);
  assert.deepEqual(ledger.values.slice(4, 9), [
    6000,
    5500,
    500,
    "USD",
    PAYMENT_ID,
  ]);

  assert.equal(email.queued.length, 1);
  assert.equal(email.queued[0].messageType, "customer_refund_completed");
  assert.equal(
    email.queued[0].deduplicationKey,
    `refund-completed/${ORDER_ID}`
  );
  // The figure quoted to the customer is the one the ledger actually moved.
  assert.equal(
    email.queued[0].templateData.refundSummary,
    "Amount refunded: USD 60.00."
  );
  assert.notEqual(email.queued[0].afterStatement, "COMMIT");
  assert.equal(pool.statements.at(-1).sql, "COMMIT");
});

test("a refund that cannot commit leaves ledger, inventory and Order untouched", async () => {
  const pool = lifecyclePool({
    current: order({
      status: "delivered",
      payment_status: "paid",
      inventory_status: "consumed",
    }),
    allocations: [allocation({ state: "consumed" })],
    failCommit: true,
  });
  const events = [];
  const email = emailQueue(pool);
  const service = createOrderService({
    pool,
    emailDeliveryService: email,
    orderRateLimitService: null,
    realtimePublisher: {
      publishAdmin: (...args) => events.push(args),
      publishPublic: (...args) => events.push(args),
    },
  });
  await assert.rejects(
    service.refundOrder(ORDER_ID, { expectedVersion: 3 }, "actor"),
    /commit failed/
  );
  // Every write above was in the transaction that rolled back, and nothing
  // outside the database ran: no realtime event, no dispatched email.
  assert.equal(pool.statements.at(-1).sql, "ROLLBACK");
  assert.deepEqual(events, []);
  assert.notEqual(email.queued[0].afterStatement, "COMMIT");
});

test("refunding a legacy denied Order does not credit its stock a second time", async () => {
  const pool = lifecyclePool({
    current: order({
      status: "denied",
      payment_status: "paid",
      inventory_status: "restocked",
    }),
    allocations: [allocation({ state: "restocked" })],
  });
  const { service, email } = serviceFor(pool);
  await service.refundOrder(ORDER_ID, { expectedVersion: 3 }, "actor");

  // The denial already returned the goods; the refund must move money only.
  assert.deepEqual(restockSources(pool), []);
  assert.equal(restockedAllocations(pool).length, 0);
  assert.equal(
    pool.statements.some(({ sql }) => sql.includes("INSERT INTO transactions")),
    true
  );
  assert.equal(email.queued.length, 1);
  assert.equal(pool.statements.at(-1).sql, "COMMIT");
});

test("a second refund is refused before any stock or ledger row moves", async () => {
  const pool = lifecyclePool({
    current: order({
      status: "delivered",
      payment_status: "paid",
      inventory_status: "consumed",
    }),
    allocations: [allocation({ state: "consumed" })],
    refunds: [{ exists: 1 }],
  });
  const { service, email } = serviceFor(pool);
  await assert.rejects(
    service.refundOrder(ORDER_ID, { expectedVersion: 3 }, "actor"),
    (error) => error.code === "ORDER_ALREADY_REFUNDED"
  );
  assert.deepEqual(restockSources(pool), []);
  assert.deepEqual(email.queued, []);
  assert.equal(pool.statements.at(-1).sql, "ROLLBACK");
});
