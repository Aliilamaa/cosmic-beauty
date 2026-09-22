import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test, { after, before } from "node:test";
import { config as loadEnvironment } from "dotenv";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { createCatalogProductService } from "../services/catalogProductService.js";
import { createInventoryService } from "../services/inventoryService.js";
import { createOrderService } from "../services/orderService.js";
import { createRevenueService } from "../services/revenueService.js";
import { createEmailDeliveryService } from "../services/emailDeliveryService.js";
import { createEmailPayloadCrypto } from "../utils/emailPayloadCrypto.js";

loadEnvironment({
  path: fileURLToPath(new URL("../.env.test", import.meta.url)),
  quiet: true,
});

const REQUIRED_DATABASE = "cosmic_beauty_test";
const REQUIRED_ROLE = "cosmic_beauty_app";
if (
  process.env.NODE_ENV !== "test" ||
  process.env.TEST_DB_NAME !== REQUIRED_DATABASE ||
  process.env.TEST_DB_USER !== REQUIRED_ROLE ||
  process.env.CONFIRM_DISPOSABLE_DATABASE !== REQUIRED_DATABASE
)
  throw new Error("Disposable Revenue database safety identity is invalid");

const databaseUrl = {
  host: process.env.TEST_DB_HOST,
  port: Number(process.env.TEST_DB_PORT),
  database: process.env.TEST_DB_NAME,
  user: process.env.TEST_DB_USER,
  password: process.env.TEST_DB_PASSWORD,
};
const migrationsDirectory = fileURLToPath(
  new URL("../db/migrations", import.meta.url)
);
const pool = new pg.Pool(databaseUrl);
const revenueService = createRevenueService({ pool });

// Transactions are immutable and their migration refuses to roll back while
// history exists, so committed fixtures cannot be deleted by any sanctioned
// means. Rebuilding the schema of this explicitly disposable database is the
// approved teardown; it never runs against a real database.
async function resetDisposableSchema() {
  if (
    process.env.TEST_DB_NAME !== REQUIRED_DATABASE ||
    process.env.CONFIRM_DISPOSABLE_DATABASE !== REQUIRED_DATABASE
  )
    throw new Error("Refusing to reset a non-disposable database");
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate("up");
}

after(async () => {
  // Revenue fixtures commit real financial history, so this file hands the
  // next suite the same clean schema it was given.
  await resetDisposableSchema();
  await pool.end();
});

async function migrate(direction, count) {
  await runner({
    databaseUrl,
    dir: migrationsDirectory,
    migrationsTable: "pgmigrations",
    direction,
    count,
    checkOrder: true,
    verbose: false,
  });
}

const marker = `rev-${randomUUID().slice(0, 8)}`;
const actorId = "00000000-0000-4000-8000-000000000f06";
const categoryId = randomUUID();
const brandId = randomUUID();
const context = {};

const customer = {
  fullName: "Revenue Guest",
  phone: "70123456",
  email: `${marker}@example.test`,
  address: "Main Street 12",
  area: "Beirut",
  notes: "",
};

const orderService = createOrderService({
  clientUrl: "https://shop.example.test",
  pool,
  emailDeliveryService: createEmailDeliveryService({
    pool,
    emailProvider: { send: async () => ({ providerMessageId: "unused" }) },
    payloadCrypto: createEmailPayloadCrypto(
      Buffer.alloc(32, 31).toString("base64")
    ),
  }),
  orderRateLimitService: {
    assertAllowed: async () => {},
    recordAttempt: async () => {},
  },
});

const orderIdFor = async (trackingId) =>
  (await pool.query("SELECT id FROM orders WHERE tracking_id=$1", [trackingId]))
    .rows[0].id;

const place = (quantity = 2) =>
  orderService.placeOrder(
    {
      items: [{ slug: context.product.slug, quantity, selections: [] }],
      customer,
      deliveryArea: "beirut",
      paymentMethod: "cash_on_delivery",
    },
    randomUUID(),
    "127.0.0.1"
  );

async function advance(orderId, statuses) {
  let version = (
    await pool.query("SELECT version FROM orders WHERE id=$1", [orderId])
  ).rows[0].version;
  for (const status of statuses) {
    const result = await orderService.updateStatus(
      orderId,
      { expectedVersion: version, status },
      actorId
    );
    version = result.order.version;
  }
  return version;
}

// Places an Order and drives it all the way to a real COD payment through the
// authoritative service, which is the only thing that may write a Transaction.
async function placeAndPay() {
  const placed = await place();
  const orderId = await orderIdFor(placed.order.trackingId);
  const version = await advance(orderId, [
    "confirmed",
    "out_for_delivery",
    "delivered",
  ]);
  await orderService.updatePayment(
    orderId,
    { expectedVersion: version, status: "paid" },
    actorId
  );
  return { orderId, trackingId: placed.order.trackingId };
}

// Inserts a payment at a chosen instant. INSERT is the only ledger write the
// immutability trigger permits, so historical months can be exercised without
// rewriting a single existing financial record.
async function insertPaymentAt(occurredAt, subtotalCents, deliveryFeeCents) {
  const placed = await place(1);
  const orderId = await orderIdFor(placed.order.trackingId);
  const amountCents = (
    BigInt(subtotalCents) + BigInt(deliveryFeeCents)
  ).toString();
  await pool.query(
    `INSERT INTO transactions
      (id,order_id,order_tracking_id_snapshot,type,payment_method,
       amount_cents,subtotal_cents,delivery_fee_cents,currency,source,occurred_at)
     VALUES($1,$2,$3,'payment','cash_on_delivery',$4,$5,$6,'USD','revenue_fixture',$7)`,
    [
      randomUUID(),
      orderId,
      placed.order.trackingId,
      amountCents,
      subtotalCents,
      deliveryFeeCents,
      occurredAt,
    ]
  );
  return { orderId, trackingId: placed.order.trackingId };
}

const monthOfTransaction = async (orderId) =>
  (
    await pool.query(
      `SELECT to_char(occurred_at AT TIME ZONE 'Asia/Beirut','YYYY-MM') AS period_month
         FROM transactions WHERE order_id=$1`,
      [orderId]
    )
  ).rows[0].period_month;

const orderMoney = async (orderId) =>
  (
    await pool.query(
      "SELECT subtotal_cents,delivery_fee_cents,total_cents FROM orders WHERE id=$1",
      [orderId]
    )
  ).rows[0];

before(async () => {
  await migrate("up");
  await resetDisposableSchema();

  await pool.query(
    `INSERT INTO admin_users(id,name,username,email,role)
     VALUES($1,'Revenue Gate 1 Fixture','revenue-gate1-fixture',
            'revenue-gate1-fixture@example.test','admin')
     ON CONFLICT(id) DO NOTHING`,
    [actorId]
  );
  await pool.query(
    `INSERT INTO catalog_categories
      (id,name,parent_id,display_order,created_by_user_id,updated_by_user_id)
     VALUES($1,$2,NULL,95,$3,$3)`,
    [categoryId, `Revenue ${marker}`, actorId]
  );
  await pool.query(
    `INSERT INTO catalog_brands(id,name,created_by_user_id,updated_by_user_id)
     VALUES($1,$2,$3,$3)`,
    [brandId, `Revenue Brand ${marker}`, actorId]
  );
  await pool.query(
    `INSERT INTO store_details
      (id,support_email,business_phone,instagram_url,order_notification_email,
       beirut_delivery_fee_cents,outside_beirut_delivery_fee_cents,updated_by)
     VALUES(1,'public@example.test','+9611000000','https://instagram.com/cosmicrevenue',
            'private@example.test',500,800,$1)
     ON CONFLICT(id) DO UPDATE SET beirut_delivery_fee_cents=500,
       outside_beirut_delivery_fee_cents=800,updated_by=EXCLUDED.updated_by`,
    [actorId]
  );

  const productService = createCatalogProductService({ pool });
  const inventoryService = createInventoryService({ pool });
  let product = await productService.createProduct(
    {
      name: `Revenue Product ${marker}`,
      brandId,
      categoryId,
      description: "Revenue fixture product.",
      basePriceCents: 3000,
      simpleSalePriceCents: 2750,
      sellableMode: "simple",
      setType: "none",
      simpleSku: `REV-${marker}`.toUpperCase(),
    },
    actorId
  );
  await pool.query(
    `INSERT INTO product_images
      (id,product_id,main_storage_key,thumbnail_storage_key,media_type,
       main_width,main_height,main_byte_size,thumbnail_width,thumbnail_height,
       thumbnail_byte_size,alt_text,display_order,created_by_user_id,updated_by_user_id)
     VALUES($1,$2,$3,$4,'image/webp',800,800,100,320,320,50,$5,0,$6,$6)`,
    [
      randomUUID(),
      product.id,
      `${product.id}/main.webp`,
      `${product.id}/thumbnail.webp`,
      "Revenue image",
      actorId,
    ]
  );
  product = await productService.transitionProduct(
    product.id,
    "activate",
    product.version,
    actorId
  );
  await inventoryService.adjustInventory(
    product.id,
    {
      requestId: randomUUID(),
      quantityChange: 400,
      reason: "new_stock_received",
    },
    actorId
  );
  context.product = await productService.getProduct(product.id);
});

// Head-agnostic: the head is whatever is on disk, so a new migration never
// requires editing this suite.
async function migrationFileCount() {
  return (await readdir(migrationsDirectory, { withFileTypes: true })).filter(
    (entry) => entry.isFile() && /^\d+_[a-z0-9_]+[.]js$/i.test(entry.name)
  ).length;
}

test("Revenue is derived analysis and adds no table or migration", async () => {
  assert.equal(
    (await pool.query("SELECT count(*)::integer count FROM pgmigrations"))
      .rows[0].count,
    await migrationFileCount(),
    "Revenue must not introduce a migration of its own"
  );
  // Revenue stores nothing: no ledger, no monthly totals, no cache.
  for (const relation of [
    "revenue",
    "revenues",
    "revenue_entries",
    "revenue_monthly_totals",
    "monthly_revenue",
    "revenue_cache",
  ])
    assert.equal(
      (await pool.query("SELECT to_regclass($1) value", [relation])).rows[0]
        .value,
      null,
      `${relation} must not exist`
    );
});

test("Revenue stays zero until COD Mark Paid, then equals the subtotal", async () => {
  const currentMonth = (
    await pool.query(
      "SELECT to_char(now() AT TIME ZONE 'Asia/Beirut','YYYY-MM') AS period_month"
    )
  ).rows[0].period_month;
  const before = await revenueService.getMonthlyRevenue({
    month: currentMonth,
  });

  // Placed is a purchase record, not a financial event.
  const placed = await place();
  const orderId = await orderIdFor(placed.order.trackingId);
  const afterPlaced = await revenueService.getMonthlyRevenue({
    month: currentMonth,
  });
  assert.equal(afterPlaced.summary.revenueCents, before.summary.revenueCents);
  assert.equal(
    afterPlaced.summary.transactionCount,
    before.summary.transactionCount
  );

  // Neither is Confirmed, nor Out for delivery, nor Delivered while Pending.
  for (const status of ["confirmed", "out_for_delivery", "delivered"]) {
    await advance(orderId, [status]);
    const during = await revenueService.getMonthlyRevenue({
      month: currentMonth,
    });
    assert.equal(
      during.summary.revenueCents,
      before.summary.revenueCents,
      `${status} must contribute no Revenue`
    );
  }
  const pending = (
    await pool.query("SELECT payment_status FROM orders WHERE id=$1", [orderId])
  ).rows[0].payment_status;
  assert.equal(pending, "pending");

  // Mark Paid is the financial event that creates Revenue.
  const version = (
    await pool.query("SELECT version FROM orders WHERE id=$1", [orderId])
  ).rows[0].version;
  await orderService.updatePayment(
    orderId,
    { expectedVersion: version, status: "paid" },
    actorId
  );

  const money = await orderMoney(orderId);
  const after = await revenueService.getMonthlyRevenue({ month: currentMonth });
  assert.equal(
    BigInt(after.summary.revenueCents) - BigInt(before.summary.revenueCents),
    BigInt(money.subtotal_cents),
    "Revenue grows by the products subtotal only"
  );
  assert.equal(
    BigInt(after.summary.amountReceivedCents) -
      BigInt(before.summary.amountReceivedCents),
    BigInt(money.total_cents),
    "the full amount received is still reported"
  );
  assert.equal(
    BigInt(after.summary.deliveryFeeCents) -
      BigInt(before.summary.deliveryFeeCents),
    BigInt(money.delivery_fee_cents)
  );
  assert.ok(
    BigInt(money.delivery_fee_cents) > 0n,
    "the fixture must actually carry a delivery fee"
  );
  assert.equal(
    after.summary.transactionCount,
    before.summary.transactionCount + 1
  );
  assert.equal(after.summary.currency, "USD");

  // The Transaction itself is untouched and still records the full amount.
  const ledger = (
    await pool.query("SELECT * FROM transactions WHERE order_id=$1", [orderId])
  ).rows[0];
  assert.equal(BigInt(ledger.amount_cents), BigInt(money.total_cents));
  assert.equal(BigInt(ledger.subtotal_cents), BigInt(money.subtotal_cents));

  // The contributing entry separates what was received from what is Revenue.
  const entry = after.entries.find(
    (row) => row.trackingId === placed.order.trackingId
  );
  assert.ok(entry, "the payment must appear in the drilldown");
  assert.equal(entry.revenueCents, String(money.subtotal_cents));
  assert.equal(entry.amountReceivedCents, String(money.total_cents));
  assert.equal(entry.deliveryFeeCents, String(money.delivery_fee_cents));
  assert.equal(entry.orderId, orderId);
  assert.equal(entry.paymentMethod, "cash_on_delivery");
  assert.equal(entry.transactionId, undefined);
});

test("denied Orders and concurrent Mark Paid never inflate Revenue", async () => {
  const currentMonth = (
    await pool.query(
      "SELECT to_char(now() AT TIME ZONE 'Asia/Beirut','YYYY-MM') AS period_month"
    )
  ).rows[0].period_month;

  // A denied Order restores inventory and produces no financial event.
  const before = await revenueService.getMonthlyRevenue({
    month: currentMonth,
  });
  const denied = await place();
  const deniedId = await orderIdFor(denied.order.trackingId);
  const deniedVersion = (
    await pool.query("SELECT version FROM orders WHERE id=$1", [deniedId])
  ).rows[0].version;
  await orderService.updateStatus(
    deniedId,
    { expectedVersion: deniedVersion, status: "denied" },
    actorId
  );
  const afterDenied = await revenueService.getMonthlyRevenue({
    month: currentMonth,
  });
  assert.equal(afterDenied.summary.revenueCents, before.summary.revenueCents);

  // Two concurrent Mark Paid requests: one Transaction, one contribution.
  const raced = await place();
  const racedId = await orderIdFor(raced.order.trackingId);
  const racedVersion = await advance(racedId, [
    "confirmed",
    "out_for_delivery",
    "delivered",
  ]);
  const outcomes = await Promise.allSettled([
    orderService.updatePayment(
      racedId,
      { expectedVersion: racedVersion, status: "paid" },
      actorId
    ),
    orderService.updatePayment(
      racedId,
      { expectedVersion: racedVersion, status: "paid" },
      actorId
    ),
  ]);
  assert.equal(
    outcomes.filter((outcome) => outcome.status === "fulfilled").length,
    1
  );
  const money = await orderMoney(racedId);
  const afterRace = await revenueService.getMonthlyRevenue({
    month: currentMonth,
  });
  assert.equal(
    BigInt(afterRace.summary.revenueCents) -
      BigInt(afterDenied.summary.revenueCents),
    BigInt(money.subtotal_cents),
    "a raced Mark Paid contributes exactly once"
  );
  assert.equal(
    afterRace.summary.transactionCount,
    afterDenied.summary.transactionCount + 1
  );

  // A retry after success is rejected and changes nothing.
  await assert.rejects(
    orderService.updatePayment(
      racedId,
      { expectedVersion: racedVersion + 1, status: "paid" },
      actorId
    ),
    (error) => error.code === "INVALID_PAYMENT_TRANSITION"
  );
  const afterRetry = await revenueService.getMonthlyRevenue({
    month: currentMonth,
  });
  assert.equal(afterRetry.summary.revenueCents, afterRace.summary.revenueCents);
});

test("multiple paid Orders aggregate and the breakdown stays truthful", async () => {
  const first = await placeAndPay();
  const month = await monthOfTransaction(first.orderId);
  const before = await revenueService.getMonthlyRevenue({ month });
  const second = await placeAndPay();
  const third = await placeAndPay();

  const after = await revenueService.getMonthlyRevenue({ month });
  const added =
    BigInt((await orderMoney(second.orderId)).subtotal_cents) +
    BigInt((await orderMoney(third.orderId)).subtotal_cents);
  assert.equal(
    BigInt(after.summary.revenueCents) - BigInt(before.summary.revenueCents),
    added
  );
  assert.equal(
    after.summary.transactionCount,
    before.summary.transactionCount + 2
  );
  // Every Order pays at most once, so Orders and Transactions track together.
  assert.equal(after.summary.orderCount, after.summary.transactionCount);

  // Only Cash on Delivery has real rows, and nothing else is invented.
  assert.equal(after.breakdown.length, 1);
  assert.equal(after.breakdown[0].paymentMethod, "cash_on_delivery");
  assert.equal(after.breakdown[0].revenueCents, after.summary.revenueCents);
  assert.ok(
    !after.breakdown.some((row) => row.paymentMethod === "whish"),
    "no Whish line may be fabricated"
  );
  // These Orders were only ever paid, so only payment rows exist to count:
  // nothing reverses a payment unless a refund was actually performed.
  const kinds = await pool.query(
    "SELECT DISTINCT type,payment_method FROM transactions"
  );
  assert.deepEqual(
    kinds.rows,
    [{ type: "payment", payment_method: "cash_on_delivery" }],
    "no Whish Transaction may exist, and no refund may appear unbidden"
  );
});

test("a refund reverses Revenue and leaves both events in the ledger", async () => {
  const month = (
    await pool.query(
      "SELECT to_char(now() AT TIME ZONE 'Asia/Beirut','YYYY-MM') AS period_month"
    )
  ).rows[0].period_month;
  const before = await revenueService.getMonthlyRevenue({ month });
  const { orderId } = await placeAndPay();
  const paid = await revenueService.getMonthlyRevenue({ month });
  const money = await orderMoney(orderId);

  const version = (
    await pool.query("SELECT version FROM orders WHERE id=$1", [orderId])
  ).rows[0].version;
  await orderService.refundOrder(orderId, { expectedVersion: version }, actorId);
  const after = await revenueService.getMonthlyRevenue({ month });

  // Revenue returns to exactly where it started: the reversal removes the
  // subtotal the payment added, and nothing more.
  assert.equal(after.summary.revenueCents, before.summary.revenueCents);
  assert.equal(
    BigInt(after.summary.refundCents) - BigInt(before.summary.refundCents),
    BigInt(money.subtotal_cents)
  );
  // Gross figures and payment counts are untouched by a reversal: the money
  // really was received, and one payment really did earn Revenue.
  assert.equal(
    after.summary.amountReceivedCents,
    paid.summary.amountReceivedCents
  );
  assert.equal(after.summary.deliveryFeeCents, paid.summary.deliveryFeeCents);
  assert.equal(after.summary.transactionCount, paid.summary.transactionCount);
  assert.equal(after.summary.orderCount, paid.summary.orderCount);

  // The ledger keeps both events, the refund naming the payment it reverses.
  const rows = await pool.query(
    "SELECT id,type,amount_cents,subtotal_cents,related_transaction_id FROM transactions WHERE order_id=$1 ORDER BY type",
    [orderId]
  );
  assert.deepEqual(
    rows.rows.map((row) => row.type),
    ["payment", "refund"]
  );
  const [original, reversal] = rows.rows;
  assert.equal(reversal.amount_cents, original.amount_cents);
  assert.equal(reversal.subtotal_cents, original.subtotal_cents);
  assert.equal(
    reversal.related_transaction_id,
    original.id,
    "a refund must name the payment it reverses"
  );

  // And the Order is settled as refunded on both axes.
  const order = (
    await pool.query("SELECT status,payment_status FROM orders WHERE id=$1", [
      orderId,
    ])
  ).rows[0];
  assert.deepEqual(order, { status: "refunded", payment_status: "refunded" });

  // A second refund is impossible, at the service and at the index beneath it.
  const settled = (
    await pool.query("SELECT version FROM orders WHERE id=$1", [orderId])
  ).rows[0].version;
  await assert.rejects(
    orderService.refundOrder(orderId, { expectedVersion: settled }, actorId),
    (error) => error.code === "INVALID_REFUND_TRANSITION"
  );
});

test("every Revenue read is one coherent snapshot while payments commit", async () => {
  const month = (
    await pool.query(
      "SELECT to_char(now() AT TIME ZONE 'Asia/Beirut','YYYY-MM') AS period_month"
    )
  ).rows[0].period_month;

  // Each request opens its OWN snapshot, so different reads may legitimately
  // observe different payment counts. The guarantee under test is that any one
  // response is internally coherent -- never half-old and half-new.
  const sum = (rows, field) =>
    rows.reduce((total, row) => total + BigInt(row[field]), 0n);

  function assertCoherent(result, label) {
    const { summary, breakdown, entries, pagination } = result;
    // Entries list every qualifying event, payments and reversals alike, while
    // the counts below deliberately describe payments only.
    const payments = entries.filter((entry) => entry.type === "payment");
    const refunds = entries.filter((entry) => entry.type === "refund");
    // The fixture is far below the page limit, so one response holds its whole
    // snapshot and can be reconciled against itself exactly.
    assert.ok(
      pagination.total < Number(pagination.limit),
      `${label}: fixture must fit one page`
    );
    assert.equal(entries.length, pagination.total, label);
    assert.equal(summary.transactionCount, payments.length, label);
    // One payment per Order is a database guarantee, so these must agree.
    assert.equal(summary.orderCount, summary.transactionCount, label);
    assert.equal(
      new Set(payments.map((entry) => entry.trackingId)).size,
      payments.length,
      `${label}: no payment may appear twice`
    );

    // Exact string-safe money arithmetic, never floating point. Revenue is the
    // one signed total, so every entry reconciles to it directly.
    assert.equal(
      sum(entries, "revenueCents"),
      BigInt(summary.revenueCents),
      `${label}: entries must reconcile to Revenue`
    );
    // Gross figures describe money actually taken in, so they reconcile
    // against the payments alone: a reversal must never inflate them.
    assert.equal(
      sum(payments, "amountReceivedCents"),
      BigInt(summary.amountReceivedCents),
      label
    );
    assert.equal(
      sum(payments, "deliveryFeeCents"),
      BigInt(summary.deliveryFeeCents),
      label
    );
    // The refunded magnitude is reported positive; the entries carry it as the
    // negative contribution it makes to Revenue.
    assert.equal(
      sum(refunds, "revenueCents"),
      -BigInt(summary.refundCents),
      `${label}: reversals must reconcile to the refunded total`
    );

    // The breakdown is the same snapshot cut a different way.
    assert.equal(
      sum(breakdown, "revenueCents"),
      BigInt(summary.revenueCents),
      label
    );
    assert.equal(
      sum(breakdown, "amountReceivedCents"),
      BigInt(summary.amountReceivedCents),
      label
    );
    assert.equal(
      breakdown.reduce((total, row) => total + row.transactionCount, 0),
      summary.transactionCount,
      label
    );
    // Revenue is the products subtotal, so it can never equal what was
    // received while a delivery fee exists.
    if (BigInt(summary.deliveryFeeCents) > 0n)
      assert.notEqual(summary.revenueCents, summary.amountReceivedCents, label);
    // The composition identity the Revenue ring is drawn from: what was
    // received is exactly what was kept, what delivery took, and what went
    // back. It holds whenever every reversal reverses a payment of the same
    // period, which is true of this fixture.
    assert.equal(
      BigInt(summary.revenueCents) +
        BigInt(summary.deliveryFeeCents) +
        BigInt(summary.refundCents),
      BigInt(summary.amountReceivedCents),
      `${label}: the parts must sum to the amount received`
    );
  }

  // Six Orders delivered and awaiting remittance, ready to be paid mid-read.
  const pending = [];
  for (let index = 0; index < 6; index += 1) {
    const placed = await place();
    const orderId = await orderIdFor(placed.order.trackingId);
    const version = await advance(orderId, [
      "confirmed",
      "out_for_delivery",
      "delivered",
    ]);
    pending.push({ orderId, version });
  }

  const before = await revenueService.getMonthlyRevenue({
    month,
    limit: "100",
  });
  assertCoherent(before, "before");

  // Interleave real Mark Paid commits with Revenue reads on separate
  // connections. No sleeps and no timing assumptions: whichever snapshot each
  // read happens to observe, it must be self-consistent.
  const reads = [];
  const writes = [];
  for (const { orderId, version } of pending) {
    writes.push(
      orderService.updatePayment(
        orderId,
        { expectedVersion: version, status: "paid" },
        actorId
      )
    );
    reads.push(revenueService.getMonthlyRevenue({ month, limit: "100" }));
    reads.push(revenueService.getMonthlyRevenue({ month, limit: "100" }));
  }
  const [results] = await Promise.all([
    Promise.all(reads),
    Promise.allSettled(writes),
  ]);

  results.forEach((result, index) => assertCoherent(result, `read ${index}`));

  const after = await revenueService.getMonthlyRevenue({ month, limit: "100" });
  assertCoherent(after, "after");
  // All six payments landed exactly once, and Revenue grew by their subtotals.
  assert.equal(
    after.summary.transactionCount,
    before.summary.transactionCount + 6
  );
  let expected = BigInt(before.summary.revenueCents);
  for (const { orderId } of pending)
    expected += BigInt((await orderMoney(orderId)).subtotal_cents);
  assert.equal(BigInt(after.summary.revenueCents), expected);

  // Every observed snapshot sat between the two endpoints -- no read saw a
  // count outside the range the writes could actually produce.
  for (const result of results) {
    assert.ok(
      result.summary.transactionCount >= before.summary.transactionCount &&
        result.summary.transactionCount <= after.summary.transactionCount,
      "a read observed a count outside the possible range"
    );
  }
});

test("an empty month reports exact zeros without fabricating a breakdown", async () => {
  const empty = await revenueService.getMonthlyRevenue({ month: "2020-02" });
  assert.deepEqual(empty.summary, {
    revenueCents: "0",
    amountReceivedCents: "0",
    deliveryFeeCents: "0",
    refundCents: "0",
    transactionCount: 0,
    orderCount: 0,
    currency: "USD",
  });
  assert.deepEqual(empty.breakdown, []);
  assert.deepEqual(empty.entries, []);
  assert.deepEqual(empty.pagination, { page: 1, limit: 25, total: 0 });
});

test("the default month is the current Asia/Beirut month", async () => {
  const expected = (
    await pool.query(
      "SELECT to_char(now() AT TIME ZONE 'Asia/Beirut','YYYY-MM') AS period_month"
    )
  ).rows[0].period_month;
  const omitted = await revenueService.getMonthlyRevenue({});
  assert.equal(omitted.period.month, expected);
  assert.equal(omitted.period.timeZone, "Asia/Beirut");

  const explicit = await revenueService.getMonthlyRevenue({ month: expected });
  assert.equal(
    omitted.summary.revenueCents,
    explicit.summary.revenueCents,
    "the default month must match the same month requested explicitly"
  );
  assert.deepEqual(omitted.period, explicit.period);
});

test("month windows follow Lebanon-local boundaries across DST", async () => {
  // An independent ICU view of the same zone cross-checks the database's own
  // tzdata, so neither implementation can silently drift.
  const beirut = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Beirut",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const localOf = (instant) => beirut.format(new Date(instant));
  const nextMonth = (month) => {
    const [year, index] = month.split("-").map(Number);
    return index === 12
      ? `${year + 1}-01`
      : `${year}-${String(index + 1).padStart(2, "0")}`;
  };

  for (const month of [
    "2026-08", // summer, DST in effect
    "2026-03", // DST begins inside the month
    "2026-10", // DST ends inside the month
    "2026-12", // December, rolling over into January
    "2027-01", // January, the far side of the year boundary
    "2027-02", // non-leap February
    "2028-02", // leap February
  ]) {
    const { period } = await revenueService.getMonthlyRevenue({ month });
    assert.equal(period.month, month);
    assert.equal(
      localOf(period.startsAt),
      `${month}-01, 00:00:00`,
      `${month} must start at Lebanon-local midnight`
    );
    assert.equal(
      localOf(period.endsAt),
      `${nextMonth(month)}-01, 00:00:00`,
      `${month} must end at the next Lebanon-local month`
    );
  }

  // The clock-change months are not a whole number of days, which no fixed
  // +02/+03 offset could ever produce.
  const hoursIn = async (month) => {
    const { period } = await revenueService.getMonthlyRevenue({ month });
    return (
      (new Date(period.endsAt).getTime() -
        new Date(period.startsAt).getTime()) /
      3_600_000
    );
  };
  assert.equal(await hoursIn("2026-03"), 31 * 24 - 1, "spring forward");
  assert.equal(await hoursIn("2026-10"), 31 * 24 + 1, "fall back");
  assert.equal(await hoursIn("2026-08"), 31 * 24);
  assert.equal(await hoursIn("2027-02"), 28 * 24, "non-leap February");
  assert.equal(await hoursIn("2028-02"), 29 * 24, "leap February");
});

test("month boundaries are half-open at the Lebanon-local instant", async () => {
  const month = "2021-05";
  const { period } = await revenueService.getMonthlyRevenue({ month });
  const start = new Date(period.startsAt).getTime();
  const end = new Date(period.endsAt).getTime();

  const inside = await insertPaymentAt(
    new Date(start).toISOString(),
    1000,
    100
  );
  const justBefore = await insertPaymentAt(
    new Date(start - 1000).toISOString(),
    2000,
    100
  );
  const lastInstant = await insertPaymentAt(
    new Date(end - 1000).toISOString(),
    4000,
    100
  );
  const nextMonth = await insertPaymentAt(
    new Date(end).toISOString(),
    8000,
    100
  );

  const result = await revenueService.getMonthlyRevenue({ month, limit: "50" });
  const tracked = result.entries.map((entry) => entry.trackingId);
  assert.ok(tracked.includes(inside.trackingId), "first instant is included");
  assert.ok(
    tracked.includes(lastInstant.trackingId),
    "last instant is included"
  );
  assert.ok(
    !tracked.includes(justBefore.trackingId),
    "the instant before the month is excluded"
  );
  assert.ok(
    !tracked.includes(nextMonth.trackingId),
    "the first instant of the next month is excluded"
  );
  // 1000 + 4000, with both delivery fees excluded.
  assert.equal(result.summary.revenueCents, "5000");
  assert.equal(result.summary.amountReceivedCents, "5200");
  assert.equal(result.summary.deliveryFeeCents, "200");
  assert.equal(result.summary.transactionCount, 2);

  // The neighbouring months hold exactly what this one excluded.
  const previous = await revenueService.getMonthlyRevenue({ month: "2021-04" });
  assert.equal(previous.summary.revenueCents, "2000");
  const following = await revenueService.getMonthlyRevenue({
    month: "2021-06",
  });
  assert.equal(following.summary.revenueCents, "8000");
});

test("Revenue aggregates bigint money beyond 32-bit and 2^53 exactly", async () => {
  const month = "2022-07";
  const huge = "9007199254740993"; // 2^53 + 1
  await insertPaymentAt(`${month}-05T09:00:00.000Z`, huge, "500");
  await insertPaymentAt(`${month}-06T09:00:00.000Z`, huge, "500");
  await insertPaymentAt(`${month}-07T09:00:00.000Z`, "3000000000", "500");

  const result = await revenueService.getMonthlyRevenue({ month });
  const expected = BigInt(huge) * 2n + 3_000_000_000n;
  assert.equal(result.summary.revenueCents, expected.toString());
  assert.equal(
    result.summary.amountReceivedCents,
    (expected + 1500n).toString()
  );
  assert.equal(result.summary.deliveryFeeCents, "1500");

  // Exactness is the point: a Number round trip would corrupt this total.
  assert.equal(typeof result.summary.revenueCents, "string");
  assert.notEqual(
    String(Number(result.summary.revenueCents)),
    result.summary.revenueCents
  );
  // A single high-value entry above the old 32-bit ceiling survives intact.
  const entry = result.entries.find((row) => row.revenueCents === huge);
  assert.ok(entry, "a value above 2^53 must round-trip exactly");
  assert.ok(BigInt(entry.amountReceivedCents) > 2_147_483_647n);
});

test("Revenue pagination stays consistent with its own summary", async () => {
  const month = "2022-07";
  const full = await revenueService.getMonthlyRevenue({ month, limit: "50" });
  assert.equal(full.pagination.total, full.summary.transactionCount);

  const firstPage = await revenueService.getMonthlyRevenue({
    month,
    page: "1",
    limit: "2",
  });
  const secondPage = await revenueService.getMonthlyRevenue({
    month,
    page: "2",
    limit: "2",
  });
  assert.equal(firstPage.entries.length, 2);
  assert.equal(secondPage.entries.length, 1);
  assert.equal(firstPage.pagination.total, 3);
  assert.equal(secondPage.pagination.total, 3);

  // The pages reconstruct the summary exactly, with no overlap or gap.
  const paged = [...firstPage.entries, ...secondPage.entries];
  assert.equal(new Set(paged.map((entry) => entry.trackingId)).size, 3);
  assert.equal(
    paged.reduce((sum, entry) => sum + BigInt(entry.revenueCents), 0n),
    BigInt(full.summary.revenueCents)
  );
  // Newest first, matching the ledger's own ordering.
  const times = paged.map((entry) => new Date(entry.occurredAt).getTime());
  assert.deepEqual(
    times,
    [...times].sort((a, b) => b - a)
  );

  const beyond = await revenueService.getMonthlyRevenue({
    month,
    page: "9",
    limit: "2",
  });
  assert.deepEqual(beyond.entries, []);
  assert.equal(beyond.pagination.total, 3);
});

test("Revenue rejects invalid queries before touching the ledger", async () => {
  for (const bad of [
    { unsupported: "x" },
    { timeZone: "UTC" },
    { month: "2026-13" },
    { month: "26-08" },
    { month: ["2026-08", "2026-09"] },
    { page: "0" },
    { limit: "101" },
    { limit: "abc" },
  ])
    await assert.rejects(
      revenueService.getMonthlyRevenue(bad),
      (error) => error.status === 400 && error.code === "INVALID_REVENUE_QUERY",
      `expected rejection for ${JSON.stringify(bad)}`
    );
});

test("Revenue never writes to the database", async () => {
  const before = await pool.query(
    `SELECT (SELECT count(*)::integer FROM transactions) transactions,
            (SELECT count(*)::integer FROM orders) orders,
            (SELECT count(*)::integer FROM audit_events) audits`
  );
  for (const query of [
    {},
    { month: "2021-05" },
    { month: "2022-07", page: "2", limit: "1" },
  ])
    await revenueService.getMonthlyRevenue(query);
  const after = await pool.query(
    `SELECT (SELECT count(*)::integer FROM transactions) transactions,
            (SELECT count(*)::integer FROM orders) orders,
            (SELECT count(*)::integer FROM audit_events) audits`
  );
  assert.deepEqual(after.rows[0], before.rows[0]);

  // The snapshot is declared READ ONLY, so a write attempt inside it would be
  // refused by PostgreSQL rather than merely being absent from the code.
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await assert.rejects(
      client.query(
        "INSERT INTO audit_events(id,actor_user_id,action,target_type,target_id) VALUES($1,$2,'x','y','z')",
        [randomUUID(), actorId]
      ),
      (error) => /read-only transaction/i.test(error.message)
    );
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
});
