import assert from "node:assert/strict";
import test from "node:test";
import {
  checkoutFields,
  parseCheckout,
} from "../services/storefrontCartService.js";
import { createOrderService } from "../services/orderService.js";
import { placementPool } from "./fixtures/placementPool.js";

const key = "11111111-1111-4111-8111-111111111111";
const customer = {
  fullName: "Cosmic Guest",
  phone: "03123456",
  email: "guest@example.test",
  address: "Beirut address 10",
  area: "Beirut",
};
const checkout = () => ({
  items: [{ slug: "simple", quantity: 1, selections: [] }],
  customer: { ...customer },
  deliveryArea: "beirut",
  paymentMethod: "cash_on_delivery",
});
function serviceFor(pool) {
  return createOrderService({
    pool,
    emailDeliveryService: { enqueue: async () => ({}) },
    orderRateLimitService: {
      assertAllowed: async () => {},
      recordAttempt: async () => {},
    },
  });
}
const orderInserts = (pool) =>
  pool.statements.filter(({ sql }) => sql.includes("INSERT INTO orders"));

test("valid Checkout requires no acceptance or policy versions", () => {
  const parsed = parseCheckout(checkout());
  assert.equal(Object.hasOwn(parsed, "acceptedPolicies"), false);
  assert.equal(Object.hasOwn(parsed, "acceptedPolicyVersions"), false);
  assert.deepEqual(
    checkoutFields(parsed.customer, parsed.deliveryArea, parsed.paymentMethod)
      .fieldErrors,
    {}
  );
});

test("Delivery Notes remain absent and unknown checkout keys remain rejected", () => {
  assert.throws(
    () =>
      parseCheckout({
        ...checkout(),
        customer: { ...customer, notes: "Leave at door" },
      }),
    { code: "INVALID_CHECKOUT" }
  );
  for (const field of [
    "acceptedPolicies",
    "acceptedPolicyVersions",
    "unexpected",
  ]) {
    assert.throws(() => parseCheckout({ ...checkout(), [field]: true }), {
      code: "INVALID_CHECKOUT",
    });
  }
});

test("guest COD places without any published policies or consent persistence", async () => {
  const pool = placementPool();
  // Every policy query fails: no published data or availability check is needed.
  const query = pool.query;
  pool.query = (sql, ...args) => {
    assert.doesNotMatch(sql, /content_policies/i);
    return query(sql, ...args);
  };
  const connect = pool.connect;
  pool.connect = async () => {
    const client = await connect();
    const query = client.query;
    client.query = (sql, ...args) => {
      assert.doesNotMatch(sql, /content_policies/i);
      return query(sql, ...args);
    };
    return client;
  };
  const result = await serviceFor(pool).placeOrder(
    checkout(),
    key,
    "127.0.0.1"
  );
  assert.equal(result.order.status, "placed");
  assert.equal(result.order.paymentMethod, "cash_on_delivery");
  assert.equal(result.order.paymentStatus, "pending");
  assert.equal(result.order.totalCents, 2500);
  assert.equal(orderInserts(pool).length, 1);
  assert.doesNotMatch(
    orderInserts(pool)[0].sql,
    /policy_accepted_at|accepted_policy_versions|delivery_notes/
  );
  assert.equal(orderInserts(pool)[0].values.length, 13);
  assert.equal(
    pool.statements
      .filter(({ connection }) => connection === "transaction")
      .at(-1).sql,
    "COMMIT"
  );
});

test("identical COD retries replay once; changed purchase intent still conflicts", async () => {
  const pool = placementPool();
  const service = serviceFor(pool);
  const first = await service.placeOrder(checkout(), key, "127.0.0.1");
  const replay = await service.placeOrder(checkout(), key, "127.0.0.1");
  assert.equal(replay.replayed, true);
  assert.equal(replay.order.trackingId, first.order.trackingId);
  assert.equal(orderInserts(pool).length, 1);
  await assert.rejects(
    service.placeOrder(
      {
        ...checkout(),
        customer: { ...customer, address: "Different address 20" },
      },
      key,
      "127.0.0.1"
    ),
    { code: "IDEMPOTENCY_CONFLICT" }
  );
});

test("failed COD commit rolls back and the same key can retry", async () => {
  const pool = placementPool({ failCommit: true });
  const service = serviceFor(pool);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await assert.rejects(
      service.placeOrder(checkout(), key, "127.0.0.1"),
      /commit failed/
    );
    assert.equal(pool.statements.at(-1).sql, "ROLLBACK");
  }
  assert.equal(orderInserts(pool).length, 2);
});

test("Whish remains reserved without introducing a consent requirement", async () => {
  const pool = placementPool();
  assert.equal(
    parseCheckout({ ...checkout(), paymentMethod: "whish" }).paymentMethod,
    "whish"
  );
  await assert.rejects(
    serviceFor(pool).placeOrder(
      { ...checkout(), paymentMethod: "whish" },
      key,
      "127.0.0.1"
    ),
    { code: "PAYMENT_METHOD_UNAVAILABLE" }
  );
  assert.deepEqual(pool.statements, []);
});
