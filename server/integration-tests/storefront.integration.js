import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { config as loadEnvironment } from "dotenv";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { createCatalogImageService } from "../services/catalogImageService.js";
import { createCatalogProductService } from "../services/catalogProductService.js";
import { createInventoryService } from "../services/inventoryService.js";
import { createStorefrontCartService } from "../services/storefrontCartService.js";
import { createStorefrontService } from "../services/storefrontService.js";
import { createOrderService } from "../services/orderService.js";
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
  process.env.CONFIRM_DISPOSABLE_DATABASE !== REQUIRED_DATABASE ||
  process.env.TEST_DB_USER !== REQUIRED_ROLE
)
  throw new Error("Disposable database safety identity is missing or invalid");

const databaseUrl = {
    host: process.env.TEST_DB_HOST,
    port: Number(process.env.TEST_DB_PORT),
    database: process.env.TEST_DB_NAME,
    user: process.env.TEST_DB_USER,
    password: process.env.TEST_DB_PASSWORD,
  },
  migrationsDirectory = fileURLToPath(
    new URL("../db/migrations", import.meta.url)
  ),
  pool = new pg.Pool(databaseUrl);

function transactionalPool(client) {
  let sequence = 0;
  let queue = Promise.resolve();
  const lifecycle = [];
  const query = (...args) => {
    const result = queue.then(() => client.query(...args));
    queue = result.catch(() => {});
    return result;
  };
  return {
    lifecycle,
    query,
    async connect() {
      let savepoint = null;
      return {
        async query(sql, values) {
          const command = String(sql).trim().toUpperCase();
          if (command.startsWith("BEGIN")) {
            savepoint = `storefront_gate4_${++sequence}`;
            lifecycle.push("BEGIN");
            await query(`SAVEPOINT ${savepoint}`);
            return query("SET CONSTRAINTS ALL DEFERRED");
          }
          if (command === "COMMIT") {
            lifecycle.push("COMMIT");
            const current = savepoint;
            savepoint = null;
            return query(`RELEASE SAVEPOINT ${current}`);
          }
          if (command === "ROLLBACK") {
            lifecycle.push("ROLLBACK");
            const current = savepoint;
            savepoint = null;
            await query(`ROLLBACK TO SAVEPOINT ${current}`);
            return query(`RELEASE SAVEPOINT ${current}`);
          }
          return query(sql, values);
        },
        release() {
          lifecycle.push("RELEASE");
        },
      };
    },
  };
}

function memoryImageStorage() {
  const files = new Map();
  return {
    files,
    initialize: async () => {},
    put: async (key, body) => files.set(key, Buffer.from(body)),
    read: async (key) => {
      if (!files.has(key)) {
        const error = new Error("missing");
        error.code = "IMAGE_STORAGE_NOT_FOUND";
        throw error;
      }
      return files.get(key);
    },
    delete: async (key) => files.delete(key),
    exists: async (key) => files.has(key),
  };
}

async function insertImage(db, storage, productId, actorId, label) {
  const id = randomUUID();
  const mainKey = `${id}/main.webp`;
  const thumbnailKey = `${id}/thumbnail.webp`;
  await storage.put(mainKey, Buffer.from(`main-${label}`));
  await storage.put(thumbnailKey, Buffer.from(`thumbnail-${label}`));
  await db.query(
    `INSERT INTO product_images
      (id,product_id,main_storage_key,thumbnail_storage_key,media_type,
       main_width,main_height,main_byte_size,thumbnail_width,thumbnail_height,
       thumbnail_byte_size,alt_text,display_order,created_by_user_id,updated_by_user_id)
     VALUES($1,$2,$3,$4,'image/webp',800,800,100,320,320,50,$5,0,$6,$6)`,
    [id, productId, mainKey, thumbnailKey, `${label} image`, actorId]
  );
  return id;
}

function assertPublic(value) {
  const forbidden = new Set([
    "availableQuantity",
    "lowStockThreshold",
    "auditEvents",
    "createdByUserId",
    "updatedByUserId",
    "orderNotificationEmail",
    "mainStorageKey",
    "thumbnailStorageKey",
    "storageKey",
  ]);
  const visit = (item) => {
    if (!item || typeof item !== "object") return;
    for (const [key, child] of Object.entries(item)) {
      assert.equal(forbidden.has(key), false, `private field exposed: ${key}`);
      visit(child);
    }
  };
  visit(value);
}

// Head-agnostic: the head is whatever is on disk, so a new migration never
// requires editing this suite.
async function migrationFileCount() {
  return (await readdir(migrationsDirectory, { withFileTypes: true })).filter(
    (entry) => entry.isFile() && /^\d+_[a-z0-9_]+[.]js$/i.test(entry.name)
  ).length;
}

test("current schema supports sanitized storefront, Cart, Checkout, and image reads", async () => {
  await runner({
    databaseUrl,
    dir: migrationsDirectory,
    migrationsTable: "pgmigrations",
    direction: "up",
    checkOrder: true,
    verbose: false,
  });
  const identity = await pool.query(
    "SELECT current_database() database_name,current_user role_name"
  );
  assert.deepEqual(identity.rows[0], {
    database_name: REQUIRED_DATABASE,
    role_name: REQUIRED_ROLE,
  });
  assert.equal(
    (await pool.query("SELECT count(*)::integer count FROM pgmigrations"))
      .rows[0].count,
    await migrationFileCount()
  );

  const marker = `gate4-${randomUUID().slice(0, 8)}`;
  const client = await pool.connect();
  const storage = memoryImageStorage();
  try {
    await client.query("BEGIN");
    const db = transactionalPool(client);
    const actorId = randomUUID();
    const parentCategoryId = randomUUID();
    const childCategoryId = randomUUID();
    const brandId = randomUUID();
    await db.query(
      "INSERT INTO admin_users(id,name,username,email,role) VALUES($1,$2,$3,$4,'admin')",
      [actorId, "Storefront Gate 4", marker, `${marker}@example.test`]
    );
    await db.query(
      `INSERT INTO catalog_categories
        (id,name,parent_id,display_order,created_by_user_id,updated_by_user_id)
       VALUES($1,$2,NULL,90,$5,$5),($3,$4,$1,0,$5,$5)`,
      [
        parentCategoryId,
        `Gate Parent ${marker}`,
        childCategoryId,
        `Gate Child ${marker}`,
        actorId,
      ]
    );
    await db.query(
      `INSERT INTO catalog_brands(id,name,created_by_user_id,updated_by_user_id)
       VALUES($1,$2,$3,$3)`,
      [brandId, `Gate Brand ${marker}`, actorId]
    );
    await db.query(
      `INSERT INTO store_details
        (id,support_email,business_phone,instagram_url,order_notification_email,
         beirut_delivery_fee_cents,outside_beirut_delivery_fee_cents,updated_by)
       VALUES(1,'public@example.test','+9611000000','https://instagram.com/cosmicgate',
              'private@example.test',500,800,$1)
       ON CONFLICT(id) DO UPDATE SET support_email=EXCLUDED.support_email,
         business_phone=EXCLUDED.business_phone,instagram_url=EXCLUDED.instagram_url,
         order_notification_email=EXCLUDED.order_notification_email,
         beirut_delivery_fee_cents=EXCLUDED.beirut_delivery_fee_cents,
         outside_beirut_delivery_fee_cents=EXCLUDED.outside_beirut_delivery_fee_cents,
         updated_by=EXCLUDED.updated_by,updated_at=now()`,
      [actorId]
    );

    const productService = createCatalogProductService({ pool: db });
    const inventoryService = createInventoryService({ pool: db });
    const storefrontService = createStorefrontService({
      pool: db,
      random: () => 0.5,
    });
    const cartService = createStorefrontCartService({ pool: db });
    const emailDeliveryService = createEmailDeliveryService({
      pool: db,
      emailProvider: { send: async () => ({ providerMessageId: "unused" }) },
      payloadCrypto: createEmailPayloadCrypto(
        Buffer.alloc(32, 31).toString("base64")
      ),
    });
    const orderService = createOrderService({
      clientUrl: "https://shop.example.test",
      pool: db,
      emailDeliveryService,
      orderRateLimitService: {
        assertAllowed: async () => {},
        recordAttempt: async () => {},
      },
    });
    const imageService = createCatalogImageService({
      pool: db,
      imageStorage: storage,
    });
    const productIds = [];
    const images = new Map();

    async function createSimple({
      name,
      sku,
      setType = "none",
      featured = false,
      stock = 6,
    }) {
      let product = await productService.createProduct(
        {
          name: `${name} ${marker}`,
          brandId,
          categoryId: childCategoryId,
          description: `${name} public description.`,
          basePriceCents: 3000,
          simpleSalePriceCents: 2500,
          sellableMode: "simple",
          setType,
          simpleSku: `${sku}-${marker}`.toUpperCase(),
          isFeatured: featured,
        },
        actorId
      );
      productIds.push(product.id);
      images.set(
        product.id,
        await insertImage(db, storage, product.id, actorId, name)
      );
      if (setType !== "custom") {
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
      }
      return productService.getProduct(product.id);
    }

    const simple = await createSimple({
      name: "Simple",
      sku: "G4-SIMPLE",
      featured: true,
    });
    const componentA = await createSimple({
      name: "Component A",
      sku: "G4-COMP-A",
      stock: 8,
    });
    const componentB = await createSimple({
      name: "Component B",
      sku: "G4-COMP-B",
      stock: 8,
    });
    const ready = await createSimple({
      name: "Ready Set",
      sku: "G4-READY",
      setType: "ready",
      stock: 3,
    });
    const zeroStock = await createSimple({
      name: "Zero Stock",
      sku: "G4-ZERO",
      stock: 0,
    });

    let custom = await productService.createProduct(
      {
        name: `Custom Set ${marker}`,
        brandId,
        categoryId: childCategoryId,
        description: "Custom Set public description.",
        basePriceCents: null,
        sellableMode: "simple",
        setType: "custom",
      },
      actorId
    );
    productIds.push(custom.id);
    images.set(
      custom.id,
      await insertImage(db, storage, custom.id, actorId, "Custom Set")
    );
    const customGroupA = randomUUID();
    const customGroupB = randomUUID();
    const customConfiguration = await productService.replaceSetConfiguration(
      custom.id,
      {
        version: custom.version,
        setType: "custom",
        groups: [
          {
            id: customGroupA,
            name: "Choose first item",
            requiredQuantity: 1,
            choices: [{ sku: componentA.simpleSku }],
          },
          {
            id: customGroupB,
            name: "Choose second item",
            requiredQuantity: 2,
            choices: [{ sku: componentB.simpleSku }],
          },
        ],
        pricing: {
          mode: "automatic",
          discountBasisPoints: null,
          manualPriceCents: null,
        },
      },
      actorId
    );
    custom = await productService.transitionProduct(
      custom.id,
      "activate",
      customConfiguration.version,
      actorId
    );
    custom = await productService.getProduct(custom.id);

    let configurable = await productService.createProduct(
      {
        name: `Configurable ${marker}`,
        brandId,
        categoryId: childCategoryId,
        description: "Configurable public description.",
        basePriceCents: 3000,
        sellableMode: "configurable",
      },
      actorId
    );
    productIds.push(configurable.id);
    const optionTypeId = randomUUID();
    const optionValueId = randomUUID();
    const variantId = randomUUID();
    const configuration = await productService.replaceConfiguration(
      configurable.id,
      {
        version: configurable.version,
        optionTypes: [
          {
            id: optionTypeId,
            name: "Finish",
            values: [
              { id: optionValueId, value: "Glow", priceAdjustmentCents: 500 },
            ],
          },
        ],
        variants: [
          {
            id: variantId,
            sku: `G4-CONFIG-${marker}`.toUpperCase(),
            regularPriceCents: 3500,
            salePriceCents: 3200,
            isRegularPriceOverridden: false,
            optionValueIds: [optionValueId],
          },
        ],
      },
      actorId
    );
    images.set(
      configurable.id,
      await insertImage(db, storage, configurable.id, actorId, "Configurable")
    );
    configurable = await productService.transitionProduct(
      configurable.id,
      "activate",
      configuration.version,
      actorId
    );
    await inventoryService.adjustInventory(
      variantId,
      {
        requestId: randomUUID(),
        quantityChange: 5,
        reason: "new_stock_received",
      },
      actorId
    );
    configurable = await productService.getProduct(configurable.id);

    const draft = await productService.createProduct(
      {
        name: `Draft ${marker}`,
        brandId,
        categoryId: childCategoryId,
        description: "Draft fixture.",
        basePriceCents: 1000,
        sellableMode: "simple",
        simpleSku: `G4-DRAFT-${marker}`.toUpperCase(),
      },
      actorId
    );
    productIds.push(draft.id);
    images.set(
      draft.id,
      await insertImage(db, storage, draft.id, actorId, "Draft")
    );

    const landing = await storefrontService.getLanding();
    assert(
      landing.categories.some(({ name }) => name === `Gate Parent ${marker}`)
    );
    assert(
      landing.categories.some(({ name }) => name === `Gate Child ${marker}`)
    );
    assert(landing.brands.some(({ name }) => name === `Gate Brand ${marker}`));
    assert(landing.featuredProducts.some(({ slug }) => slug === simple.slug));
    assert(landing.discoveryProducts.length > 0);
    assert(landing.heroSlides.some(({ slug }) => slug === configurable.slug));
    assert(landing.heroSlides.length <= 5);
    assert.deepEqual(landing.storeDetails, {
      supportEmail: "public@example.test",
      businessPhone: "+9611000000",
      instagramUrl: "https://instagram.com/cosmicgate",
    });
    assertPublic(landing);

    const parentSlug = landing.categories.find(
      ({ name }) => name === `Gate Parent ${marker}`
    ).slug;
    const brandSlug = landing.brands.find(
      ({ name }) => name === `Gate Brand ${marker}`
    ).slug;
    const shop = await storefrontService.getProducts({
      category: parentSlug,
      brand: brandSlug,
      sort: "price-asc",
      page: "1",
      limit: "2",
    });
    assert.equal(shop.products.length, 2);
    assert(shop.pagination.total >= 6);
    assert.equal(
      shop.pagination.totalPages,
      Math.ceil(shop.pagination.total / 2)
    );
    assert(
      shop.products[0].minimumPriceCents <= shop.products[1].minimumPriceCents
    );
    assertPublic(shop);

    for (const product of [simple, configurable, ready, custom]) {
      const detail = await storefrontService.getProduct(product.slug);
      assert.equal(detail.product.slug, product.slug);
      assertPublic(detail);
      if (product.id === configurable.id) {
        assert.equal(detail.product.optionTypes.length, 1);
        assert.equal(detail.product.variations.length, 1);
      }
      if (product.id === custom.id) {
        assert.equal(detail.product.setComponents.length, 0);
        assert.equal(detail.product.customSetGroups.length, 2);
      }
    }

    const beforeWrites = await db.query(
      `SELECT
        (SELECT count(*)::integer FROM inventory_history
          WHERE product_id_snapshot=ANY($1::uuid[])) history_count,
        (SELECT COALESCE(sum(on_hand_quantity),0)::integer FROM simple_inventory_levels
          WHERE product_id=ANY($1::uuid[])) simple_stock,
        (SELECT COALESCE(sum(level.on_hand_quantity),0)::integer FROM inventory_levels level
          JOIN product_variants variant ON variant.id=level.variant_id
          WHERE variant.product_id=ANY($1::uuid[])) variant_stock`,
      [productIds]
    );
    const references = [
      { slug: simple.slug, quantity: 1, selections: [] },
      {
        slug: configurable.slug,
        quantity: 1,
        selections: [{ optionTypeId, optionValueId }],
      },
      { slug: ready.slug, quantity: 1, selections: [] },
      {
        slug: custom.slug,
        quantity: 1,
        selections: [],
        componentSelections: [
          { groupId: customGroupA, sku: componentA.simpleSku },
          { groupId: customGroupB, sku: componentB.simpleSku },
        ],
      },
    ];
    const cart = await cartService.validateCart({ items: references });
    assert.equal(cart.items.length, 4);
    assert(cart.items.every(({ status }) => status === "valid"));
    assert.equal(cart.items[0].effectiveQuantity, 1);
    assert.equal(cart.items[0].quantityAdjusted, false);
    assert.equal(
      cart.subtotalCents,
      cart.items.reduce((sum, item) => sum + item.lineTotalCents, 0)
    );
    assertPublic(cart);
    const unavailable = await cartService.validateCart({
      items: [
        { slug: draft.slug, quantity: 1, selections: [] },
        { slug: zeroStock.slug, quantity: 1, selections: [] },
      ],
    });
    assert.equal(unavailable.allPurchasable, false);
    assert(unavailable.items.every(({ status }) => status === "unavailable"));
    // simple has 6 on hand: a forged quantity above that is refused outright,
    // never silently clamped down to the real count.
    const oversold = await cartService.validateCart({
      items: [{ slug: simple.slug, quantity: 99, selections: [] }],
    });
    assert.equal(oversold.allPurchasable, false);
    assert.equal(oversold.items[0].status, "unavailable");
    assert.equal(oversold.items[0].code, "CART_QUANTITY_EXCEEDS_AVAILABLE");
    assert.equal(oversold.items[0].effectiveQuantity, null);
    assert.equal(oversold.items[0].lineTotalCents, null);
    assert.equal(oversold.items[0].quantityAdjusted, false);
    assertPublic(oversold);

    const customer = {
      fullName: "  Cosmic Guest  ",
      phone: "70 123-456",
      email: "  GUEST@EXAMPLE.TEST ",
      address: "  Main Street 10  ",
      area: "  Beirut  ",
      notes: "  Door  ",
    };
    const checkout = await cartService.validateCheckout({
      items: references.slice(0, 1),
      customer,
      deliveryArea: "beirut",
      paymentMethod: "cash_on_delivery",
    });
    assert.equal(checkout.customer.email, "guest@example.test");
    assert.equal(checkout.deliveryFeeCents, 500);
    assert.equal(checkout.totalCents, checkout.subtotalCents + 500);
    assert.equal(checkout.readyToPlace, true);
    const outside = await cartService.validateCheckout({
      items: references.slice(1, 2),
      customer,
      deliveryArea: "outside_beirut",
      paymentMethod: "whish",
    });
    assert.equal(outside.deliveryFeeCents, 800);
    assert.equal(outside.totalCents, outside.subtotalCents + 800);
    assert.equal(outside.readyToPlace, true);
    const staleCheckout = await cartService.validateCheckout({
      items: [{ slug: draft.slug, quantity: 1, selections: [] }],
      customer,
      deliveryArea: "beirut",
      paymentMethod: "whish",
    });
    assert.equal(staleCheckout.readyToPlace, false);
    assertPublic(checkout);
    assertPublic(outside);

    const afterWrites = await db.query(
      `SELECT
        (SELECT count(*)::integer FROM inventory_history
          WHERE product_id_snapshot=ANY($1::uuid[])) history_count,
        (SELECT COALESCE(sum(on_hand_quantity),0)::integer FROM simple_inventory_levels
          WHERE product_id=ANY($1::uuid[])) simple_stock,
        (SELECT COALESCE(sum(level.on_hand_quantity),0)::integer FROM inventory_levels level
          JOIN product_variants variant ON variant.id=level.variant_id
          WHERE variant.product_id=ANY($1::uuid[])) variant_stock`,
      [productIds]
    );
    assert.deepEqual(afterWrites.rows[0], beforeWrites.rows[0]);

    const orderItems = references.map((reference) => ({
      ...reference,
      quantity: 1,
    }));
    const placement = {
      items: orderItems,
      customer,
      deliveryArea: "beirut",
      paymentMethod: "cash_on_delivery",
    };
    const idempotencyKey = randomUUID();
    const placed = await orderService.placeOrder(
      placement,
      idempotencyKey,
      "127.0.0.1"
    );
    assert.equal(placed.replayed, false);
    assert.match(placed.order.trackingId, /^CB-[0-9A-HJKMNP-TV-Z]{20}$/);
    assert.equal(placed.order.items.length, 4);
    assert.equal(placed.order.status, "placed");
    assert.equal(placed.order.paymentStatus, "pending");
    assertPublic(placed);
    assert.equal(JSON.stringify(placed).includes("G4-SIMPLE"), false);
    const replayed = await orderService.placeOrder(
      placement,
      idempotencyKey,
      "127.0.0.1"
    );
    assert.equal(replayed.replayed, true);
    assert.deepEqual(replayed.order, placed.order);
    await assert.rejects(
      orderService.placeOrder(
        { ...placement, deliveryArea: "outside_beirut" },
        idempotencyKey,
        "127.0.0.1"
      ),
      (error) => error.code === "IDEMPOTENCY_CONFLICT"
    );
    await assert.rejects(
      orderService.placeOrder(
        { ...placement, paymentMethod: "whish" },
        randomUUID(),
        "127.0.0.1"
      ),
      (error) => error.code === "PAYMENT_METHOD_UNAVAILABLE"
    );
    const persistedOrder = await db.query(
      "SELECT id,version FROM orders WHERE tracking_id=$1",
      [placed.order.trackingId]
    );
    const orderId = persistedOrder.rows[0].id;
    const listed = await orderService.listOrders({ page: "1", limit: "10" });
    assert(listed.orders.some(({ id }) => id === orderId));
    const detail = await orderService.getOrder(orderId);
    assert.equal(detail.items.length, 4);
    assert.equal(detail.components.length, 2);
    const customSnapshot = await db.query(
      `SELECT sku_snapshot,set_type_snapshot,pricing_mode_snapshot,
              calculated_component_total_cents
         FROM order_items
        WHERE order_id=$1 AND set_type_snapshot='custom'`,
      [orderId]
    );
    assert.deepEqual(customSnapshot.rows, [
      {
        sku_snapshot: null,
        set_type_snapshot: "custom",
        pricing_mode_snapshot: "automatic",
        calculated_component_total_cents: 7500,
      },
    ]);
    let lifecycle = await orderService.updateStatus(
      orderId,
      { expectedVersion: persistedOrder.rows[0].version, status: "confirmed" },
      actorId
    );
    lifecycle = await orderService.updateStatus(
      orderId,
      {
        expectedVersion: lifecycle.order.version,
        status: "out_for_delivery",
      },
      actorId
    );
    lifecycle = await orderService.updateStatus(
      orderId,
      {
        expectedVersion: lifecycle.order.version,
        status: "denied",
        reason: "Synthetic denial",
      },
      actorId
    );
    assert.equal(lifecycle.order.inventoryStatus, "restocked");
    await assert.rejects(
      orderService.updateStatus(
        orderId,
        { expectedVersion: lifecycle.order.version, status: "denied" },
        actorId
      ),
      (error) => error.code === "INVALID_ORDER_TRANSITION"
    );
    const orderWrites = await db.query(
      `SELECT
        (SELECT count(*)::integer FROM orders WHERE id=$1) orders,
        (SELECT count(*)::integer FROM order_inventory_allocations WHERE order_id=$1) allocations,
        (SELECT count(*)::integer FROM inventory_history WHERE source='order_placement' AND source_reference_id=$1::text) placements,
        (SELECT count(*)::integer FROM inventory_history WHERE source='order_denial_return' AND source_reference_id=$1::text) returns,
        (SELECT count(*)::integer FROM email_deliveries WHERE source_reference_type='order' AND source_reference_id=$1::text) emails,
        (SELECT bool_and(payload_ciphertext IS NOT NULL)
           FROM email_deliveries WHERE source_reference_type='order' AND source_reference_id=$1::text) email_secure,
        (SELECT string_agg(DISTINCT message_type, ',' ORDER BY message_type)
           FROM email_deliveries WHERE source_reference_type='order' AND source_reference_id=$1::text) email_types`,
      [orderId]
    );
    assert.deepEqual(orderWrites.rows[0], {
      orders: 1,
      allocations: 5,
      placements: 5,
      returns: 5,
      // A placed Order enqueues the customer confirmation and the private
      // business notification.
      emails: 2,
      // Every delivery is encrypted, the internal one included. This now
      // checks encryption for all rows rather than only the customer message.
      email_secure: true,
      email_types: "internal_new_order,order_confirmation",
    });
    const restoredStock = await db.query(
      `SELECT
        (SELECT COALESCE(sum(on_hand_quantity),0)::integer FROM simple_inventory_levels
          WHERE product_id=ANY($1::uuid[])) simple_stock,
        (SELECT COALESCE(sum(level.on_hand_quantity),0)::integer FROM inventory_levels level
          JOIN product_variants variant ON variant.id=level.variant_id
          WHERE variant.product_id=ANY($1::uuid[])) variant_stock`,
      [productIds]
    );
    assert.equal(
      restoredStock.rows[0].simple_stock,
      afterWrites.rows[0].simple_stock
    );
    assert.equal(
      restoredStock.rows[0].variant_stock,
      afterWrites.rows[0].variant_stock
    );
    const cod = await orderService.placeOrder(
      {
        ...placement,
        items: [{ slug: simple.slug, quantity: 1, selections: [] }],
        deliveryArea: "outside_beirut",
      },
      randomUUID(),
      "127.0.0.2"
    );
    const codRow = await db.query(
      "SELECT id,version FROM orders WHERE tracking_id=$1",
      [cod.order.trackingId]
    );
    let codState = await orderService.updateStatus(
      codRow.rows[0].id,
      { expectedVersion: codRow.rows[0].version, status: "confirmed" },
      actorId
    );
    codState = await orderService.updateStatus(
      codRow.rows[0].id,
      { expectedVersion: codState.order.version, status: "out_for_delivery" },
      actorId
    );
    await assert.rejects(
      orderService.updatePayment(
        codRow.rows[0].id,
        { expectedVersion: codState.order.version, status: "paid" },
        actorId
      ),
      (error) => error.code === "INVALID_PAYMENT_TRANSITION"
    );
    codState = await orderService.updateStatus(
      codRow.rows[0].id,
      { expectedVersion: codState.order.version, status: "delivered" },
      actorId
    );
    const paid = await orderService.updatePayment(
      codRow.rows[0].id,
      {
        expectedVersion: codState.order.version,
        status: "paid",
        externalReference: "driver-remittance-test",
      },
      actorId
    );
    assert.equal(paid.order.paymentStatus, "paid");
    assert.equal(paid.order.inventoryStatus, "consumed");
    await assert.rejects(
      orderService.updateStatus(
        codRow.rows[0].id,
        { expectedVersion: paid.order.version, status: "refunded" },
        actorId
      ),
      (error) => error.code === "REFUND_DEFERRED"
    );
    // The Transactions ledger now exists (migration 015), but a denied Order
    // must still never produce a financial event, and no payments table has
    // been introduced.
    const absentTables = await db.query(
      "SELECT to_regclass('public.payments') payments,to_regclass('public.transactions') transactions"
    );
    assert.deepEqual(absentTables.rows[0], {
      payments: null,
      transactions: "transactions",
    });
    const ledgerRows = await db.query(
      "SELECT count(*)::integer count FROM transactions WHERE order_id=$1",
      [orderId]
    );
    assert.equal(ledgerRows.rows[0].count, 0);

    assert.equal(
      (
        await imageService.readPublicImage(images.get(simple.id), "thumbnail")
      ).toString(),
      "thumbnail-Simple"
    );
    await assert.rejects(
      imageService.readPublicImage(images.get(draft.id), "thumbnail"),
      (error) => error.status === 404
    );
    await assert.rejects(
      imageService.readPublicImage(images.get(simple.id), "original"),
      (error) => error.status === 404
    );

    const lifecycleStart = db.lifecycle.length;
    await assert.rejects(
      storefrontService.getProduct(`missing-${marker}`),
      (error) => error.status === 404
    );
    assert.deepEqual(db.lifecycle.slice(lifecycleStart), [
      "BEGIN",
      "ROLLBACK",
      "RELEASE",
    ]);
    assert(db.lifecycle.includes("COMMIT"));
    assert.equal(
      db.lifecycle.filter((event) => event === "BEGIN").length,
      db.lifecycle.filter((event) => event === "RELEASE").length
    );
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
    await pool.end();
  }

  const verificationPool = new pg.Pool(databaseUrl);
  try {
    const remaining = await verificationPool.query(
      `SELECT
        (SELECT count(*)::integer FROM catalog_products WHERE name LIKE $1) products,
        (SELECT count(*)::integer FROM catalog_categories WHERE name LIKE $1) categories,
        (SELECT count(*)::integer FROM catalog_brands WHERE name LIKE $1) brands,
        (SELECT count(*)::integer FROM admin_users WHERE username=$2) users`,
      [`%${marker}%`, marker]
    );
    assert.deepEqual(remaining.rows[0], {
      products: 0,
      categories: 0,
      brands: 0,
      users: 0,
    });
  } finally {
    await verificationPool.end();
  }
});
