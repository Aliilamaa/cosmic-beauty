import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { errorHandler } from "../middleware/errorHandler.js";
import { createRevenueRoutes } from "../routes/revenueRoutes.js";
import { createRevenueService } from "../services/revenueService.js";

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

const PERIOD = {
  period_month: "2026-08",
  starts_at: "2026-07-31T21:00:00.000Z",
  ends_at: "2026-08-31T21:00:00.000Z",
};

// PostgreSQL returns bigint and numeric as exact decimal strings, because no
// pg type parser is configured anywhere in the server. The stubs mirror that.
const BREAKDOWN_ROW = {
  payment_method: "cash_on_delivery",
  is_total: 0,
  revenue_cents: "5500",
  amount_received_cents: "6000",
  delivery_fee_cents: "500",
  refund_cents: "0",
  transaction_count: 1,
  order_count: 1,
  entry_count: 1,
};
const TOTAL_ROW = { ...BREAKDOWN_ROW, payment_method: null, is_total: 1 };
const ENTRY_ROW = {
  type: "payment",
  order_id: "11111111-1111-4111-8111-111111111111",
  order_tracking_id_snapshot: "CB-0123456789ABCDEFGHJK",
  order_number: "12",
  occurred_at: "2026-08-14T12:04:11.000Z",
  payment_method: "cash_on_delivery",
  amount_cents: "6000",
  delivery_fee_cents: "500",
  subtotal_cents: "5500",
};

function stubPool({
  period = PERIOD,
  aggregate = [BREAKDOWN_ROW, TOTAL_ROW],
  entries = [ENTRY_ROW],
} = {}) {
  const statements = [];
  let released = false;
  const query = async (sql, values) => {
    statements.push({ sql, values });
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rowCount: 0, rows: [] };
    if (sql.includes("to_char(base")) return { rowCount: 1, rows: [period] };
    if (sql.includes("ROLLUP"))
      return { rowCount: aggregate.length, rows: aggregate };
    return { rowCount: entries.length, rows: entries };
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

const find = (pool, needle) =>
  pool.statements.find(({ sql }) => sql.includes(needle));

test("COD Revenue is the subtotal, never the full amount received", async () => {
  const pool = stubPool();
  const service = createRevenueService({ pool });
  const result = await service.getMonthlyRevenue({ month: "2026-08" });

  // $55 products + $5 delivery = $60 received, and Revenue is $55.
  assert.equal(result.summary.revenueCents, "5500");
  assert.equal(result.summary.amountReceivedCents, "6000");
  assert.equal(result.summary.deliveryFeeCents, "500");
  assert.equal(result.summary.currency, "USD");
  assert.equal(result.summary.transactionCount, 1);
  assert.equal(result.summary.orderCount, 1);
  // The delivery fee is excluded from Revenue but the Transaction's actual
  // amount received is preserved and reported under its own name.
  assert.notEqual(
    result.summary.revenueCents,
    result.summary.amountReceivedCents
  );

  const [entry] = result.entries;
  assert.equal(entry.revenueCents, "5500");
  assert.equal(entry.amountReceivedCents, "6000");
  assert.equal(entry.deliveryFeeCents, "500");

  assert.equal(result.summary.refundCents, "0");
  assert.deepEqual(result.breakdown, [
    {
      paymentMethod: "cash_on_delivery",
      revenueCents: "5500",
      amountReceivedCents: "6000",
      deliveryFeeCents: "500",
      transactionCount: 1,
      orderCount: 1,
    },
  ]);
  // The aggregation basis is the subtotal column, generated from the rule map.
  assert.match(find(pool, "ROLLUP").sql, /THEN subtotal_cents/);
});

test("Revenue entries expose no internal Transaction identifiers", async () => {
  const service = createRevenueService({ pool: stubPool() });
  const { entries } = await service.getMonthlyRevenue({});
  assert.deepEqual(Object.keys(entries[0]).sort(), [
    "amountReceivedCents",
    "deliveryFeeCents",
    "displayOrderNumber",
    "occurredAt",
    "orderId",
    "paymentMethod",
    "revenueCents",
    "trackingId",
    "type",
  ]);
  // type is the one ledger field Revenue must expose: without it a reversal
  // cannot be told apart from the payment it reverses. orderId exists only
  // because the Admin Order detail route needs it; the Transaction UUID,
  // actor, source and audit metadata stay out of Revenue.
  for (const forbidden of [
    "transactionId",
    "id",
    "actorUserId",
    "source",
    "externalReference",
    "relatedTransactionId",
    "createdAt",
  ])
    assert.equal(
      entries[0][forbidden],
      undefined,
      `${forbidden} must not leak`
    );
});

test("the Revenue response exposes exactly its approved fields", async () => {
  const result = await createRevenueService({
    pool: stubPool(),
  }).getMonthlyRevenue({});

  // The whole contract is pinned, not just entries: a field added to any of
  // these by accident would surface internal data on a financial endpoint.
  assert.deepEqual(Object.keys(result).sort(), [
    "breakdown",
    "entries",
    "pagination",
    "period",
    "summary",
  ]);
  assert.deepEqual(Object.keys(result.period).sort(), [
    "endsAt",
    "month",
    "startsAt",
    "timeZone",
  ]);
  assert.deepEqual(Object.keys(result.summary).sort(), [
    "amountReceivedCents",
    "currency",
    "deliveryFeeCents",
    "orderCount",
    "refundCents",
    "revenueCents",
    "transactionCount",
  ]);
  assert.deepEqual(Object.keys(result.breakdown[0]).sort(), [
    "amountReceivedCents",
    "deliveryFeeCents",
    "orderCount",
    "paymentMethod",
    "revenueCents",
    "transactionCount",
  ]);
  assert.deepEqual(Object.keys(result.pagination).sort(), [
    "limit",
    "page",
    "total",
  ]);

  // Nothing anywhere in the payload carries ledger internals, actor identity,
  // provider references, audit data or customer PII.
  const serialized = JSON.stringify(result);
  for (const forbidden of [
    "actorUserId",
    "actor_user_id",
    "source",
    "externalReference",
    "external_reference",
    "relatedTransactionId",
    "related_transaction_id",
    "transactionId",
    "createdAt",
    "created_at",
    "customer",
    "phone",
    "email",
    "address",
    "sku",
    "version",
  ])
    assert.ok(
      !serialized.includes(forbidden),
      `${forbidden} must not appear in a Revenue response`
    );
});

test("the default month is resolved by the database in Asia/Beirut", async () => {
  const pool = stubPool();
  const service = createRevenueService({ pool });
  const result = await service.getMonthlyRevenue({});

  const period = find(pool, "to_char(base");
  // month is passed as NULL and the database falls back to the current Lebanon
  // month; the Node process clock and timezone are never consulted.
  assert.deepEqual(period.values, [null, "Asia/Beirut"]);
  assert.match(
    period.sql,
    /date_trunc\('month', now\(\) AT TIME ZONE \$2::text\)/
  );
  assert.match(period.sql, /AT TIME ZONE \$2::text/);
  // No fixed DST offset is ever assumed.
  assert.doesNotMatch(period.sql, /\+0?2|\+0?3|UTC\+/);
  assert.doesNotMatch(period.sql, /Asia\/Beirut/);

  // The resolved window stays auditable on every response.
  assert.deepEqual(result.period, {
    month: "2026-08",
    timeZone: "Asia/Beirut",
    startsAt: PERIOD.starts_at,
    endsAt: PERIOD.ends_at,
  });
});

test("an explicit month drives a half-open Lebanon-local window", async () => {
  const pool = stubPool();
  const service = createRevenueService({ pool });
  await service.getMonthlyRevenue({ month: "2026-08" });

  const period = find(pool, "to_char(base");
  assert.deepEqual(period.values, ["2026-08", "Asia/Beirut"]);
  assert.match(period.sql, /\+ interval '1 month'/);

  // Half-open: the first instant of the month counts, the first instant of the
  // next month does not.
  for (const needle of ["ROLLUP", "ORDER BY occurred_at DESC"]) {
    const statement = find(pool, needle);
    assert.match(statement.sql, /occurred_at>=\$1 AND occurred_at<\$2/);
    assert.doesNotMatch(statement.sql, /occurred_at<=\$2/);
  }
});

test("only rule-mapped financial events can contribute to Revenue", async () => {
  const pool = stubPool();
  const service = createRevenueService({ pool });
  await service.getMonthlyRevenue({ month: "2026-08" });

  for (const needle of ["ROLLUP", "ORDER BY occurred_at DESC"]) {
    const statement = find(pool, needle);
    assert.match(statement.sql, /\(type=\$3 AND payment_method=\$4\)/);
    // The four rules bind eight consecutive slots after the period bounds:
    // both methods pay in, and both reverse out.
    assert.deepEqual(statement.values.slice(0, 10), [
      PERIOD.starts_at,
      PERIOD.ends_at,
      "payment",
      "cash_on_delivery",
      "payment",
      "whish",
      "refund",
      "cash_on_delivery",
      "refund",
      "whish",
    ]);
    // Every rule value stays a bound parameter: an event qualifies through the
    // predicate, and no rule value is ever interpolated into statement text.
    assert.doesNotMatch(statement.sql, /whish|cash_on_delivery/);
    assert.doesNotMatch(statement.sql, /'(payment|refund)'/);
  }
});

test("a refund reverses Revenue without inflating any gross figure", async () => {
  // One $55 + $5 payment and its full reversal in the same month.
  const total = {
    ...TOTAL_ROW,
    revenue_cents: "0",
    amount_received_cents: "6000",
    delivery_fee_cents: "500",
    refund_cents: "5500",
    transaction_count: 1,
    order_count: 1,
    entry_count: 2,
  };
  const pool = stubPool({
    aggregate: [total],
    entries: [
      { ...ENTRY_ROW, type: "refund" },
      ENTRY_ROW,
    ],
  });
  const result = await createRevenueService({ pool }).getMonthlyRevenue({});

  // Revenue is net, and the composition still adds up to what was received.
  assert.equal(result.summary.revenueCents, "0");
  assert.equal(result.summary.refundCents, "5500");
  assert.equal(result.summary.amountReceivedCents, "6000");
  assert.equal(result.summary.deliveryFeeCents, "500");
  // A reversal is not a Revenue-generating payment and never counts as one.
  assert.equal(result.summary.transactionCount, 1);
  assert.equal(result.summary.orderCount, 1);
  // The ledger keeps both events, and the entries list shows both.
  assert.equal(result.pagination.total, 2);
  const [refund, payment] = result.entries;
  assert.equal(refund.type, "refund");
  assert.equal(refund.revenueCents, "-5500");
  // The reversal's own amounts stay the true, positive amounts of the event.
  assert.equal(refund.amountReceivedCents, "6000");
  assert.equal(payment.type, "payment");
  assert.equal(payment.revenueCents, "5500");

  // Gross money and payment counts are scoped to the paying rules, so a
  // reversal cannot inflate them; only Revenue itself is signed.
  const aggregate = find(pool, "ROLLUP").sql;
  assert.match(aggregate, /THEN -subtotal_cents/);
  assert.match(aggregate, /FILTER \(WHERE/);
});

test("Revenue passes bigint money through without coercion", async () => {
  const huge = "9007199254740993"; // 2^53 + 1: unrepresentable as a JS number
  const pool = stubPool({
    aggregate: [
      { ...TOTAL_ROW, revenue_cents: huge, amount_received_cents: huge },
    ],
    entries: [{ ...ENTRY_ROW, subtotal_cents: huge, amount_cents: huge }],
  });
  const result = await createRevenueService({ pool }).getMonthlyRevenue({});

  assert.equal(result.summary.revenueCents, huge);
  assert.equal(result.summary.amountReceivedCents, huge);
  assert.equal(result.entries[0].revenueCents, huge);
  assert.equal(typeof result.summary.revenueCents, "string");
  // Round-tripping through Number would silently corrupt this value.
  assert.notEqual(String(Number(huge)), huge);
  // Counts are cardinalities, not money, and stay safe integers.
  assert.equal(typeof result.summary.transactionCount, "number");
  assert.equal(typeof result.pagination.total, "number");
});

test("an empty month reports exact zeros and fabricates no breakdown", async () => {
  const service = createRevenueService({
    pool: stubPool({ aggregate: [], entries: [] }),
  });
  const result = await service.getMonthlyRevenue({ month: "2026-02" });

  assert.deepEqual(result.summary, {
    revenueCents: "0",
    amountReceivedCents: "0",
    deliveryFeeCents: "0",
    refundCents: "0",
    transactionCount: 0,
    orderCount: 0,
    currency: "USD",
  });
  // No Whish "$0" line is invented for a method that produced nothing.
  assert.deepEqual(result.breakdown, []);
  assert.deepEqual(result.entries, []);
  assert.deepEqual(result.pagination, { page: 1, limit: 25, total: 0 });
});

test("a NULL aggregate normalizes to an exact zero string", async () => {
  const service = createRevenueService({
    pool: stubPool({
      aggregate: [
        {
          ...TOTAL_ROW,
          revenue_cents: null,
          amount_received_cents: null,
          delivery_fee_cents: null,
          transaction_count: 0,
          order_count: 0,
        },
      ],
      entries: [],
    }),
  });
  const { summary } = await service.getMonthlyRevenue({});
  assert.equal(summary.revenueCents, "0");
  assert.equal(summary.amountReceivedCents, "0");
  assert.equal(summary.deliveryFeeCents, "0");
});

test("Revenue pagination is bounded and derived from one snapshot count", async () => {
  const pool = stubPool();
  const service = createRevenueService({ pool });
  const result = await service.getMonthlyRevenue({ page: "2", limit: "50" });

  assert.deepEqual(result.pagination, { page: 2, limit: 50, total: 1 });
  // The page total reuses the rollup's own count of qualifying events, so no
  // second COUNT query can disagree with the list it paginates. It counts
  // reversals too, which transactionCount deliberately does not.
  assert.equal(
    pool.statements.filter(({ sql }) => sql.includes("ROLLUP")).length,
    1
  );
  const page = find(pool, "ORDER BY occurred_at DESC");
  assert.match(page.sql, /LIMIT \$11 OFFSET \$12/);
  assert.deepEqual(page.values.slice(10), [50, 50]);
});

test("Revenue query parameters are strictly allow-listed", async () => {
  const pool = stubPool();
  const service = createRevenueService({ pool });
  for (const bad of [
    { unsupported: "x" },
    { timeZone: "UTC" },
    { type: "payment" },
    { month: "2026-13" },
    { month: "2026-00" },
    { month: "26-08" },
    { month: "2026-8" },
    { month: "2026-08-01" },
    { month: "not-a-month" },
    { month: "2019-12" },
    { month: "2101-01" },
    { month: ["2026-08", "2026-09"] },
    { page: "0" },
    { page: "-1" },
    { page: "abc" },
    { page: "1e2" },
    { page: ["1", "2"] },
    { limit: "0" },
    { limit: "101" },
    { limit: " 25 " },
    { limit: ["25", "50"] },
  ]) {
    const callsBefore = pool.statements.length;
    await assert.rejects(
      service.getMonthlyRevenue(bad),
      (error) => error.status === 400 && error.code === "INVALID_REVENUE_QUERY",
      `expected rejection for ${JSON.stringify(bad)}`
    );
    assert.equal(
      pool.statements.length,
      callsBefore,
      "invalid input must not open a snapshot or execute Revenue SQL"
    );
  }

  // Boundary values that must be accepted.
  for (const good of [{ limit: "100" }, { limit: "1" }, { month: "2020-01" }])
    await service.getMonthlyRevenue(good);
});

test("Revenue reads one READ ONLY REPEATABLE READ snapshot", async () => {
  const pool = stubPool();
  await createRevenueService({ pool }).getMonthlyRevenue({ month: "2026-08" });

  // Period, summary, breakdown, count and rows all share one snapshot, so a
  // payment committed mid-request cannot desynchronize the totals and the rows.
  assert.equal(
    pool.statements[0].sql,
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
  );
  assert.equal(pool.statements.at(-1).sql, "COMMIT");
  assert.equal(pool.statements.length, 5);
  assert.equal(pool.released, true);
});

test("Revenue rolls back and releases its snapshot on failure", async () => {
  const statements = [];
  let released = false;
  const pool = {
    async connect() {
      return {
        async query(sql) {
          statements.push(sql);
          if (sql.includes("ROLLUP")) throw new Error("read failed");
          if (sql.includes("to_char(base"))
            return { rowCount: 1, rows: [PERIOD] };
          return { rowCount: 0, rows: [] };
        },
        release() {
          released = true;
        },
      };
    },
  };
  await assert.rejects(
    createRevenueService({ pool }).getMonthlyRevenue({}),
    /read failed/
  );
  assert.equal(
    statements[0],
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
  );
  assert.equal(statements.at(-1), "ROLLBACK");
  assert.ok(!statements.includes("COMMIT"));
  assert.equal(released, true);
});

test("Revenue is Admin-only and exposes no write routes", async () => {
  const app = express();
  app.use(
    "/api/admin/revenue",
    createRevenueRoutes({
      revenueService: createRevenueService({ pool: stubPool() }),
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
          role: request.get("X-Role"),
        };
        next();
      },
    })
  );
  app.use(errorHandler);
  const server = await listen(app);
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/admin/revenue`;
    assert.equal((await fetch(base)).status, 401);
    // Revenue is financial analysis, so Staff are forbidden from reading it.
    assert.equal(
      (await fetch(base, { headers: { "X-Role": "staff" } })).status,
      403
    );
    const allowed = await fetch(base, { headers: { "X-Role": "admin" } });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("cache-control"), "no-store");

    // Every rejected shape, not just the unsupported parameter, must stay
    // uncacheable and sanitized: a financial endpoint may not leave a response
    // in a shared cache, and the header is set before the failure occurs.
    for (const query of [
      "unsupported=x",
      "month=2026-13",
      "month=2019-12",
      "month=2026-08&month=2026-09",
      "page=0",
      "limit=101",
      "limit=abc",
    ]) {
      const rejected = await fetch(`${base}?${query}`, {
        headers: { "X-Role": "admin" },
      });
      assert.equal(rejected.status, 400, `${query} must be rejected`);
      assert.equal(
        rejected.headers.get("cache-control"),
        "no-store",
        `${query} must stay uncacheable`
      );
      const body = await rejected.json();
      assert.equal(body.code, "INVALID_REVENUE_QUERY");
      // Sanitized: no SQL, column, table or driver detail reaches the client.
      assert.doesNotMatch(
        JSON.stringify(body),
        /SELECT|FROM|WHERE|transactions|subtotal_cents|amount_cents|occurred_at|ROLLUP|pgmigrations|pg_|postgres|ECONN|stack/i
      );
    }

    // Revenue is derived analysis: nothing about it is writable.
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

test("Revenue exposes no Whish, refund or ledger-mutation surface", () => {
  const service = createRevenueService({ pool: stubPool() });
  assert.deepEqual(Object.keys(service), ["getMonthlyRevenue"]);
  for (const forbidden of [
    "createTransaction",
    "recordRevenue",
    "refund",
    "reverse",
    "update",
    "delete",
    "markPaid",
    "whish",
  ])
    assert.equal(service[forbidden], undefined, `${forbidden} must not exist`);
});
