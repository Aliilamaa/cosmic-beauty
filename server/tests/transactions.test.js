import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { errorHandler } from "../middleware/errorHandler.js";
import { createTransactionRoutes } from "../routes/transactionRoutes.js";
import { createTransactionService } from "../services/transactionService.js";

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

const ROW = {
  id: "22222222-2222-4222-8222-222222222222",
  order_id: "11111111-1111-4111-8111-111111111111",
  order_tracking_id_snapshot: "CB-0123456789ABCDEFGHJK",
  order_number: "12",
  type: "payment",
  payment_method: "cash_on_delivery",
  amount_cents: 4500,
  subtotal_cents: 4000,
  delivery_fee_cents: 500,
  currency: "USD",
  source: "admin_cod_remittance",
  external_reference: null,
  related_transaction_id: null,
  actor_user_id: "33333333-3333-4333-8333-333333333333",
  occurred_at: "2026-08-31T10:00:00.000Z",
  created_at: "2026-08-31T10:00:00.000Z",
};

function stubPool(rows = [ROW]) {
  const statements = [];
  let released = false;
  const query = async (sql, values) => {
    statements.push({ sql, values });
    if (sql.includes("count(*)"))
      return { rowCount: 1, rows: [{ count: rows.length }] };
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rowCount: 0, rows: [] };
    return { rowCount: rows.length, rows };
  };
  return {
    statements,
    get released() {
      return released;
    },
    query,
    async connect() {
      return { query, release: () => (released = true) };
    },
  };
}

test("Transaction list returns the ledger with bounded pagination", async () => {
  const pool = stubPool();
  const service = createTransactionService({ pool });
  const result = await service.listTransactions({ page: "1", limit: "10" });
  assert.equal(result.transactions.length, 1);
  assert.deepEqual(result.pagination, { page: 1, limit: 10, total: 1 });
  const transaction = result.transactions[0];
  assert.equal(transaction.amountCents, 4500);
  assert.equal(transaction.subtotalCents, 4000);
  assert.equal(transaction.deliveryFeeCents, 500);
  assert.equal(transaction.currency, "USD");
  assert.equal(transaction.type, "payment");
  assert.equal(
    pool.statements[0].sql,
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
  );
  assert.equal(pool.statements.at(-1).sql, "COMMIT");
  assert.equal(pool.released, true);
  // No Revenue is computed anywhere in this feature.
  assert.equal(result.revenue, undefined);
  assert.equal(result.totals, undefined);
});

test("Transaction filters are allow-listed and fully parameterized", async () => {
  const pool = stubPool();
  const service = createTransactionService({ pool });
  await service.listTransactions({
    q: "CB-0123",
    type: "payment",
    paymentMethod: "cash_on_delivery",
    from: "2026-08-01T00:00:00.000Z",
    to: "2026-08-31T23:59:59.000Z",
    page: "2",
    limit: "50",
  });
  const listing = pool.statements.find(({ sql }) =>
    sql.includes("SELECT * FROM transactions")
  );
  assert.match(listing.sql, /type=\$1/);
  assert.match(listing.sql, /payment_method=\$2/);
  assert.match(listing.sql, /order_tracking_id_snapshot ILIKE \$3/);
  assert.match(listing.sql, /occurred_at>=\$4/);
  assert.match(listing.sql, /occurred_at<=\$5/);
  // No caller-supplied value is ever interpolated into the statement text.
  assert.doesNotMatch(listing.sql, /CB-0123|cash_on_delivery/);

  for (const bad of [
    { unsupported: "x" },
    { page: "0" },
    { limit: "101" },
    { limit: "0" },
    { type: "chargeback" },
    { paymentMethod: "bitcoin" },
    { from: "not-a-date" },
    { from: "2026-09-01", to: "2026-08-01" },
    { q: "x".repeat(41) },
    { q: ["first", "second"] },
    { page: ["1", "2"] },
    { page: "1e2" },
    { limit: " 25 " },
  ]) {
    const callsBefore = pool.statements.length;
    await assert.rejects(
      service.listTransactions(bad),
      (error) => error.status === 400,
      `expected rejection for ${JSON.stringify(bad)}`
    );
    assert.equal(
      pool.statements.length,
      callsBefore,
      "invalid input must not open a snapshot or execute list SQL"
    );
  }
});

test("Transaction list rolls back and releases its snapshot on failure", async () => {
  const statements = [];
  let released = false;
  const pool = {
    async connect() {
      return {
        async query(sql) {
          statements.push(sql);
          if (sql.includes("count(*)")) throw new Error("read failed");
          return { rows: [] };
        },
        release() {
          released = true;
        },
      };
    },
  };
  const service = createTransactionService({ pool });
  await assert.rejects(service.listTransactions(), /read failed/);
  assert.deepEqual(statements, [
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    "SELECT count(*)::integer count FROM transactions ",
    "ROLLBACK",
  ]);
  assert.equal(released, true);
});

test("Transaction detail validates its identifier", async () => {
  const service = createTransactionService({ pool: stubPool() });
  const { transaction } = await service.getTransaction(ROW.id);
  assert.equal(transaction.id, ROW.id);
  await assert.rejects(
    service.getTransaction("not-a-uuid"),
    (error) => error.status === 404
  );
  const empty = createTransactionService({ pool: stubPool([]) });
  await assert.rejects(
    empty.getTransaction(ROW.id),
    (error) => error.status === 404
  );
});

test("Transactions are Admin-only and expose no write routes", async () => {
  const app = express();
  app.use(
    "/api/admin/transactions",
    createTransactionRoutes({
      transactionService: createTransactionService({ pool: stubPool() }),
      authenticateAdmin: (request, _response, next) => {
        if (!request.get("X-Role")) {
          const error = new Error("Authentication required");
          error.name = "AppError";
          error.status = 401;
          error.code = "AUTHENTICATION_REQUIRED";
          error.expose = true;
          return next(error);
        }
        request.adminUser = {
          id: "33333333-3333-4333-8333-333333333333",
          role: request.get("X-Role") || "admin",
        };
        next();
      },
    })
  );
  app.use(errorHandler);
  const server = await listen(app);
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/admin/transactions`;
    assert.equal((await fetch(base)).status, 401);
    // Stricter than Orders: Staff are forbidden from reading the ledger.
    assert.equal(
      (await fetch(base, { headers: { "X-Role": "staff" } })).status,
      403
    );
    assert.equal(
      (await fetch(`${base}/${ROW.id}`, { headers: { "X-Role": "staff" } }))
        .status,
      403
    );
    const list = await fetch(base, { headers: { "X-Role": "admin" } });
    assert.equal(list.status, 200);
    assert.equal(list.headers.get("cache-control"), "no-store");
    assert.equal(
      (await fetch(`${base}/${ROW.id}`, { headers: { "X-Role": "admin" } }))
        .status,
      200
    );
    // The ledger is append-only: no mutation verb is routed at all.
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      const response = await fetch(base, {
        method,
        headers: { "X-Role": "admin" },
      });
      assert.equal(response.status, 404, `${method} must not be routed`);
      const detail = await fetch(`${base}/${ROW.id}`, {
        method,
        headers: { "X-Role": "admin" },
      });
      assert.equal(detail.status, 404, `${method} detail must not be routed`);
    }
  } finally {
    await close(server);
  }
});

test("no Refund execution or Whish transaction path is exposed", () => {
  const service = createTransactionService({ pool: stubPool() });
  // The service surface is read-only; nothing can create or reverse an event.
  assert.deepEqual(Object.keys(service).sort(), [
    "getTransaction",
    "listTransactions",
  ]);
  for (const forbidden of [
    "createTransaction",
    "refund",
    "reverse",
    "update",
    "delete",
    "markPaid",
    "whish",
  ]) {
    assert.equal(service[forbidden], undefined, `${forbidden} must not exist`);
  }
});
