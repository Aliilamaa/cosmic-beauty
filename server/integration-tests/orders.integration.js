import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { config as loadEnvironment } from "dotenv";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { createCatalogProductService } from "../services/catalogProductService.js";
import { createInventoryService } from "../services/inventoryService.js";
import { createOrderService } from "../services/orderService.js";
import { createEmailDeliveryService } from "../services/emailDeliveryService.js";
import { createEmailPayloadCrypto } from "../utils/emailPayloadCrypto.js";
import { createAdminNotificationService } from "../services/adminNotificationService.js";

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
  throw new Error("Disposable Orders database safety identity is invalid");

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

// Orders are immutable financial records and migration 014 refuses to roll back
// while any Order exists, so a committed concurrency fixture cannot be deleted
// by any sanctioned means. Rebuilding the schema of this explicitly disposable
// database is the only clean teardown, and it weakens no production control.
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

test("migration 014 provides a reversible constrained Orders foundation", async () => {
  try {
    await migrate("up");
    // Everything above 014 is rolled back first so that 014 is the head while
    // its own down/up lifecycle is exercised. Counting back from the current
    // head keeps this correct as later migrations are added.
    const head = (
      await pool.query("SELECT count(*)::integer count FROM pgmigrations")
    ).rows[0].count;
    assert.ok(head >= 14, "migration 014 must be applied");
    await migrate("down", head - 14);
    const identity = await pool.query(
      "SELECT current_database() database,current_user role"
    );
    assert.deepEqual(identity.rows[0], {
      database: REQUIRED_DATABASE,
      role: REQUIRED_ROLE,
    });
    assert.equal(
      (await pool.query("SELECT count(*)::integer count FROM pgmigrations"))
        .rows[0].count,
      14
    );
    const tables = await pool.query(
      `SELECT to_regclass('orders') orders,to_regclass('order_items') items,
              to_regclass('order_item_components') components,
              to_regclass('order_inventory_allocations') allocations,
              to_regclass('order_status_history') history`
    );
    assert.deepEqual(tables.rows[0], {
      orders: "orders",
      items: "order_items",
      components: "order_item_components",
      allocations: "order_inventory_allocations",
      history: "order_status_history",
    });
    const constraints = await pool.query(
      `SELECT conname FROM pg_constraint WHERE conname=ANY($1::text[])`,
      [
        [
          "orders_tracking_id_check",
          "orders_status_check",
          "orders_money_check",
          "inventory_history_order_check",
          "auth_rate_limits_scope_check",
        ],
      ]
    );
    assert.equal(constraints.rowCount, 5);
    const orderEmailConstraint = await pool.query(
      `SELECT pg_get_constraintdef(oid) definition FROM pg_constraint
       WHERE conname='email_deliveries_message_type_check'`
    );
    assert.match(orderEmailConstraint.rows[0].definition, /order_confirmation/);
    await migrate("down", 1);
    assert.equal(
      (await pool.query("SELECT to_regclass('orders') value")).rows[0].value,
      null
    );
    const inventorySource = await pool.query(
      `SELECT pg_get_constraintdef(oid) definition FROM pg_constraint
       WHERE conname='inventory_history_source_check'`
    );
    assert.doesNotMatch(inventorySource.rows[0].definition, /order_placement/);
    const rateScopes = await pool.query(
      `SELECT pg_get_constraintdef(oid) definition FROM pg_constraint
       WHERE conname='auth_rate_limits_scope_check'`
    );
    assert.doesNotMatch(rateScopes.rows[0].definition, /order_phone/);
    const restoredEmailConstraint = await pool.query(
      `SELECT pg_get_constraintdef(oid) definition FROM pg_constraint
       WHERE conname='email_deliveries_message_type_check'`
    );
    assert.doesNotMatch(
      restoredEmailConstraint.rows[0].definition,
      /order_confirmation/
    );
    await migrate("up", 1);
    assert.equal(
      (await pool.query("SELECT count(*)::integer count FROM pgmigrations"))
        .rows[0].count,
      14
    );
    // Leave the database at the current head, whatever that is.
    await migrate("up");
  } catch (error) {
    await migrate("up").catch(() => {});
    throw error;
  }
});

test("Orders survive concurrency and roll back cleanly under stock pressure", async () => {
  await migrate("up");
  const marker = `g4c-${randomUUID().slice(0, 8)}`;
  // Admin accounts are undeletable and audit events immutable by design, so the
  // actor is a single fixed reusable fixture rather than a fresh row per run.
  // Everything else below is disposable and fully removed in the finally block.
  const actorId = "00000000-0000-4000-8000-000000000f04";
  const categoryId = randomUUID();
  const brandId = randomUUID();
  const createdOrderIds = new Set();
  const productIds = [];

  const customer = {
    fullName: "Concurrent Guest",
    phone: "70123456",
    email: `${marker}@example.test`,
    address: "Main Street 10",
    area: "Beirut",
    notes: "",
  };

  // The real pool is used deliberately: the savepoint harness in
  // storefront.integration.js serializes every statement onto a single client,
  // which cannot exercise the row locks these assertions depend on.
  const productService = createCatalogProductService({ pool });
  const inventoryService = createInventoryService({ pool });
  const payloadCrypto = createEmailPayloadCrypto(
    Buffer.alloc(32, 31).toString("base64")
  );
  const emailDeliveryService = createEmailDeliveryService({
    pool,
    emailProvider: { send: async () => ({ providerMessageId: "unused" }) },
    payloadCrypto,
  });
  const orderService = createOrderService({
    clientUrl: "https://shop.example.test",
    pool,
    emailDeliveryService,
    orderRateLimitService: {
      assertAllowed: async () => {},
      recordAttempt: async () => {},
    },
    adminNotificationService: createAdminNotificationService({ pool }),
  });

  async function seedProduct(label, sku, stock) {
    let product = await productService.createProduct(
      {
        name: `${label} ${marker}`,
        brandId,
        categoryId,
        description: `${label} description.`,
        basePriceCents: 3000,
        simpleSalePriceCents: 2500,
        sellableMode: "simple",
        setType: "none",
        simpleSku: `${sku}-${marker}`.toUpperCase(),
      },
      actorId
    );
    productIds.push(product.id);
    // Activation requires at least one active image; storage bytes are
    // irrelevant here because no rendition is ever read back.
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
    if (stock)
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

  // Fixture-scoped counters: the shared test database legitimately holds other
  // fixtures, so every assertion counts only rows owned by this marker.
  async function fixtureCounts(productId) {
    const result = await pool.query(
      `SELECT
        (SELECT count(*)::integer FROM order_items WHERE product_id=$1) items,
        (SELECT count(*)::integer FROM order_inventory_allocations WHERE product_id=$1) allocations,
        (SELECT count(*)::integer FROM inventory_history
          WHERE product_id=$1 AND source='order_placement') placements,
        (SELECT count(*)::integer FROM inventory_history
          WHERE product_id=$1 AND source='order_denial_return') returns,
        (SELECT count(*)::integer FROM inventory_history
          WHERE product_id=$1 AND source='order_cancellation_return') cancellations,
        (SELECT COALESCE(on_hand_quantity,0)::integer FROM simple_inventory_levels
          WHERE product_id=$1) on_hand`,
      [productId]
    );
    return result.rows[0];
  }

  // Recipient addresses are encrypted at rest, so Order emails are counted by
  // their source reference instead.
  async function emailCountForOrder(orderId) {
    return (
      await pool.query(
        `SELECT count(*)::integer count FROM email_deliveries
         WHERE source_reference_type='order' AND source_reference_id=$1::text`,
        [orderId]
      )
    ).rows[0].count;
  }

  async function emailTypesForOrder(orderId) {
    const result = await pool.query(
      `SELECT message_type FROM email_deliveries
        WHERE source_reference_type='order' AND source_reference_id=$1::text
        ORDER BY message_type`,
      [orderId]
    );
    return result.rows.map((row) => row.message_type);
  }

  // The recipient is stored only as an encrypted payload plus a fingerprint,
  // so the address is verified through the same fingerprint the outbox uses
  // rather than by reading plaintext that does not exist.
  async function internalRecipientFingerprintMatches(orderId, expectedEmail) {
    const result = await pool.query(
      `SELECT recipient_fingerprint FROM email_deliveries
        WHERE source_reference_type='order' AND source_reference_id=$1::text
          AND message_type='internal_new_order'`,
      [orderId]
    );
    if (result.rowCount !== 1) return false;
    return (
      result.rows[0].recipient_fingerprint ===
      payloadCrypto.fingerprint(expectedEmail)
    );
  }

  async function orderEmailTotal() {
    return (
      await pool.query(
        `SELECT count(*)::integer count FROM email_deliveries
         WHERE source_reference_type='order'`
      )
    ).rows[0].count;
  }

  async function trackOrder(result) {
    const row = await pool.query("SELECT id FROM orders WHERE tracking_id=$1", [
      result.order.trackingId,
    ]);
    if (row.rowCount) createdOrderIds.add(row.rows[0].id);
    return row.rows[0]?.id;
  }

  try {
    await pool.query(
      `INSERT INTO admin_users(id,name,username,email,role)
       VALUES($1,'Orders Gate 4 Fixture','orders-gate4-fixture',
              'orders-gate4-fixture@example.test','admin')
       ON CONFLICT(id) DO NOTHING`,
      [actorId]
    );
    await pool.query(
      `INSERT INTO catalog_categories
        (id,name,parent_id,display_order,created_by_user_id,updated_by_user_id)
       VALUES($1,$2,NULL,95,$3,$3)`,
      [categoryId, `Gate4 Concurrency ${marker}`, actorId]
    );
    await pool.query(
      `INSERT INTO catalog_brands(id,name,created_by_user_id,updated_by_user_id)
       VALUES($1,$2,$3,$3)`,
      [brandId, `Gate4 Brand ${marker}`, actorId]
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

    // 1. The same idempotency key submitted concurrently must yield one Order.
    const replaySubject = await seedProduct("Replay", "G4C-REPLAY", 5);
    const sharedKey = randomUUID();
    const sharedIntent = {
      items: [{ slug: replaySubject.slug, quantity: 2, selections: [] }],
      customer,
      deliveryArea: "beirut",
      paymentMethod: "cash_on_delivery",
    };
    const sameKeyOutcomes = await Promise.allSettled([
      orderService.placeOrder(sharedIntent, sharedKey, "127.0.0.1"),
      orderService.placeOrder(sharedIntent, sharedKey, "127.0.0.1"),
    ]);
    const sameKeyFulfilled = sameKeyOutcomes.filter(
      (outcome) => outcome.status === "fulfilled"
    );
    assert.equal(
      sameKeyFulfilled.length,
      2,
      "both same-key submissions should resolve through the idempotency contract"
    );
    const trackingIds = new Set(
      sameKeyFulfilled.map((outcome) => outcome.value.order.trackingId)
    );
    assert.equal(trackingIds.size, 1, "same key must resolve to one Order");
    let replayOrderId;
    for (const outcome of sameKeyFulfilled)
      replayOrderId = (await trackOrder(outcome.value)) ?? replayOrderId;
    const replayCounts = await fixtureCounts(replaySubject.id);
    assert.deepEqual(
      {
        items: replayCounts.items,
        allocations: replayCounts.allocations,
        placements: replayCounts.placements,
        on_hand: replayCounts.on_hand,
      },
      { items: 1, allocations: 1, placements: 1, on_hand: 3 },
      "one Order, one allocation, one deduction"
    );
    // Both the customer confirmation and the private business notification are
    // enqueued for one Order, and a replayed placement adds neither again.
    assert.equal(
      await emailCountForOrder(replayOrderId),
      2,
      "one confirmation and one internal notification enqueued"
    );
    assert.deepEqual(
      await emailTypesForOrder(replayOrderId),
      ["internal_new_order", "order_confirmation"],
      "the two message types coexist; neither deduplicates the other away"
    );
    // The private notification goes to the configured Store Details address,
    // which is server-controlled and never supplied by the checkout payload.
    assert.equal(
      await internalRecipientFingerprintMatches(
        replayOrderId,
        "private@example.test"
      ),
      true,
      "internal notification addressed to store_details.order_notification_email"
    );

    // 2. Two distinct keys racing for a single remaining unit.
    const lastUnit = await seedProduct("LastUnit", "G4C-LAST", 1);
    const raceIntent = {
      items: [{ slug: lastUnit.slug, quantity: 1, selections: [] }],
      customer,
      deliveryArea: "beirut",
      paymentMethod: "cash_on_delivery",
    };
    const raceOutcomes = await Promise.allSettled([
      orderService.placeOrder(raceIntent, randomUUID(), "127.0.0.1"),
      orderService.placeOrder(raceIntent, randomUUID(), "127.0.0.2"),
    ]);
    const winners = raceOutcomes.filter(
      (outcome) => outcome.status === "fulfilled"
    );
    const losers = raceOutcomes.filter(
      (outcome) => outcome.status === "rejected"
    );
    assert.equal(winners.length, 1, "exactly one placement may win");
    assert.equal(losers.length, 1, "exactly one placement must lose");
    // Either safe-conflict code is correct: the loser is rejected at cart
    // re-validation or at the inventory lock depending on which side of the
    // winner's commit it lands on. The business outcome below is what matters.
    assert.ok(
      ["ORDER_STOCK_CONFLICT", "ORDER_CART_CHANGED"].includes(
        losers[0].reason.code
      ),
      `unexpected losing placement code: ${losers[0].reason.code}`
    );
    await trackOrder(winners[0].value);
    const raceCounts = await fixtureCounts(lastUnit.id);
    assert.deepEqual(
      {
        items: raceCounts.items,
        allocations: raceCounts.allocations,
        placements: raceCounts.placements,
        on_hand: raceCounts.on_hand,
      },
      { items: 1, allocations: 1, placements: 1, on_hand: 0 },
      "the losing placement leaves no Order, allocation, or movement behind"
    );
    assert.ok(raceCounts.on_hand >= 0, "inventory must never go negative");

    // 3. Insufficient stock must roll every write back.
    const scarce = await seedProduct("Scarce", "G4C-SCARCE", 2);
    const beforeScarce = await fixtureCounts(scarce.id);
    const emailsBeforeScarce = await orderEmailTotal();
    await assert.rejects(
      orderService.placeOrder(
        {
          items: [{ slug: scarce.slug, quantity: 5, selections: [] }],
          customer,
          deliveryArea: "beirut",
          paymentMethod: "cash_on_delivery",
        },
        randomUUID(),
        "127.0.0.3"
      ),
      (error) =>
        error.code === "ORDER_STOCK_CONFLICT" ||
        error.code === "ORDER_CART_CHANGED"
    );
    assert.deepEqual(
      await fixtureCounts(scarce.id),
      beforeScarce,
      "a rejected placement must leave inventory and Order state untouched"
    );
    assert.equal(
      await orderEmailTotal(),
      emailsBeforeScarce,
      "a rejected placement must not enqueue a confirmation email"
    );

    // 4. Concurrent Cancel may restock only once. Deny is retired for new
    // Orders -- Cancel is reachable only from `confirmed`, so placement is
    // followed by one Confirm before the two Cancels race.
    const cancelSubject = await seedProduct("Cancel", "G4C-CANCEL", 4);
    const cancelPlacement = await orderService.placeOrder(
      {
        items: [{ slug: cancelSubject.slug, quantity: 3, selections: [] }],
        customer,
        deliveryArea: "beirut",
        paymentMethod: "cash_on_delivery",
      },
      randomUUID(),
      "127.0.0.4"
    );
    const cancelOrderId = await trackOrder(cancelPlacement);
    const deducted = await fixtureCounts(cancelSubject.id);
    assert.equal(deducted.on_hand, 1, "placement deducted the ordered units");
    const placedVersion = (
      await pool.query("SELECT version FROM orders WHERE id=$1", [
        cancelOrderId,
      ])
    ).rows[0].version;
    await orderService.updateStatus(
      cancelOrderId,
      { expectedVersion: placedVersion, status: "confirmed" },
      actorId
    );
    const version = (
      await pool.query("SELECT version FROM orders WHERE id=$1", [
        cancelOrderId,
      ])
    ).rows[0].version;
    const cancelOutcomes = await Promise.allSettled([
      orderService.updateStatus(
        cancelOrderId,
        {
          expectedVersion: version,
          status: "cancelled",
          reason: "Out of stock at the counter",
        },
        actorId
      ),
      orderService.updateStatus(
        cancelOrderId,
        { expectedVersion: version, status: "cancelled" },
        actorId
      ),
    ]);
    assert.equal(
      cancelOutcomes.filter((outcome) => outcome.status === "fulfilled").length,
      1,
      "exactly one Cancel may succeed"
    );
    const cancelLoser = cancelOutcomes.find(
      (outcome) => outcome.status === "rejected"
    );
    assert.ok(
      ["ORDER_CONFLICT", "INVALID_ORDER_TRANSITION"].includes(
        cancelLoser.reason.code
      ),
      `unexpected losing Cancel code: ${cancelLoser.reason.code}`
    );
    const restored = await fixtureCounts(cancelSubject.id);
    assert.equal(
      restored.cancellations,
      1,
      "exactly one cancellation return movement"
    );
    assert.equal(restored.on_hand, 4, "stock restored exactly once, not twice");
    const finalOrder = await pool.query(
      "SELECT status,inventory_status,cancelled_at FROM orders WHERE id=$1",
      [cancelOrderId]
    );
    assert.equal(finalOrder.rows[0].status, "cancelled");
    assert.equal(finalOrder.rows[0].inventory_status, "restocked");
    assert.ok(finalOrder.rows[0].cancelled_at, "cancelled_at must be stamped");
    const allocationStates = await pool.query(
      "SELECT DISTINCT state FROM order_inventory_allocations WHERE order_id=$1",
      [cancelOrderId]
    );
    assert.deepEqual(allocationStates.rows, [{ state: "restocked" }]);
    // Exactly one history row for the transition, and its reason is
    // whichever attempt actually won the race -- the point under test is
    // that there is only one row (the loser never committed), not which of
    // the two concurrent requests got there first.
    const cancelHistory = await pool.query(
      "SELECT reason FROM order_status_history WHERE order_id=$1 AND to_value='cancelled'",
      [cancelOrderId]
    );
    assert.equal(
      cancelHistory.rowCount,
      1,
      "exactly one cancellation history row"
    );
    assert.ok(
      cancelHistory.rows[0].reason === "Out of stock at the counter" ||
        cancelHistory.rows[0].reason === null,
      "the reason belongs to whichever attempt won"
    );
    // Cancellation is pre-payment and creates no financial record.
    const cancelTransactions = await pool.query(
      "SELECT count(*)::integer n FROM transactions WHERE order_id=$1",
      [cancelOrderId]
    );
    assert.equal(
      cancelTransactions.rows[0].n,
      0,
      "Cancel writes no Transaction"
    );

    // 4b. In-app notifications fan out to every ACTIVE account and to nobody
    // else, exactly once per logical Order.
    const activeStaffId = randomUUID();
    const inactiveStaffId = randomUUID();
    await pool.query(
      `INSERT INTO admin_users(id,name,username,email,role)
       VALUES($1,'Active Staff','g4c-active-staff','g4c-active@example.test','staff')`,
      [activeStaffId]
    );
    await pool.query(
      `INSERT INTO admin_users(id,name,username,email,role,is_active,deactivated_at,deactivated_by)
       VALUES($1,'Inactive Staff','g4c-inactive-staff','g4c-inactive@example.test','staff',
              false, now(), $2)`,
      [inactiveStaffId, actorId]
    );
    const notifiedProduct = await seedProduct("Notified", "G4C-NOTIFY", 3);
    const notifiedKey = randomUUID();
    const notifiedIntent = {
      items: [{ slug: notifiedProduct.slug, quantity: 1, selections: [] }],
      customer,
      deliveryArea: "beirut",
      paymentMethod: "cash_on_delivery",
    };
    const notified = await orderService.placeOrder(
      notifiedIntent,
      notifiedKey,
      "127.0.0.1"
    );
    const notifiedOrderId = await trackOrder(notified);

    const recipients = await pool.query(
      `SELECT recipient_user_id, type, title, body, read_at
         FROM admin_notifications
        WHERE type='new_order' AND source_reference_id=$1
        ORDER BY recipient_user_id`,
      [notifiedOrderId]
    );
    const recipientIds = recipients.rows.map((row) => row.recipient_user_id);
    assert.ok(recipientIds.includes(actorId), "the Owner is notified");
    assert.ok(
      recipientIds.includes(activeStaffId),
      "active Staff are notified"
    );
    assert.ok(
      !recipientIds.includes(inactiveStaffId),
      "a deactivated account receives nothing"
    );
    assert.ok(
      recipients.rows.every(
        (row) => row.title === "New order received" && row.read_at === null
      ),
      "notifications arrive unread with the approved title"
    );
    // The panel shows the tracking reference and useful order total, but no
    // customer detail.
    const expectedNotificationBody = `Order #${notified.order.trackingId} placed for USD ${(
      notified.order.totalCents / 100
    ).toFixed(2)}`;
    assert.ok(
      recipients.rows.every((row) => row.body === expectedNotificationBody)
    );
    const notifiedBodies = recipients.rows.map((row) => row.body).join(" ");
    for (const secret of [customer.phone, customer.email, customer.address])
      assert.ok(!notifiedBodies.includes(secret), "no customer PII is stored");

    // A replayed placement resolves to the same Order and adds nothing.
    const replayedNotified = await orderService.placeOrder(
      notifiedIntent,
      notifiedKey,
      "127.0.0.1"
    );
    assert.equal(replayedNotified.replayed, true);
    assert.equal(
      (
        await pool.query(
          `SELECT count(*)::integer count FROM admin_notifications
            WHERE type='new_order' AND source_reference_id=$1`,
          [notifiedOrderId]
        )
      ).rows[0].count,
      recipients.rowCount,
      "a replayed Order creates no additional notifications"
    );
    // Every notification belongs to exactly one recipient for one Order.
    const uniqueness = await pool.query(
      `SELECT count(*)::integer total,
              count(DISTINCT (recipient_user_id, type, source_reference_id))::integer unique_rows
         FROM admin_notifications WHERE type='new_order'`
    );
    assert.equal(uniqueness.rows[0].total, uniqueness.rows[0].unique_rows);

    // 5. An unusable private recipient must never fail a customer's checkout.
    // The address is NOT NULL, so the realistic misconfiguration is a blank or
    // malformed value rather than an absent one.
    for (const badAddress of ["   ", "not-an-email"]) {
      await pool.query(
        "UPDATE store_details SET order_notification_email=$1 WHERE id=1",
        [badAddress]
      );
      const guarded = await seedProduct(
        `Guard${badAddress.length}`,
        `G4C-GUARD${badAddress.length}`,
        2
      );
      const placed = await orderService.placeOrder(
        {
          items: [{ slug: guarded.slug, quantity: 1, selections: [] }],
          customer,
          deliveryArea: "beirut",
          paymentMethod: "cash_on_delivery",
        },
        randomUUID(),
        "127.0.0.1"
      );
      const guardedOrderId = await trackOrder(placed);
      // The Order still completes and the customer is still emailed.
      assert.ok(guardedOrderId, "placement succeeds despite a bad recipient");
      assert.deepEqual(
        await emailTypesForOrder(guardedOrderId),
        ["order_confirmation"],
        `a ${JSON.stringify(badAddress)} recipient skips the internal email only`
      );
    }

    // Restoring a valid address resumes the private notification, proving the
    // guard skips rather than permanently disabling anything.
    await pool.query(
      "UPDATE store_details SET order_notification_email='private@example.test' WHERE id=1"
    );
    const restoredProduct = await seedProduct("Restored", "G4C-RESTORED", 2);
    const restoredPlacement = await orderService.placeOrder(
      {
        items: [{ slug: restoredProduct.slug, quantity: 1, selections: [] }],
        customer,
        deliveryArea: "beirut",
        paymentMethod: "cash_on_delivery",
      },
      randomUUID(),
      "127.0.0.1"
    );
    const restoredOrderId = await trackOrder(restoredPlacement);
    assert.deepEqual(
      await emailTypesForOrder(restoredOrderId),
      ["internal_new_order", "order_confirmation"],
      "a valid recipient enqueues both messages again"
    );
    // Every internal notification is its own logical delivery: distinct keys
    // for distinct Orders, and never two rows sharing one key.
    assert.notEqual(restoredOrderId, replayOrderId);
    const internalKeys = await pool.query(
      `SELECT count(*)::integer total,
              count(DISTINCT deduplication_key)::integer distinct_keys,
              count(DISTINCT source_reference_id)::integer distinct_orders
         FROM email_deliveries WHERE message_type='internal_new_order'`
    );
    const { total, distinct_keys, distinct_orders } = internalKeys.rows[0];
    assert.ok(total >= 2, "several Orders produced internal notifications");
    assert.equal(distinct_keys, total, "no two notifications share a key");
    assert.equal(distinct_orders, total, "one notification per Order");
  } finally {
    // Every fixture this test commits — Orders, their immutable children, the
    // fixture admin, its append-only audit trail, products, inventory and
    // email rows — is removed by rebuilding the schema. Granular deletes cannot
    // work here: Orders are undeletable and 014 will not roll back while any
    // Order exists, so this is the only complete teardown available.
    await resetDisposableSchema();
  }
});
