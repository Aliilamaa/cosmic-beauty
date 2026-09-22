import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { config as loadEnvironment } from "dotenv";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { createCatalogProductService } from "../services/catalogProductService.js";
import { createInventoryService } from "../services/inventoryService.js";
import { createOrderService } from "../services/orderService.js";
import { createTrackOrderService } from "../services/trackOrderService.js";
import { createTransactionService } from "../services/transactionService.js";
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
  throw new Error(
    "Disposable Transactions database safety identity is invalid"
  );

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

after(async () => {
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

// Orders and Transactions are immutable and their migrations refuse to roll
// back while history exists, so committed fixtures cannot be deleted by any
// sanctioned means. Rebuilding the schema of this explicitly disposable
// database is the approved teardown; it never runs against a real database.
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

// Head-agnostic: the head is whatever is on disk, so a new migration never
// requires editing this suite.
async function migrationFileCount() {
  return (await readdir(migrationsDirectory, { withFileTypes: true })).filter(
    (entry) => entry.isFile() && /^\d+_[a-z0-9_]+[.]js$/i.test(entry.name)
  ).length;
}

test("migrations 015-016 create a guarded bigint Transactions ledger", async () => {
  try {
    await migrate("up");
    const head = await migrationFileCount();
    assert.equal(
      (await pool.query("SELECT count(*)::integer count FROM pgmigrations"))
        .rows[0].count,
      head
    );
    assert.equal(
      (await pool.query("SELECT to_regclass('transactions') value")).rows[0]
        .value,
      "transactions"
    );
    const constraints = await pool.query(
      "SELECT conname FROM pg_constraint WHERE conname=ANY($1::text[])",
      [
        [
          "transactions_type_check",
          "transactions_method_check",
          "transactions_money_check",
          "transactions_currency_check",
          "transactions_tracking_snapshot_check",
          "transactions_source_check",
          "transactions_refund_link_check",
          "transactions_external_reference_check",
        ],
      ]
    );
    assert.equal(constraints.rowCount, 8);
    const moneyTypes = await pool.query(
      `SELECT column_name,data_type FROM information_schema.columns
        WHERE table_name='transactions'
          AND column_name=ANY($1::text[]) ORDER BY column_name`,
      [["amount_cents", "subtotal_cents", "delivery_fee_cents"]]
    );
    assert.equal(moneyTypes.rowCount, 3);
    assert.ok(moneyTypes.rows.every(({ data_type }) => data_type === "bigint"));
    const uniquePayment = await pool.query(
      "SELECT indexdef FROM pg_indexes WHERE indexname='transactions_one_payment_per_order'"
    );
    assert.equal(uniquePayment.rowCount, 1);
    assert.match(uniquePayment.rows[0].indexdef, /UNIQUE/);
    assert.match(uniquePayment.rows[0].indexdef, /'payment'/);
    assert.match(uniquePayment.rows[0].indexdef, /\(order_id\)/);
    // 022's counterpart guarantee: a payment can be reversed once and only
    // once, so a double refund is impossible even under concurrent requests.
    // Encodes the full-refund-only rule -- this index must be dropped when
    // partial refunds are introduced.
    const uniqueRefund = await pool.query(
      "SELECT indexdef FROM pg_indexes WHERE indexname='transactions_one_refund_per_payment'"
    );
    assert.equal(uniqueRefund.rowCount, 1);
    assert.match(uniqueRefund.rows[0].indexdef, /UNIQUE/);
    assert.match(uniqueRefund.rows[0].indexdef, /'refund'/);
    assert.match(uniqueRefund.rows[0].indexdef, /\(related_transaction_id\)/);
    const scopes = await pool.query(
      `SELECT pg_get_constraintdef(oid) definition FROM pg_constraint
       WHERE conname='auth_rate_limits_scope_check'`
    );
    assert.match(scopes.rows[0].definition, /track_order_source/);
    assert.match(scopes.rows[0].definition, /track_order_target/);

    const trigger = await pool.query(
      "SELECT 1 FROM pg_trigger WHERE tgname='transactions_immutable_trigger' AND NOT tgisinternal"
    );
    assert.equal(trigger.rowCount, 1);

    // Roll back everything above 015, so 016 safely narrows an empty ledger
    // without disturbing 015 integrity. Counting back from the head keeps this
    // correct as later migrations are added.
    await migrate("down", head - 15);
    const narrowed = await pool.query(
      `SELECT data_type FROM information_schema.columns
        WHERE table_name='transactions' AND column_name='amount_cents'`
    );
    assert.equal(narrowed.rows[0].data_type, "integer");
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::integer count FROM pg_constraint WHERE conname LIKE 'transactions_%_check'"
        )
      ).rows[0].count,
      8
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::integer count FROM pg_indexes WHERE indexname='transactions_one_payment_per_order'"
        )
      ).rows[0].count,
      1
    );

    // With an empty ledger, 015 itself remains reversible.
    await migrate("down", 1);
    assert.equal(
      (await pool.query("SELECT to_regclass('transactions') value")).rows[0]
        .value,
      null
    );
    const restored = await pool.query(
      `SELECT pg_get_constraintdef(oid) definition FROM pg_constraint
       WHERE conname='auth_rate_limits_scope_check'`
    );
    assert.doesNotMatch(restored.rows[0].definition, /track_order_source/);
    await migrate("up");
    assert.equal(
      (await pool.query("SELECT count(*)::integer count FROM pgmigrations"))
        .rows[0].count,
      head
    );
  } catch (error) {
    await migrate("up").catch(() => {});
    throw error;
  }
});

test("COD Mark Paid writes exactly one immutable Transaction atomically", async () => {
  await migrate("up");
  const marker = `g5t-${randomUUID().slice(0, 8)}`;
  const actorId = "00000000-0000-4000-8000-000000000f05";
  const categoryId = randomUUID();
  const brandId = randomUUID();
  const productIds = [];

  const customer = {
    fullName: "Ledger Guest",
    phone: "70123456",
    email: `${marker}@example.test`,
    address: "Main Street 10",
    area: "Beirut",
    notes: "",
  };

  const productService = createCatalogProductService({ pool });
  const inventoryService = createInventoryService({ pool });
  const emailDeliveryService = createEmailDeliveryService({
    pool,
    emailProvider: { send: async () => ({ providerMessageId: "unused" }) },
    payloadCrypto: createEmailPayloadCrypto(
      Buffer.alloc(32, 31).toString("base64")
    ),
  });
  const orderService = createOrderService({
    clientUrl: "https://shop.example.test",
    pool,
    emailDeliveryService,
    orderRateLimitService: {
      assertAllowed: async () => {},
      recordAttempt: async () => {},
    },
  });
  const trackOrderService = createTrackOrderService({
    pool,
    trackOrderRateLimitService: {
      assertAllowed: async () => {},
      recordAttempt: async () => {},
    },
  });
  const transactionService = createTransactionService({ pool });

  async function seedProduct(
    label,
    sku,
    stock,
    basePriceCents = 3000,
    simpleSalePriceCents = 2500
  ) {
    let product = await productService.createProduct(
      {
        name: `${label} ${marker}`,
        brandId,
        categoryId,
        description: `${label} description.`,
        basePriceCents,
        simpleSalePriceCents,
        sellableMode: "simple",
        setType: "none",
        simpleSku: `${sku}-${marker}`.toUpperCase(),
      },
      actorId
    );
    productIds.push(product.id);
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
        `${label} image`,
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
        quantityChange: stock,
        reason: "new_stock_received",
      },
      actorId
    );
    return productService.getProduct(product.id);
  }

  const ledgerCount = async (orderId) =>
    (
      await pool.query(
        "SELECT count(*)::integer count FROM transactions WHERE order_id=$1",
        [orderId]
      )
    ).rows[0].count;

  const orderIdFor = async (trackingId) =>
    (
      await pool.query("SELECT id FROM orders WHERE tracking_id=$1", [
        trackingId,
      ])
    ).rows[0].id;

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

  try {
    await pool.query(
      `INSERT INTO admin_users(id,name,username,email,role)
       VALUES($1,'Transactions Gate 1 Fixture','transactions-gate1-fixture',
              'transactions-gate1-fixture@example.test','admin')
       ON CONFLICT(id) DO NOTHING`,
      [actorId]
    );
    await pool.query(
      `INSERT INTO catalog_categories
        (id,name,parent_id,display_order,created_by_user_id,updated_by_user_id)
       VALUES($1,$2,NULL,96,$3,$3)`,
      [categoryId, `Gate5 Ledger ${marker}`, actorId]
    );
    await pool.query(
      `INSERT INTO catalog_brands(id,name,created_by_user_id,updated_by_user_id)
       VALUES($1,$2,$3,$3)`,
      [brandId, `Gate5 Brand ${marker}`, actorId]
    );
    await pool.query(
      `INSERT INTO store_details
        (id,support_email,business_phone,instagram_url,order_notification_email,
         beirut_delivery_fee_cents,outside_beirut_delivery_fee_cents,updated_by)
       VALUES(1,'public@example.test','+9611000000','https://instagram.com/cosmicgate',
              'private@example.test',500,800,$1)
       ON CONFLICT(id) DO UPDATE SET beirut_delivery_fee_cents=500,
         outside_beirut_delivery_fee_cents=800,updated_by=EXCLUDED.updated_by`,
      [actorId]
    );

    const product = await seedProduct("Ledger", "G5T-LEDGER", 10);
    const placeProduct = (selectedProduct, quantity = 2) =>
      orderService.placeOrder(
        {
          items: [{ slug: selectedProduct.slug, quantity, selections: [] }],
          customer,
          deliveryArea: "beirut",
          paymentMethod: "cash_on_delivery",
        },
        randomUUID(),
        "127.0.0.1"
      );
    const place = () => placeProduct(product);

    // A merely Placed Order is not a financial event.
    const placed = await place();
    const placedId = await orderIdFor(placed.order.trackingId);
    assert.equal(
      await ledgerCount(placedId),
      0,
      "Placed writes no Transaction"
    );

    // Delivered while still Pending is not a financial event either.
    const version = await advance(placedId, [
      "confirmed",
      "out_for_delivery",
      "delivered",
    ]);
    assert.equal(
      await ledgerCount(placedId),
      0,
      "Delivered/Pending writes no Transaction"
    );

    // A stale request is rejected before either payment state or ledger moves.
    await assert.rejects(
      orderService.updatePayment(
        placedId,
        { expectedVersion: version - 1, status: "paid" },
        actorId
      ),
      (error) => error.code === "ORDER_CONFLICT"
    );
    assert.equal(await ledgerCount(placedId), 0);

    // A controlled FK failure occurs after the Order UPDATE and proves every
    // payment/history/audit/ledger write shares one rollback boundary.
    const beforeFailure = (
      await pool.query(
        `SELECT payment_status,version,
          (SELECT count(*)::integer FROM order_status_history
            WHERE order_id=$1 AND event_type='payment_status') history_count,
          (SELECT count(*)::integer FROM audit_events
            WHERE target_id=$1::text AND action='order.payment_paid') audit_count
         FROM orders WHERE id=$1`,
        [placedId]
      )
    ).rows[0];
    await assert.rejects(
      orderService.updatePayment(
        placedId,
        { expectedVersion: version, status: "paid" },
        randomUUID()
      ),
      (error) => error.code === "23503"
    );
    const afterFailure = (
      await pool.query(
        `SELECT payment_status,version,
          (SELECT count(*)::integer FROM order_status_history
            WHERE order_id=$1 AND event_type='payment_status') history_count,
          (SELECT count(*)::integer FROM audit_events
            WHERE target_id=$1::text AND action='order.payment_paid') audit_count
         FROM orders WHERE id=$1`,
        [placedId]
      )
    ).rows[0];
    assert.deepEqual(afterFailure, beforeFailure);
    assert.equal(await ledgerCount(placedId), 0);

    // Mark Paid is the financial event.
    await orderService.updatePayment(
      placedId,
      { expectedVersion: version, status: "paid" },
      actorId
    );
    assert.equal(
      await ledgerCount(placedId),
      1,
      "one Transaction on Mark Paid"
    );
    const ledger = (
      await pool.query("SELECT * FROM transactions WHERE order_id=$1", [
        placedId,
      ])
    ).rows[0];
    const order = (
      await pool.query("SELECT * FROM orders WHERE id=$1", [placedId])
    ).rows[0];
    // The ledger records what the customer actually paid, with the fee split
    // snapshotted so future Revenue can exclude delivery without a migration.
    // Order money columns are bigint, so the driver returns them as strings.
    assert.equal(Number(ledger.amount_cents), Number(order.total_cents));
    assert.equal(Number(ledger.subtotal_cents), Number(order.subtotal_cents));
    assert.equal(
      Number(ledger.delivery_fee_cents),
      Number(order.delivery_fee_cents)
    );
    assert.equal(
      BigInt(ledger.amount_cents),
      BigInt(ledger.subtotal_cents) + BigInt(ledger.delivery_fee_cents)
    );
    assert.ok(
      Number(ledger.delivery_fee_cents) > 0,
      "delivery fee is part of payment"
    );
    assert.equal(ledger.type, "payment");
    assert.equal(ledger.payment_method, "cash_on_delivery");
    assert.equal(ledger.currency, "USD");
    assert.equal(ledger.source, "admin_cod_remittance");
    assert.equal(ledger.actor_user_id, actorId);
    assert.equal(ledger.external_reference, null);
    assert.equal(ledger.related_transaction_id, null);
    assert.equal(ledger.order_tracking_id_snapshot, order.tracking_id);

    // Repeated Mark Paid is rejected and creates nothing further.
    await assert.rejects(
      orderService.updatePayment(
        placedId,
        { expectedVersion: order.version, status: "paid" },
        actorId
      ),
      (error) => error.code === "INVALID_PAYMENT_TRANSITION"
    );
    assert.equal(await ledgerCount(placedId), 1, "no duplicate on retry");

    // Financial records are append-only at the database level.
    await assert.rejects(
      pool.query("UPDATE transactions SET amount_cents=1 WHERE id=$1", [
        ledger.id,
      ]),
      (error) => /Transactions are immutable/.test(error.message)
    );
    await assert.rejects(
      pool.query("DELETE FROM transactions WHERE id=$1", [ledger.id]),
      (error) => /Transactions are immutable/.test(error.message)
    );

    // Concurrent Mark Paid on a fresh Order still yields exactly one event.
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
      1,
      "exactly one concurrent Mark Paid may win"
    );
    assert.equal(
      await ledgerCount(racedId),
      1,
      "no duplicate under concurrency"
    );

    // A denied Order never produces a payment Transaction.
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
    assert.equal(await ledgerCount(deniedId), 0, "Deny writes no Transaction");
    await assert.rejects(
      orderService.updatePayment(
        deniedId,
        { expectedVersion: deniedVersion + 1, status: "paid" },
        actorId
      ),
      (error) => error.code === "INVALID_PAYMENT_TRANSITION"
    );
    assert.equal(await ledgerCount(deniedId), 0);

    // Admin listing sees the ledger; no Whish or refund row exists anywhere.
    const listed = await transactionService.listTransactions({ limit: "50" });
    assert.ok(listed.transactions.length >= 2);
    assert.ok(
      listed.transactions.every(
        (entry) => entry.paymentMethod === "cash_on_delivery"
      ),
      "no Whish Transaction may exist"
    );
    assert.ok(listed.transactions.every((entry) => entry.type === "payment"));
    const filtered = await transactionService.listTransactions({
      q: order.tracking_id,
    });
    assert.equal(filtered.transactions.length, 1);
    assert.equal(filtered.transactions[0].trackingId, order.tracking_id);
    const detail = await transactionService.getTransaction(ledger.id);
    assert.equal(
      Number(detail.transaction.amountCents),
      Number(order.total_cents)
    );

    // Track Order surfaces the paid state without exposing the ledger.
    const tracked = await trackOrderService.trackOrder(
      { trackingId: order.tracking_id, phone: "70 123-456" },
      "127.0.0.1"
    );
    assert.equal(tracked.order.paymentStatusLabel, "Paid");
    assert.equal(tracked.order.paymentMethodLabel, "Cash on Delivery");
    assert.equal(Number(tracked.order.totalCents), Number(order.total_cents));
    assert.equal(
      Number(tracked.order.subtotalCents),
      Number(order.subtotal_cents)
    );
    assert.equal(
      Number(tracked.order.deliveryFeeCents),
      Number(order.delivery_fee_cents)
    );
    assert.equal(tracked.order.items.length, 1);
    assert.equal(tracked.order.items[0].quantity, 2);
    const serialized = JSON.stringify(tracked);
    for (const forbidden of [
      ledger.id,
      "admin_cod_remittance",
      actorId,
      placedId,
      customer.address,
      customer.email,
      "Ledger Guest",
      "70123456",
    ]) {
      assert.ok(
        !serialized.includes(forbidden),
        `Track Order leaked: ${forbidden}`
      );
    }

    // A wrong phone against a real Tracking ID is indistinguishable from a miss.
    await assert.rejects(
      trackOrderService.trackOrder(
        { trackingId: order.tracking_id, phone: "70999999" },
        "127.0.0.1"
      ),
      (error) =>
        error.code === "ORDER_NOT_FOUND" &&
        error.message === "We couldn't find an Order matching those details."
    );

    // A denied Order reads publicly as Cancelled, never as "denied".
    const deniedTracking = (
      await pool.query("SELECT tracking_id FROM orders WHERE id=$1", [deniedId])
    ).rows[0].tracking_id;
    const cancelled = await trackOrderService.trackOrder(
      { trackingId: deniedTracking, phone: "70123456" },
      "127.0.0.1"
    );
    assert.equal(cancelled.order.statusLabel, "Cancelled");
    assert.ok(
      !cancelled.order.timeline.some((entry) => entry.step === "delivered"),
      "a cancelled Order must not imply future delivery"
    );

    // Roll back everything above 015. Then 016 can narrow ordinary values, but
    // 015 still refuses to discard the financial rows. Everything is restored
    // before proving high-value compatibility.
    await migrate("down", (await migrationFileCount()) - 15);
    await assert.rejects(
      migrate("down", 1),
      (error) =>
        /rollback would delete financial Transaction history/.test(
          error.message
        ),
      "guarded DOWN must refuse while Transactions exist"
    );
    await migrate("up");

    // A valid Order above signed 32-bit cents remains payable after migration
    // 016; its immutable snapshot cannot then be narrowed by 016 DOWN.
    const highProduct = await seedProduct(
      "High value ledger",
      "G5T-HIGH",
      4,
      1_500_000_000,
      1_200_000_000
    );
    const highOrder = await placeProduct(highProduct);
    const highOrderId = await orderIdFor(highOrder.order.trackingId);
    const highVersion = await advance(highOrderId, [
      "confirmed",
      "out_for_delivery",
      "delivered",
    ]);
    await orderService.updatePayment(
      highOrderId,
      { expectedVersion: highVersion, status: "paid" },
      actorId
    );
    const highLedger = (
      await pool.query("SELECT * FROM transactions WHERE order_id=$1", [
        highOrderId,
      ])
    ).rows[0];
    assert.ok(BigInt(highLedger.amount_cents) > 2_147_483_647n);
    assert.equal(
      BigInt(highLedger.amount_cents),
      BigInt(highLedger.subtotal_cents) + BigInt(highLedger.delivery_fee_cents)
    );
    await assert.rejects(
      (async () => {
        // Peel everything above 016 off the head, wherever the head is, before
        // 016's own guarded DOWN is reached.
        await migrate("down", (await migrationFileCount()) - 16);
        return migrate("down", 1);
      })(),
      (error) => /outside the integer range/.test(error.message),
      "016 DOWN must preserve high-value Transaction history"
    );
  } finally {
    await resetDisposableSchema();
  }
});
