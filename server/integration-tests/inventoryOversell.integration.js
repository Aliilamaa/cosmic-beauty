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
import { createStorefrontCartService } from "../services/storefrontCartService.js";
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
  throw new Error("Disposable inventory database safety identity is invalid");

const databaseUrl = {
  host: process.env.TEST_DB_HOST,
  port: Number(process.env.TEST_DB_PORT),
  database: process.env.TEST_DB_NAME,
  user: process.env.TEST_DB_USER,
  password: process.env.TEST_DB_PASSWORD,
};
const pool = new pg.Pool(databaseUrl);

after(async () => {
  await pool.end();
});

async function migrate(direction, count) {
  await runner({
    databaseUrl,
    dir: fileURLToPath(new URL("../db/migrations", import.meta.url)),
    migrationsTable: "pgmigrations",
    direction,
    count,
    checkOrder: true,
    verbose: false,
  });
}

/**
 * Placed Orders are immutable and migration 014 refuses to roll back while any
 * Order exists, so the fixtures below cannot be deleted by any sanctioned
 * means. Rebuilding the schema of this explicitly disposable database is the
 * only complete teardown, and it leaves the migration-lifecycle suites that
 * run after this file with the clean database they require.
 */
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

test(
  "physical inventory can never be oversold by any sellable kind",
  { timeout: 180_000 },
  async (t) => {
    await migrate("up");
    try {
      const marker = `ovs-${randomUUID().slice(0, 8)}`;
      const actorId = "00000000-0000-4000-8000-000000000f04";
      const categoryId = randomUUID();
      const brandId = randomUUID();

      const customer = {
        fullName: "Oversell Guest",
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
        adminNotificationService: createAdminNotificationService({ pool }),
      });

      await pool.query(
        `INSERT INTO admin_users(id,name,username,email,role)
       VALUES($1,'Oversell Fixture','oversell-fixture',
              'oversell-fixture@example.test','admin')
       ON CONFLICT(id) DO NOTHING`,
        [actorId]
      );
      await pool.query(
        `INSERT INTO catalog_categories
        (id,name,parent_id,display_order,created_by_user_id,updated_by_user_id)
       VALUES($1,$2,NULL,96,$3,$3)`,
        [categoryId, `Oversell ${marker}`, actorId]
      );
      await pool.query(
        `INSERT INTO catalog_brands(id,name,created_by_user_id,updated_by_user_id)
       VALUES($1,$2,$3,$3)`,
        [brandId, `Oversell Brand ${marker}`, actorId]
      );
      await pool.query(
        `INSERT INTO store_details
        (id,support_email,business_phone,instagram_url,order_notification_email,
         beirut_delivery_fee_cents,outside_beirut_delivery_fee_cents,updated_by)
       VALUES(1,'public@example.test','+9611000000','https://instagram.com/cosmic',
              'private@example.test',500,800,$1)
       ON CONFLICT(id) DO UPDATE SET beirut_delivery_fee_cents=500,
         outside_beirut_delivery_fee_cents=800,updated_by=EXCLUDED.updated_by`,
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

      async function seedConfigurable(label, sku, stock) {
        let product = await productService.createProduct(
          {
            name: `${label} ${marker}`,
            brandId,
            categoryId,
            description: `${label} description.`,
            basePriceCents: 3000,
            sellableMode: "configurable",
          },
          actorId
        );
        const optionTypeId = randomUUID(),
          smallValueId = randomUUID(),
          largeValueId = randomUUID(),
          smallVariantId = randomUUID(),
          largeVariantId = randomUUID();
        const configured = await productService.replaceConfiguration(
          product.id,
          {
            version: product.version,
            optionTypes: [
              {
                id: optionTypeId,
                name: "Size",
                values: [
                  {
                    id: smallValueId,
                    value: "60 Gummies",
                    priceAdjustmentCents: 0,
                  },
                  {
                    id: largeValueId,
                    value: "120 Gummies",
                    priceAdjustmentCents: 500,
                  },
                ],
              },
            ],
            variants: [
              {
                id: smallVariantId,
                sku: `${sku}-60-${marker}`.toUpperCase(),
                regularPriceCents: 2500,
                salePriceCents: null,
                isRegularPriceOverridden: true,
                optionValueIds: [smallValueId],
              },
              {
                id: largeVariantId,
                sku: `${sku}-120-${marker}`.toUpperCase(),
                regularPriceCents: 3500,
                salePriceCents: null,
                isRegularPriceOverridden: true,
                optionValueIds: [largeValueId],
              },
            ],
          },
          actorId
        );
        await addImage(product.id, label);
        product = await productService.transitionProduct(
          product.id,
          "activate",
          configured.version,
          actorId
        );
        await inventoryService.adjustInventory(
          smallVariantId,
          {
            requestId: randomUUID(),
            quantityChange: stock,
            reason: "new_stock_received",
          },
          actorId
        );
        await inventoryService.adjustInventory(
          largeVariantId,
          {
            requestId: randomUUID(),
            quantityChange: 10,
            reason: "new_stock_received",
          },
          actorId
        );
        return {
          product: await productService.getProduct(product.id),
          optionTypeId,
          smallValueId,
          largeValueId,
          smallVariantId,
          largeVariantId,
        };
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

      /** On-hand for a Simple product or a Variant, whichever is asked for. */
      async function onHand({ productId, variantId }) {
        const result = variantId
          ? await pool.query(
              "SELECT on_hand_quantity FROM inventory_levels WHERE variant_id=$1",
              [variantId]
            )
          : await pool.query(
              "SELECT on_hand_quantity FROM simple_inventory_levels WHERE product_id=$1",
              [productId]
            );
        return result.rows[0]?.on_hand_quantity ?? null;
      }

      /** Every trace an Order placement would leave for one physical owner. */
      async function ledger({ productId, variantId }) {
        const result = await pool.query(
          `SELECT
          (SELECT count(*)::integer FROM order_inventory_allocations
            WHERE ($1::uuid IS NOT NULL AND product_id=$1)
               OR ($2::uuid IS NOT NULL AND variant_id=$2)) allocations,
          (SELECT count(*)::integer FROM inventory_history
            WHERE source='order_placement'
              AND (($1::uuid IS NOT NULL AND product_id=$1)
                OR ($2::uuid IS NOT NULL AND variant_id=$2))) placements`,
          [productId ?? null, variantId ?? null]
        );
        return {
          ...result.rows[0],
          onHand: await onHand({ productId, variantId }),
        };
      }

      function place(items) {
        return orderService.placeOrder(
          {
            items,
            customer,
            deliveryArea: "beirut",
            paymentMethod: "cash_on_delivery",
          },
          randomUUID(),
          "127.0.0.9"
        );
      }

      const rejected = (error) =>
        ["ORDER_STOCK_CONFLICT", "ORDER_CART_CHANGED"].includes(error.code);

      await t.test(
        "a Simple product cannot be ordered above its stock",
        async () => {
          const product = await seedSimple("Oversell Simple", "OVS-SIMPLE", 1);
          const before = await ledger({ productId: product.id });
          await assert.rejects(
            place([{ slug: product.slug, quantity: 5, selections: [] }]),
            rejected
          );
          assert.deepEqual(
            await ledger({ productId: product.id }),
            before,
            "a rejected placement writes no allocation, movement, or deduction"
          );
        }
      );

      await t.test(
        "a Configurable line is bounded by the selected Variant, not the parent",
        async () => {
          const configurable = await seedConfigurable(
            "Oversell Configurable",
            "OVS-CONFIG",
            1
          );
          const small = {
            optionTypeId: configurable.optionTypeId,
            optionValueId: configurable.smallValueId,
          };
          const before = await ledger({
            variantId: configurable.smallVariantId,
          });
          // The parent sums to 11 units across its Variations; the selected one
          // holds 1, and that is the only figure the order may honour.
          await assert.rejects(
            place([
              {
                slug: configurable.product.slug,
                quantity: 5,
                selections: [small],
              },
            ]),
            rejected
          );
          assert.deepEqual(
            await ledger({ variantId: configurable.smallVariantId }),
            before
          );
          // The other Variation is untouched and still sells to its own ceiling.
          const order = await place([
            {
              slug: configurable.product.slug,
              quantity: 4,
              selections: [
                {
                  optionTypeId: configurable.optionTypeId,
                  optionValueId: configurable.largeValueId,
                },
              ],
            },
          ]);
          assert.ok(order.order.trackingId);
          assert.equal(
            await onHand({ variantId: configurable.largeVariantId }),
            6
          );
          assert.equal(
            await onHand({ variantId: configurable.smallVariantId }),
            1
          );
        }
      );

      await t.test("a Ready Set is bounded by its own stock", async () => {
        const ready = await seedSimple(
          "Oversell Ready",
          "OVS-READY",
          1,
          "ready"
        );
        const before = await ledger({ productId: ready.id });
        await assert.rejects(
          place([{ slug: ready.slug, quantity: 5, selections: [] }]),
          rejected
        );
        assert.deepEqual(await ledger({ productId: ready.id }), before);
      });

      await t.test(
        "a Custom Set is bounded by its limiting component after requiredQuantity",
        async () => {
          const plentiful = await seedSimple("Oversell Comp A", "OVS-CA", 5);
          const scarce = await seedSimple("Oversell Comp B", "OVS-CB", 1);
          const groupA = randomUUID(),
            groupB = randomUUID();
          const set = await seedCustomSet("Oversell Set", [
            {
              id: groupA,
              name: "Choose the first item",
              requiredQuantity: 1,
              choices: [{ sku: plentiful.simpleSku }],
            },
            {
              id: groupB,
              name: "Choose the second item",
              requiredQuantity: 1,
              choices: [{ sku: scarce.simpleSku }],
            },
          ]);
          const selections = [
            { groupId: groupA, sku: plentiful.simpleSku },
            { groupId: groupB, sku: scarce.simpleSku },
          ];
          const before = await ledger({ productId: scarce.id });
          await assert.rejects(
            place([
              {
                slug: set.slug,
                quantity: 5,
                selections: [],
                componentSelections: selections,
              },
            ]),
            rejected
          );
          assert.deepEqual(await ledger({ productId: scarce.id }), before);
          assert.equal(
            await onHand({ productId: plentiful.id }),
            5,
            "the unlimited component is not deducted by a rejected Set"
          );
          // One Set is exactly what the scarce component supports.
          await place([
            {
              slug: set.slug,
              quantity: 1,
              selections: [],
              componentSelections: selections,
            },
          ]);
          assert.equal(await onHand({ productId: scarce.id }), 0);
          assert.equal(await onHand({ productId: plentiful.id }), 4);
        }
      );

      await t.test(
        "requiredQuantity multiplies the physical demand of a Custom Set",
        async () => {
          const component = await seedSimple("Oversell Pair", "OVS-PAIR", 5);
          const filler = await seedSimple("Oversell Pair Filler", "OVS-PF", 99);
          const groupId = randomUUID(),
            fillerGroupId = randomUUID();
          const set = await seedCustomSet("Oversell Pair Set", [
            {
              id: groupId,
              name: "Choose the pair",
              requiredQuantity: 2,
              choices: [{ sku: component.simpleSku }],
            },
            {
              id: fillerGroupId,
              name: "Choose the extra",
              requiredQuantity: 1,
              choices: [{ sku: filler.simpleSku }],
            },
          ]);
          const componentSelections = [
            { groupId, sku: component.simpleSku },
            { groupId: fillerGroupId, sku: filler.simpleSku },
          ];
          // 5 units at 2 per Set is 2 Sets, never 3.
          await assert.rejects(
            place([
              {
                slug: set.slug,
                quantity: 3,
                selections: [],
                componentSelections,
              },
            ]),
            rejected
          );
          assert.equal(await onHand({ productId: component.id }), 5);
          await place([
            {
              slug: set.slug,
              quantity: 2,
              selections: [],
              componentSelections,
            },
          ]);
          assert.equal(await onHand({ productId: component.id }), 1);
        }
      );

      await t.test(
        "demand for one SKU is aggregated across every Cart line",
        async () => {
          const shared = await seedSimple("Oversell Shared", "OVS-SHARED", 3);
          const filler = await seedSimple(
            "Oversell Shared Filler",
            "OVS-SF",
            99
          );
          const groupId = randomUUID(),
            fillerGroupId = randomUUID();
          const set = await seedCustomSet("Oversell Shared Set", [
            {
              id: groupId,
              name: "Choose the shared item",
              requiredQuantity: 1,
              choices: [{ sku: shared.simpleSku }],
            },
            {
              id: fillerGroupId,
              name: "Choose the extra",
              requiredQuantity: 1,
              choices: [{ sku: filler.simpleSku }],
            },
          ]);
          const setSelections = [
            { groupId, sku: shared.simpleSku },
            { groupId: fillerGroupId, sku: filler.simpleSku },
          ];
          const before = await ledger({ productId: shared.id });
          // 2 bought directly plus 2 inside Sets is 4 physical units of 3.
          await assert.rejects(
            place([
              { slug: shared.slug, quantity: 2, selections: [] },
              {
                slug: set.slug,
                quantity: 2,
                selections: [],
                componentSelections: setSelections,
              },
            ]),
            rejected
          );
          assert.deepEqual(
            await ledger({ productId: shared.id }),
            before,
            "neither line may be deducted when their combined demand fails"
          );
          // The same basket one unit smaller fits exactly.
          await place([
            { slug: shared.slug, quantity: 1, selections: [] },
            {
              slug: set.slug,
              quantity: 2,
              selections: [],
              componentSelections: setSelections,
            },
          ]);
          assert.equal(await onHand({ productId: shared.id }), 0);
        }
      );

      await t.test(
        "Cart validation refuses a forged quantity for every sellable kind",
        async () => {
          const cartService = createStorefrontCartService({ pool });
          const simple = await seedSimple("Forged Simple", "FRG-SIMPLE", 2);
          const configurable = await seedConfigurable(
            "Forged Config",
            "FRG-CONFIG",
            2
          );
          const ready = await seedSimple(
            "Forged Ready",
            "FRG-READY",
            2,
            "ready"
          );
          const scarce = await seedSimple("Forged Comp", "FRG-COMP", 2);
          const filler = await seedSimple("Forged Filler", "FRG-FILL", 99);
          const groupId = randomUUID(),
            fillerGroupId = randomUUID();
          const set = await seedCustomSet("Forged Set", [
            {
              id: groupId,
              name: "Choose the scarce item",
              requiredQuantity: 2,
              choices: [{ sku: scarce.simpleSku }],
            },
            {
              id: fillerGroupId,
              name: "Choose the extra",
              requiredQuantity: 1,
              choices: [{ sku: filler.simpleSku }],
            },
          ]);
          const cart = await cartService.validateCart({
            items: [
              { slug: simple.slug, quantity: 9, selections: [] },
              {
                slug: configurable.product.slug,
                quantity: 9,
                selections: [
                  {
                    optionTypeId: configurable.optionTypeId,
                    optionValueId: configurable.smallValueId,
                  },
                ],
              },
              { slug: ready.slug, quantity: 9, selections: [] },
              {
                slug: set.slug,
                quantity: 9,
                selections: [],
                componentSelections: [
                  { groupId, sku: scarce.simpleSku },
                  { groupId: fillerGroupId, sku: filler.simpleSku },
                ],
              },
            ],
          });
          // A forged quantity above what any line's own inventory owner
          // supports is refused outright, not silently pulled down to the
          // real count -- a corrected number here would itself disclose
          // the exact stock to whoever forged the request.
          assert.ok(
            cart.items.every((row) => row.status === "unavailable"),
            "every over-quantity line is refused, not clamped"
          );
          assert.ok(
            cart.items.every(
              (row) => row.code === "CART_QUANTITY_EXCEEDS_AVAILABLE"
            )
          );
          assert.ok(cart.items.every((row) => row.effectiveQuantity === null));
          assert.ok(cart.items.every((row) => row.lineTotalCents === null));
          assert.ok(cart.items.every((row) => row.quantityAdjusted === false));
          assert.ok(cart.items.every((row) => row.canIncrement === false));
          assert.ok(
            cart.items.every(
              (row) =>
                !Object.hasOwn(row, "remainingQuantity") &&
                !Object.hasOwn(row, "maxQuantity")
            )
          );
        }
      );

      await t.test(
        "availability is rechecked after the lock, so concurrent orders cannot oversell",
        async () => {
          const contested = await seedSimple("Oversell Race", "OVS-RACE", 1);
          const outcomes = await Promise.allSettled([
            place([{ slug: contested.slug, quantity: 1, selections: [] }]),
            place([{ slug: contested.slug, quantity: 1, selections: [] }]),
          ]);
          assert.equal(
            outcomes.filter((outcome) => outcome.status === "fulfilled").length,
            1,
            "exactly one concurrent placement may win the last unit"
          );
          assert.ok(
            rejected(
              outcomes.find((outcome) => outcome.status === "rejected").reason
            )
          );
          const final = await ledger({ productId: contested.id });
          assert.equal(final.onHand, 0);
          assert.equal(final.allocations, 1);
          assert.equal(final.placements, 1);
        }
      );
    } finally {
      await resetDisposableSchema();
    }
  }
);
