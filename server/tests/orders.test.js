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
    const staffMutation = await fetch(`${base}/order/status`, {
      method: "PATCH",
      headers: { "X-Role": "staff", "Content-Type": "application/json" },
      body: JSON.stringify({ expectedVersion: 1, status: "confirmed" }),
    });
    assert.equal(staffMutation.status, 403);
    const adminMutation = await fetch(`${base}/order/status`, {
      method: "PATCH",
      headers: { "X-Role": "admin", "Content-Type": "application/json" },
      body: JSON.stringify({ expectedVersion: 1, status: "confirmed" }),
    });
    assert.equal(adminMutation.status, 200);
    assert.equal(mutations.length, 1);
    assert.equal(mutations[0].at(-1), "actor");
  } finally {
    await close(server);
  }
});
