import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test, { after, before } from "node:test";
import {
  EXPECTED,
  assertExpectedConfig,
  assertSafeAncestors,
  installOutboundGuards,
  parseDedicatedConfig,
  verifyDatabaseIdentity,
} from "./testEnvironment.js";
import {
  assertConnectedIdentity,
  assertIsolatedConnectionTarget,
  createVerifiedPool,
} from "./sec2AuthPreflight.js";
import { createCatalogProductService } from "../services/catalogProductService.js";
import { createInventoryService } from "../services/inventoryService.js";
import { createOrderService } from "../services/orderService.js";
import { createRevenueService } from "../services/revenueService.js";
import { createEmailDeliveryService } from "../services/emailDeliveryService.js";
import { createEmailPayloadCrypto } from "../utils/emailPayloadCrypto.js";

// Accidental test discovery must not read private configuration or connect.
const live = process.env.SEC3_LIVE_AUTHORIZED === "1";
const liveOptions = { skip: !live, concurrency: false, timeout: 90_000 };
let rawPool, pool, restoreOutbound, idleFailure;
let orderService, revenueService, emailDeliveryService;

// Deliberately discard original messages, causes and assertion values: even a
// malformed private configuration or a pg authentication error stays private.
export async function withSafeFailure(operation) {
  try {
    return await operation();
  } catch {
    throw new Error(
      "SEC3 isolated verification failed; underlying details withheld"
    );
  }
}

export function sec3ConnectionConfig(text, environment = process.env) {
  try {
    const dedicated = assertExpectedConfig(parseDedicatedConfig(text));
    const config = {
      host: dedicated.SECURITY_TEST_DB_HOST,
      port: Number(dedicated.SECURITY_TEST_DB_PORT),
      database: dedicated.SECURITY_TEST_DB_NAME,
      user: dedicated.SECURITY_TEST_DB_USER,
      password: dedicated.SECURITY_TEST_DB_PASSWORD,
      ssl: false,
    };
    assertIsolatedConnectionTarget(config, environment);
    return config;
  } catch {
    throw new Error(
      "SEC3 dedicated configuration rejected; underlying details withheld"
    );
  }
}

before(async () => {
  if (!live) return;
  await withSafeFailure(async () => {
    const config = sec3ConnectionConfig(
      await readFile(new URL("../.env.security-test", import.meta.url), "utf8")
    );
    assertSafeAncestors(EXPECTED.SECURITY_TEST_CLUSTER_DATA_DIR);
    assertSafeAncestors(EXPECTED.SECURITY_TEST_ROOT);
    restoreOutbound = installOutboundGuards();
    const { default: pg } = await import("pg");
    rawPool = new pg.Pool({
      ...config,
      max: 4,
      connectionTimeoutMillis: 5000,
      statement_timeout: 15000,
      lock_timeout: 5000,
    });
    rawPool.on("error", () => {
      idleFailure = true;
    });
    pool = createVerifiedPool(rawPool, async (client) => {
      try {
        await assertConnectedIdentity(client, {
          role: EXPECTED.SECURITY_TEST_DB_USER,
          readOnly: false,
        });
      } catch {
        client.release(true);
        throw new Error("SEC3 connection identity rejected");
      }
    });
    const client = await pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await verifyDatabaseIdentity(client);
      // Neither custom-set table is ever UPDATEd, and checkout no longer row-locks
      // them, so the role must hold no UPDATE here. Re-adding the privilege or the
      // lock breaks least privilege: fail before fixtures if that regresses.
      const locking = await client.query(
        `SELECT
           has_any_column_privilege(current_user,'public.custom_set_component_groups','UPDATE')
           OR has_any_column_privilege(current_user,'public.custom_set_group_choices','UPDATE')
           AS allowed`
      );
      assert.equal(locking.rows[0].allowed, false);
    } finally {
      try {
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    }
    emailDeliveryService = createEmailDeliveryService({
      pool,
      emailProvider: {
        send: async () => {
          throw new Error("SEC3 email is disabled");
        },
      },
      payloadCrypto: createEmailPayloadCrypto(
        Buffer.alloc(32, 31).toString("base64")
      ),
    });
    orderService = createOrderService({
      clientUrl: "https://shop.example.test",
      pool,
      emailDeliveryService,
      orderRateLimitService: {
        assertAllowed: async () => {},
        recordAttempt: async () => {},
      },
    });
    revenueService = createRevenueService({ pool });
  });
});

after(async () => {
  if (!live) return;
  await withSafeFailure(async () => {
    try {
      if (rawPool) await rawPool.end();
      assert.ok(!idleFailure, "SEC3 pool failed");
    } finally {
      restoreOutbound?.();
    }
  });
});

// Each test creates its own SEC3 actor, taxonomy, products and orders. Immutable
// committed records are retained for the separately reviewed baseline restore.
async function fixture() {
  const marker = `sec3-${randomUUID().replaceAll("-", "").slice(0, 20)}`;
  const actorId = randomUUID(),
    categoryId = randomUUID(),
    brandId = randomUUID();
  const customer = {
    fullName: "SEC3 Guest",
    phone: "70123456",
    email: `${marker}@example.test`,
    address: "SEC3 Main Street 10",
    area: "Beirut",
  };
  const productService = createCatalogProductService({ pool });
  const inventoryService = createInventoryService({ pool });
  await pool.query(
    "INSERT INTO admin_users(id,name,username,email,role) VALUES($1,'SEC3 Fixture',$2,$3,'admin')",
    [actorId, marker, customer.email]
  );
  await pool.query(
    `INSERT INTO catalog_categories
     (id,name,parent_id,display_order,created_by_user_id,updated_by_user_id)
     VALUES($1,$2,NULL,96,$3,$3)`,
    [categoryId, marker, actorId]
  );
  await pool.query(
    "INSERT INTO catalog_brands(id,name,created_by_user_id,updated_by_user_id) VALUES($1,$2,$3,$3)",
    [brandId, marker, actorId]
  );
  await pool.query(
    `INSERT INTO store_details
     (id,support_email,business_phone,instagram_url,order_notification_email,
      beirut_delivery_fee_cents,outside_beirut_delivery_fee_cents,updated_by)
     VALUES(1,'sec3@example.test','+9611000000',NULL,'sec3@example.test',500,800,$1)
     ON CONFLICT(id) DO NOTHING`,
    [actorId]
  );
  async function addImage(productId, label) {
    await pool.query(
      `INSERT INTO product_images
          (id,product_id,main_storage_key,thumbnail_storage_key,media_type,
           main_width,main_height,main_byte_size,thumbnail_width,thumbnail_height,
           thumbnail_byte_size,alt_text,display_order,created_by_user_id,updated_by_user_id)
         VALUES($1,$2,$3,$4,'image/webp',800,800,100,320,320,50,$5,0,$6,$6)`,
      [
        randomUUID(),
        productId,
        `${productId}/main.webp`,
        `${productId}/thumbnail.webp`,
        `${label} image`,
        actorId,
      ]
    );
  }

  async function seedSimple(label, sku, stock, setType = "none") {
    let product = await productService.createProduct(
      {
        name: `${label} ${marker}`,
        brandId,
        categoryId,
        description: `${label} description.`,
        basePriceCents: 3000,
        simpleSalePriceCents: 2500,
        sellableMode: "simple",
        setType,
        simpleSku: `${sku}-${marker}`.toUpperCase(),
      },
      actorId
    );
    await addImage(product.id, label);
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

  async function seedCustomSet(label, groups) {
    let product = await productService.createProduct(
      {
        name: `${label} ${marker}`,
        brandId,
        categoryId,
        description: `${label} description.`,
        basePriceCents: null,
        sellableMode: "simple",
        setType: "custom",
      },
      actorId
    );
    await addImage(product.id, label);
    const configured = await productService.replaceSetConfiguration(
      product.id,
      {
        version: product.version,
        setType: "custom",
        groups,
        pricing: {
          mode: "automatic",
          discountBasisPoints: null,
          manualPriceCents: null,
        },
      },
      actorId
    );
    product = await productService.transitionProduct(
      product.id,
      "activate",
      configured.version,
      actorId
    );
    return productService.getProduct(product.id);
  }

  return { actorId, customer, seedSimple, seedCustomSet };
}

async function inventoryState(productId) {
  return (
    await pool.query(
      `SELECT
      (SELECT to_jsonb(level) FROM simple_inventory_levels level WHERE product_id=$1) AS inventory,
      (SELECT jsonb_agg(entry ORDER BY id) FROM inventory_history entry WHERE product_id=$1) AS history,
      (SELECT jsonb_agg(entry ORDER BY id) FROM order_inventory_allocations entry WHERE product_id=$1) AS allocations`,
      [productId]
    )
  ).rows[0];
}

async function placeAndPay() {
  const { actorId, customer, seedSimple } = await fixture();
  const product = await seedSimple("Refund Product", "REFUND", 10);
  const placed = await orderService.placeOrder(
    {
      items: [{ slug: product.slug, quantity: 2, selections: [] }],
      customer,
      deliveryArea: "beirut",
      paymentMethod: "cash_on_delivery",
    },
    randomUUID(),
    "127.0.0.1"
  );
  const persisted = (
    await pool.query("SELECT id,version FROM orders WHERE tracking_id=$1", [
      placed.order.trackingId,
    ])
  ).rows[0];
  const orderId = persisted.id;
  let version = persisted.version;
  for (const status of ["confirmed", "out_for_delivery", "delivered"]) {
    const result = await orderService.updateStatus(
      orderId,
      { expectedVersion: version, status },
      actorId
    );
    version = result.order.version;
  }
  await orderService.updatePayment(
    orderId,
    { expectedVersion: version, status: "paid" },
    actorId
  );
  const month = (
    await pool.query(
      "SELECT to_char(occurred_at AT TIME ZONE 'Asia/Beirut','YYYY-MM') AS month FROM transactions WHERE order_id=$1 AND type='payment'",
      [orderId]
    )
  ).rows[0].month;
  return { orderId, actorId, productId: product.id, month };
}

async function refundState(orderId, productId) {
  const result = await pool.query(
    `SELECT
       (SELECT to_jsonb(order_row) FROM orders order_row WHERE id=$1) AS order,
       (SELECT jsonb_agg(entry ORDER BY id) FROM transactions entry WHERE order_id=$1) AS ledger,
       (SELECT jsonb_agg(entry ORDER BY id) FROM order_status_history entry WHERE order_id=$1) AS history,
       (SELECT jsonb_agg(entry ORDER BY id) FROM order_inventory_allocations entry WHERE order_id=$1) AS allocations`,
    [orderId]
  );
  return { ...result.rows[0], inventory: await inventoryState(productId) };
}

test(
  "SEC3 custom-set price race rejects a pre-lock price snapshot",
  liveOptions,
  () =>
    withSafeFailure(async () => {
      const { customer, seedSimple, seedCustomSet } = await fixture();
      const component = await seedSimple("Price Race Component", "RACE-C", 2);
      const filler = await seedSimple("Price Race Filler", "RACE-F", 2);
      const groupId = randomUUID(),
        fillerGroupId = randomUUID();
      const set = await seedCustomSet("Price Race Set", [
        {
          id: groupId,
          name: "First item",
          requiredQuantity: 1,
          choices: [{ sku: component.simpleSku }],
        },
        {
          id: fillerGroupId,
          name: "Second item",
          requiredQuantity: 1,
          choices: [{ sku: filler.simpleSku }],
        },
      ]);
      const input = {
        items: [
          {
            slug: set.slug,
            quantity: 1,
            componentSelections: [
              { groupId, sku: component.simpleSku },
              { groupId: fillerGroupId, sku: filler.simpleSku },
            ],
          },
        ],
        customer,
        deliveryArea: "beirut",
        paymentMethod: "cash_on_delivery",
      };
      const key = randomUUID();
      const before = await Promise.all([
        inventoryState(component.id),
        inventoryState(filler.id),
      ]);
      let edited = false;
      const racingService = createOrderService({
        clientUrl: "https://shop.example.test",
        pool: {
          query: (sql, values) => pool.query(sql, values),
          async connect() {
            const client = await pool.connect();
            return {
              async query(sql, values) {
                const result = await client.query(sql, values);
                if (!edited && sql.includes("FOR SHARE OF registry")) {
                  // Commit a real price edit on a second connection after discovery,
                  // before placement can acquire the component owner's lock.
                  edited = true;
                  const writer = await pool.connect();
                  try {
                    assert.notEqual(writer.processID, client.processID);
                    await writer.query("BEGIN");
                    await writer.query("SET LOCAL lock_timeout='5s'");
                    await writer.query(
                      "UPDATE catalog_products SET simple_sale_price_cents=2800,version=version+1 WHERE id=$1",
                      [component.id]
                    );
                    await writer.query("COMMIT");
                  } catch (error) {
                    await writer.query("ROLLBACK");
                    throw error;
                  } finally {
                    writer.release();
                  }
                }
                return result;
              },
              release: () => client.release(),
            };
          },
        },
        emailDeliveryService,
        orderRateLimitService: {
          assertAllowed: async () => {},
          recordAttempt: async () => {},
        },
      });
      await assert.rejects(
        racingService.placeOrder(input, key, "127.0.0.9"),
        (error) => error.code === "ORDER_CART_CHANGED"
      );
      assert.equal(edited, true);
      assert.equal(
        (
          await pool.query("SELECT id FROM orders WHERE idempotency_key=$1", [
            key,
          ])
        ).rowCount,
        0
      );
      assert.deepEqual(
        await Promise.all([
          inventoryState(component.id),
          inventoryState(filler.id),
        ]),
        before,
        "a changed price leaves both component inventories and allocations untouched"
      );
      const retry = await orderService.placeOrder(input, key, "127.0.0.9");
      assert.equal(retry.replayed, false);
      assert.equal(retry.order.subtotalCents, 5300);
      assert.equal(retry.order.totalCents, 5300 + retry.order.deliveryFeeCents);
      assert.equal(retry.order.items[0].unitPriceCents, 5300);
    })
);

test(
  "SEC3 concurrent refunds persist one reversal and one revenue subtraction",
  liveOptions,
  () =>
    withSafeFailure(async () => {
      const { orderId, actorId, productId, month } = await placeAndPay();
      const before = await refundState(orderId, productId);
      const revenueBefore = await revenueService.getMonthlyRevenue({ month });
      const outcomes = await Promise.allSettled([
        orderService.refundOrder(
          orderId,
          { expectedVersion: before.order.version },
          actorId
        ),
        orderService.refundOrder(
          orderId,
          { expectedVersion: before.order.version },
          actorId
        ),
      ]);
      assert.equal(
        outcomes.filter((outcome) => outcome.status === "fulfilled").length,
        1
      );
      assert.equal(
        outcomes.find((outcome) => outcome.status === "rejected").reason.code,
        "ORDER_CONFLICT"
      );
      const after = await refundState(orderId, productId);
      const revenueAfter = await revenueService.getMonthlyRevenue({ month });
      const refunds = after.ledger.filter((entry) => entry.type === "refund");
      assert.equal(after.ledger.length, 2);
      assert.equal(refunds.length, 1);
      assert.equal(refunds[0].related_transaction_id, before.ledger[0].id);
      assert.equal(refunds[0].amount_cents, before.ledger[0].amount_cents);
      assert.equal(refunds[0].subtotal_cents, before.ledger[0].subtotal_cents);
      assert.equal(
        BigInt(revenueBefore.summary.revenueCents) -
          BigInt(revenueAfter.summary.revenueCents),
        BigInt(before.order.subtotal_cents)
      );
      assert.equal(
        BigInt(revenueAfter.summary.refundCents) -
          BigInt(revenueBefore.summary.refundCents),
        BigInt(before.order.subtotal_cents)
      );
      // Refund leaves fulfilment unchanged: the Order keeps the fulfilment
      // status it actually reached (orderService.js's refundOrder leaves
      // `status` untouched by design), so it stays "delivered" here, never
      // "refunded" -- only payment_status moves.
      assert.equal(after.order.status, "delivered");
      assert.equal(after.order.payment_status, "refunded");
      assert.equal(after.order.version, before.order.version + 1);
      // One new history row: refundOrder writes exactly one
      // order_status_history entry (event_type='payment_status'). The
      // losing concurrent attempt throws ORDER_CONFLICT before any INSERT
      // and rolls back, so it contributes nothing.
      assert.equal(after.history.length, before.history.length + 1);
      // The delivered fixture returns its two units exactly once.
      assert.equal(after.order.inventory_status, "restocked");
      assert.ok(after.order.inventory_restocked_at);
      const returned = after.inventory.history.filter(
        (entry) => entry.source === "refund_return"
      );
      assert.equal(returned.length, 1);
      assert.equal(returned[0].on_hand_change, 2);
      assert.equal(returned[0].reserved_change, 0);
      assert.equal(returned[0].source_reference_id, orderId);
      assert.equal(returned[0].actor_user_id, actorId);
      assert.deepEqual(
        after.inventory.history.filter((entry) => entry.id !== returned[0].id),
        before.inventory.history
      );
      assert.deepEqual(after.inventory.inventory, {
        ...before.inventory.inventory,
        on_hand_quantity: before.inventory.inventory.on_hand_quantity + 2,
        available_quantity: before.inventory.inventory.available_quantity + 2,
        version: before.inventory.inventory.version + 1,
        last_history_id: returned[0].id,
        updated_by_user_id: actorId,
        updated_at: after.inventory.inventory.updated_at,
      });
      assert.equal(before.allocations.length, 1);
      assert.equal(before.allocations[0].state, "consumed");
      assert.deepEqual(after.allocations, [
        {
          ...before.allocations[0],
          state: "restocked",
          reversal_history_id: returned[0].id,
          updated_at: after.allocations[0].updated_at,
        },
      ]);
      assert.deepEqual(after.inventory.allocations, after.allocations);
      await assert.rejects(
        orderService.refundOrder(
          orderId,
          { expectedVersion: after.order.version },
          actorId
        ),
        (error) => error.code === "INVALID_REFUND_TRANSITION"
      );
      assert.deepEqual(await refundState(orderId, productId), after);
      assert.deepEqual(
        await revenueService.getMonthlyRevenue({ month }),
        revenueAfter
      );
    })
);

test(
  "SEC3 refund rollback preserves order ledger history revenue and inventory",
  liveOptions,
  () =>
    withSafeFailure(async () => {
      const { orderId, actorId, productId, month } = await placeAndPay();
      const before = await refundState(orderId, productId);
      const revenueBefore = await revenueService.getMonthlyRevenue({ month });
      const sentinel = new Error("SEC3 synthetic pre-commit refund failure");
      const failingService = createOrderService({
        clientUrl: "https://shop.example.test",
        pool: {
          query: (sql, values) => pool.query(sql, values),
          async connect() {
            const client = await pool.connect();
            return {
              async query(sql, values) {
                // All refund writes have completed on this client: restock,
                // Order, ledger, payment history, audit and email queue.
                // Throw before sending COMMIT; production rolls back this client.
                if (sql === "COMMIT") throw sentinel;
                return client.query(sql, values);
              },
              release: () => client.release(),
            };
          },
        },
        emailDeliveryService,
      });
      await assert.rejects(
        failingService.refundOrder(
          orderId,
          { expectedVersion: before.order.version },
          actorId
        ),
        (error) => error === sentinel
      );
      assert.deepEqual(await refundState(orderId, productId), before);
      assert.deepEqual(
        await revenueService.getMonthlyRevenue({ month }),
        revenueBefore
      );
    })
);
