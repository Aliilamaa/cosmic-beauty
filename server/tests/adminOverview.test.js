import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { errorHandler } from "../middleware/errorHandler.js";
import { createAdminOverviewRoutes } from "../routes/adminOverviewRoutes.js";
import { createAdminOverviewService } from "../services/adminOverviewService.js";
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

const REVENUE = {
  period: { month: "2026-09", timeZone: "Asia/Beirut" },
  summary: { revenueCents: "5500", currency: "USD" },
};

const ORDER = {
  id: "11111111-1111-4111-8111-111111111111",
  trackingId: "CB-0123456789ABCDEFGHJK",
  displayOrderNumber: "012",
  status: "delivered",
  paymentStatus: "pending",
  totalCents: 3000,
  placedAt: "2026-09-01T10:00:00.000Z",
  customer: {
    fullName: "Maya Rose",
    phone: "+96170123456",
    email: "maya@example.com",
    address: "12 Cedar Street",
    area: "Beirut",
    notes: "leave at door",
  },
};

const STOCK_ITEM = {
  sellableId: "22222222-2222-4222-8222-222222222222",
  productId: "33333333-3333-4333-8333-333333333333",
  productName: "Moon Serum",
  sku: "MOON-1",
  availableQuantity: 2,
  effectiveLowStockThreshold: 5,
  inventoryVersion: 7,
  onHandQuantity: 2,
  reservedQuantity: 0,
};

function services(overrides = {}) {
  return {
    revenueService: {
      getMonthlyRevenue: async () => REVENUE,
      ...overrides.revenueService,
    },
    orderService: {
      getOverviewCounts: async () => ({
        orders: {
          needsConfirmation: 3,
          confirmed: 2,
          outForDelivery: 1,
          placedToday: 4,
          deliveredThisMonth: 12,
        },
        pendingCod: { orderCount: 4, amountCents: "24000" },
      }),
      listOrders: async () => ({
        orders: [ORDER],
        pagination: { page: 1, limit: 5, total: 32 },
      }),
      ...overrides.orderService,
    },
    inventoryService: {
      listInventory: async ({ stockState }) => ({
        inventory: stockState === "low_stock" ? [STOCK_ITEM] : [],
        pagination: { total: stockState === "low_stock" ? 6 : 2 },
      }),
      ...overrides.inventoryService,
    },
  };
}

const overviewFor = (role, overrides) =>
  createAdminOverviewService(services(overrides)).getOverview(role);

test("Admin receives every allowed Overview section", async () => {
  const overview = await overviewFor("admin");

  assert.equal(overview.role, "admin");
  assert.deepEqual(overview.revenue, {
    month: "2026-09",
    timeZone: "Asia/Beirut",
    revenueCents: "5500",
    currency: "USD",
  });
  assert.deepEqual(overview.orders, {
    needsConfirmation: 3,
    confirmed: 2,
    outForDelivery: 1,
    placedToday: 4,
    deliveredThisMonth: 12,
  });
  assert.deepEqual(overview.pendingCod, {
    orderCount: 4,
    amountCents: "24000",
  });
  assert.equal(overview.inventory.lowStockCount, 6);
  assert.equal(overview.inventory.outOfStockCount, 2);
  assert.deepEqual(overview.unavailable, []);
  assert.equal(overview.capabilities.revenue, true);
  assert.equal(overview.capabilities.users, true);
});

test("Staff receive no Revenue and no financial aggregate on the wire", async () => {
  const overview = await overviewFor("staff");
  const wire = JSON.parse(JSON.stringify(overview));

  // Omitted from the contract, not sent as null and hidden in React.
  assert.ok(!("revenue" in wire), "revenue key must not exist for Staff");
  assert.ok(
    !("amountCents" in wire.pendingCod),
    "pending COD amount must not exist for Staff"
  );
  assert.equal(wire.pendingCod.orderCount, 4);
  assert.equal(wire.capabilities.revenue, false);
  assert.equal(wire.capabilities.users, false);

  // Nothing anywhere in the payload carries a restricted financial figure.
  const serialized = JSON.stringify(wire);
  assert.ok(!serialized.includes("revenueCents"));
  assert.ok(!serialized.includes("24000"));
  // Staff keep the operational sections they already have access to.
  assert.equal(wire.orders.needsConfirmation, 3);
  assert.equal(wire.recentOrders.length, 1);
  assert.equal(wire.inventory.lowStockCount, 6);
});

test("Overview delegates Revenue rather than recomputing it", async () => {
  const calls = [];
  const overview = await overviewFor("admin", {
    revenueService: {
      getMonthlyRevenue: async (query) => {
        calls.push(query);
        return REVENUE;
      },
    },
  });
  // The authoritative service is asked for the current Asia/Beirut month with
  // no overrides, so the COD subtotal rule and bigint handling are inherited.
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {});
  assert.equal(overview.revenue.revenueCents, "5500");
  assert.equal(overview.revenue.timeZone, "Asia/Beirut");
});

test("Overview never routes money through Number", async () => {
  const huge = "9007199254740993";
  const overview = await overviewFor("admin", {
    revenueService: {
      getMonthlyRevenue: async () => ({
        period: REVENUE.period,
        summary: { revenueCents: huge, currency: "USD" },
      }),
    },
    orderService: {
      getOverviewCounts: async () => ({
        orders: {
          needsConfirmation: 0,
          confirmed: 0,
          outForDelivery: 0,
          placedToday: 0,
          deliveredThisMonth: 0,
        },
        pendingCod: { orderCount: 1, amountCents: huge },
      }),
    },
  });
  assert.equal(overview.revenue.revenueCents, huge);
  assert.equal(overview.pendingCod.amountCents, huge);
  assert.equal(typeof overview.pendingCod.amountCents, "string");
  // A Number round trip would have corrupted both.
  assert.notEqual(String(Number(huge)), huge);
});

test("Recent Orders stay bounded and drop customer contact details", async () => {
  const overview = await overviewFor("admin");
  const [entry] = overview.recentOrders;

  assert.deepEqual(Object.keys(entry).sort(), [
    "customerName",
    "displayOrderNumber",
    "id",
    "paymentStatus",
    "placedAt",
    "status",
    "totalCents",
    "trackingId",
  ]);
  assert.equal(entry.customerName, "Maya Rose");
  // Narrower than the Orders page: no phone, email, address or notes.
  const serialized = JSON.stringify(overview);
  for (const secret of [
    "+96170123456",
    "maya@example.com",
    "12 Cedar Street",
    "leave at door",
  ])
    assert.ok(!serialized.includes(secret), `${secret} must not leak`);
});

test("Overview asks Inventory for the authoritative stock states", async () => {
  const asked = [];
  await overviewFor("admin", {
    inventoryService: {
      listInventory: async (filters) => {
        asked.push(filters);
        return { inventory: [], pagination: { total: 0 } };
      },
    },
  });
  // Reuses the Inventory page's own definitions rather than restating them,
  // which is also why Custom Sets stay excluded from these counts.
  assert.deepEqual(asked.map((filters) => filters.stockState).sort(), [
    "low_stock",
    "sold_out",
  ]);
  // Stated literally rather than imported from the service: the requested page
  // size is observable product behaviour, so a deliberate change to it should
  // require a conscious test update instead of moving in lockstep.
  assert.deepEqual(
    Object.fromEntries(
      asked.map((filters) => [filters.stockState, filters.pageSize])
    ),
    { low_stock: 8, sold_out: 1 }
  );
});

test("A failing data source degrades its own widget only", async () => {
  const overview = await overviewFor("admin", {
    revenueService: {
      getMonthlyRevenue: async () => {
        throw new Error("revenue snapshot exploded: connection refused");
      },
    },
  });

  assert.deepEqual(overview.unavailable, ["revenue"]);
  assert.equal(overview.revenue, null);
  // Everything else still works.
  assert.equal(overview.orders.needsConfirmation, 3);
  assert.equal(overview.recentOrders.length, 1);
  assert.equal(overview.inventory.lowStockCount, 6);
  // The internal error text never reaches the client.
  const serialized = JSON.stringify(overview);
  assert.ok(!serialized.includes("connection refused"));
  assert.ok(!serialized.includes("exploded"));
});

test("An empty store reports zeros rather than failing", async () => {
  const overview = await overviewFor("admin", {
    orderService: {
      getOverviewCounts: async () => ({
        orders: {
          needsConfirmation: 0,
          confirmed: 0,
          outForDelivery: 0,
          placedToday: 0,
          deliveredThisMonth: 0,
        },
        pendingCod: { orderCount: 0, amountCents: "0" },
      }),
      listOrders: async () => ({
        orders: [],
        pagination: { page: 1, limit: 5, total: 0 },
      }),
    },
    inventoryService: {
      listInventory: async () => ({
        inventory: [],
        pagination: { total: 0 },
      }),
    },
  });
  assert.deepEqual(overview.recentOrders, []);
  assert.deepEqual(overview.inventory.lowStock, []);
  assert.equal(overview.inventory.outOfStockCount, 0);
  assert.equal(overview.pendingCod.amountCents, "0");
  assert.deepEqual(overview.unavailable, []);
});

test("Order overview counts use one query and the Mark Paid predicate", async () => {
  const queries = [];
  const pool = {
    async query(sql, values) {
      queries.push({ sql, values });
      return {
        rows: [
          {
            needs_confirmation: 3,
            confirmed: 2,
            out_for_delivery: 1,
            placed_today: 4,
            delivered_this_month: 12,
            pending_cod_count: 4,
            pending_cod_amount_cents: "24000",
          },
        ],
      };
    },
  };
  const service = createOrderService({
    pool,
    emailDeliveryService: null,
    orderRateLimitService: null,
  });
  const counts = await service.getOverviewCounts();

  // A single grouped aggregate, never one query per status.
  assert.equal(queries.length, 1);
  const { sql, values } = queries[0];
  assert.deepEqual(values, ["Asia/Beirut"]);
  // Pending COD is exactly Mark Paid eligibility.
  assert.match(sql, /payment_method='cash_on_delivery'/);
  assert.match(sql, /payment_status='pending'/);
  assert.match(sql, /status='delivered'/);
  // Day and month boundaries are Lebanon-local, never UTC.
  assert.match(sql, /date_trunc\('day', now\(\) AT TIME ZONE \$1::text\)/);
  assert.match(sql, /date_trunc\('month', now\(\) AT TIME ZONE \$1::text\)/);
  // The aggregate is summed as numeric and returned as an exact string.
  assert.match(sql, /::numeric::text/);
  assert.equal(counts.pendingCod.amountCents, "24000");
  assert.equal(counts.orders.needsConfirmation, 3);
});

test("Overview is Admin and Staff readable, and never anonymous", async () => {
  const app = express();
  app.use(
    "/api/admin/overview",
    createAdminOverviewRoutes({
      adminOverviewService: createAdminOverviewService(services()),
      authenticateAdmin: (request, _response, next) => {
        if (!request.get("X-Role")) {
          const error = new Error("Authentication required");
          error.name = "AppError";
          error.status = 401;
          error.code = "AUTHENTICATION_REQUIRED";
          error.expose = true;
          return next(error);
        }
        request.adminUser = { id: "actor", role: request.get("X-Role") };
        next();
      },
    })
  );
  app.use(errorHandler);
  const server = await listen(app);
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/admin/overview`;
    assert.equal((await fetch(base)).status, 401);

    const admin = await fetch(base, { headers: { "X-Role": "admin" } });
    assert.equal(admin.status, 200);
    assert.equal(admin.headers.get("cache-control"), "no-store");
    const adminBody = await admin.json();
    assert.equal(adminBody.revenue.revenueCents, "5500");

    // Staff are allowed on the route, but the payload itself is projected.
    const staff = await fetch(base, { headers: { "X-Role": "staff" } });
    assert.equal(staff.status, 200);
    const staffText = await staff.text();
    assert.ok(!staffText.includes("revenueCents"));
    assert.ok(!staffText.includes("24000"));
    assert.ok(!JSON.parse(staffText).revenue);

    // The dashboard is read-only and takes no parameters.
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      const response = await fetch(base, {
        method,
        headers: { "X-Role": "admin" },
      });
      assert.equal(response.status, 404, `${method} must not be routed`);
    }
  } finally {
    await close(server);
  }
});
