import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { config as loadEnvironment } from "dotenv";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { createId } from "../utils/authTokens.js";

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
) {
  throw new Error("Disposable database safety identity is missing or invalid");
}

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

async function migrationCount() {
  return (await readdir(migrationsDirectory, { withFileTypes: true })).filter(
    (entry) => entry.isFile() && /^\d+_[a-z0-9_]+[.]js$/i.test(entry.name)
  ).length;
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

async function verifyTarget() {
  const identity = await pool.query(
    "SELECT current_database() database_name,current_user role_name"
  );
  assert.equal(identity.rows[0].database_name, REQUIRED_DATABASE);
  assert.equal(identity.rows[0].role_name, REQUIRED_ROLE);
  assert.equal(process.env.CONFIRM_DISPOSABLE_DATABASE, REQUIRED_DATABASE);
}

async function expectDeferredFailure(operation, match) {
  const client = await pool.connect();
  let failure;
  try {
    await client.query("BEGIN");
    await operation(client);
    await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    await client.query("COMMIT");
  } catch (error) {
    failure = error;
    await client.query("ROLLBACK").catch(() => {});
  } finally {
    client.release();
  }
  assert.ok(failure, "Expected the transaction to fail");
  assert.match(`${failure.message ?? ""} ${failure.constraint ?? ""}`, match);
}

test(
  "migration 008 preserves legacy prices and passes its up-down-up lifecycle",
  { timeout: 120_000 },
  async () => {
    const total = await migrationCount();
    let targetVerified = false;
    try {
      await verifyTarget();
      targetVerified = true;
      assert.equal(
        (await pool.query("SELECT count(*)::integer count FROM pgmigrations"))
          .rows[0].count,
        total,
        "every migration on disk is applied before the lifecycle runs"
      );
      await migrate("down", total);
      await migrate("up", 7);

      const actorId = createId();
      await pool.query(
        `INSERT INTO admin_users (id,name,username,email,role)
         VALUES ($1,'Pricing Migration Admin','pricing_migration_admin',
                 'pricing-migration@example.test','admin')`,
        [actorId]
      );

      const products = {
        defaultFirst: createId(),
        lowestActive: createId(),
        retainedOnly: createId(),
        empty: createId(),
      };
      for (const [index, productId] of Object.values(products).entries())
        await pool.query(
          `INSERT INTO catalog_products
            (id,name,slug,created_by_user_id,updated_by_user_id)
           VALUES ($1,$2,$3,$4,$4)`,
          [
            productId,
            `Pricing migration product ${index}`,
            `pricing-migration-product-${index}`,
            actorId,
          ]
        );

      const legacyVariants = [];
      async function insertVariant({
        productId,
        sku,
        regularPriceCents,
        salePriceCents = null,
        isDefault = false,
        isActive = true,
      }) {
        const id = createId();
        await pool.query(
          `INSERT INTO product_variants
            (id,product_id,sku,regular_price_cents,sale_price_cents,is_default,
             is_active,combination_key,archived_at,archived_by_user_id,
             created_by_user_id,updated_by_user_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,
                   CASE WHEN $7 THEN NULL ELSE now() END,
                   CASE WHEN $7 THEN NULL::uuid ELSE $9 END,$9,$9)`,
          [
            id,
            productId,
            sku,
            regularPriceCents,
            salePriceCents,
            isDefault,
            isActive,
            isDefault ? "default" : id,
            actorId,
          ]
        );
        legacyVariants.push({ id, regularPriceCents, salePriceCents });
        return id;
      }

      const defaultVariantId = await insertVariant({
        productId: products.defaultFirst,
        sku: "PRICE-DEFAULT",
        regularPriceCents: 3000,
        salePriceCents: 2500,
        isDefault: true,
      });
      await insertVariant({
        productId: products.defaultFirst,
        sku: "PRICE-DEFAULT-ARCHIVED",
        regularPriceCents: 1000,
        isActive: false,
      });

      const optionTypeId = createId();
      const higherValueId = createId();
      const lowerValueId = createId();
      await pool.query(
        `INSERT INTO product_option_types
          (id,product_id,name,display_order,created_by_user_id,updated_by_user_id)
         VALUES ($1,$2,'Generic option',0,$3,$3)`,
        [optionTypeId, products.lowestActive, actorId]
      );
      await pool.query(
        `INSERT INTO product_option_values
          (id,option_type_id,value,display_order,created_by_user_id,updated_by_user_id)
         VALUES ($1,$3,'First value',0,$4,$4),
                ($2,$3,'Second value',1,$4,$4)`,
        [higherValueId, lowerValueId, optionTypeId, actorId]
      );
      const higherVariantId = await insertVariant({
        productId: products.lowestActive,
        sku: "PRICE-ACTIVE-HIGH",
        regularPriceCents: 2500,
      });
      const lowerVariantId = await insertVariant({
        productId: products.lowestActive,
        sku: "PRICE-ACTIVE-LOW",
        regularPriceCents: 2000,
        salePriceCents: 1800,
      });
      await pool.query(
        `INSERT INTO variant_option_values
          (variant_id,option_type_id,option_value_id)
         VALUES ($1,$3,$4),($2,$3,$5)`,
        [
          higherVariantId,
          lowerVariantId,
          optionTypeId,
          higherValueId,
          lowerValueId,
        ]
      );

      await insertVariant({
        productId: products.retainedOnly,
        sku: "PRICE-RETAINED-HIGH",
        regularPriceCents: 1700,
        isActive: false,
      });
      await insertVariant({
        productId: products.retainedOnly,
        sku: "PRICE-RETAINED-LOW",
        regularPriceCents: 1500,
        salePriceCents: 1200,
        isActive: false,
      });

      await migrate("up", 1);

      const bases = await pool.query(
        `SELECT id,base_price_cents FROM catalog_products
          WHERE id=ANY($1::uuid[])`,
        [Object.values(products)]
      );
      const baseByProduct = new Map(
        bases.rows.map((row) => [row.id, row.base_price_cents])
      );
      assert.equal(baseByProduct.get(products.defaultFirst), 3000);
      assert.equal(baseByProduct.get(products.lowestActive), 2000);
      assert.equal(baseByProduct.get(products.retainedOnly), 1500);
      assert.equal(baseByProduct.get(products.empty), null);

      const migratedVariants = await pool.query(
        `SELECT id,regular_price_cents,sale_price_cents,
                regular_price_is_overridden
           FROM product_variants
          WHERE id=ANY($1::uuid[])`,
        [legacyVariants.map(({ id }) => id)]
      );
      for (const legacy of legacyVariants) {
        const migrated = migratedVariants.rows.find(
          (variant) => variant.id === legacy.id
        );
        assert.equal(migrated.regular_price_cents, legacy.regularPriceCents);
        assert.equal(migrated.sale_price_cents, legacy.salePriceCents);
        assert.equal(migrated.regular_price_is_overridden, true);
      }
      const adjustments = await pool.query(
        `SELECT price_adjustment_cents FROM product_option_values
          WHERE id=ANY($1::uuid[])`,
        [[higherValueId, lowerValueId]]
      );
      assert.deepEqual(
        adjustments.rows.map(
          ({ price_adjustment_cents }) => price_adjustment_cents
        ),
        [0, 0]
      );

      await assert.rejects(
        pool.query(
          "UPDATE catalog_products SET base_price_cents=0 WHERE id=$1",
          [products.empty]
        ),
        /catalog_products_base_price_check/
      );
      await assert.rejects(
        pool.query(
          "UPDATE product_option_values SET price_adjustment_cents=-1 WHERE id=$1",
          [higherValueId]
        ),
        /product_option_values_price_adjustment_check/
      );
      await assert.rejects(
        pool.query(
          "UPDATE product_variants SET regular_price_is_overridden=NULL WHERE id=$1",
          [defaultVariantId]
        ),
        /not-null constraint/
      );

      const validAutomatic = await pool.connect();
      try {
        await validAutomatic.query("BEGIN");
        await validAutomatic.query(
          `UPDATE product_variants
              SET regular_price_is_overridden=false
            WHERE id=$1`,
          [defaultVariantId]
        );
        await validAutomatic.query("SET CONSTRAINTS ALL IMMEDIATE");
        await validAutomatic.query("ROLLBACK");
      } finally {
        validAutomatic.release();
      }
      await expectDeferredFailure(
        (client) =>
          client.query(
            `UPDATE product_variants
                SET regular_price_is_overridden=false,regular_price_cents=3001
              WHERE id=$1`,
            [defaultVariantId]
          ),
        /Variant calculated price/
      );
      await expectDeferredFailure(async (client) => {
        await client.query(
          `UPDATE product_variants
                SET regular_price_is_overridden=false
              WHERE id=$1`,
          [lowerVariantId]
        );
        await client.query(
          `UPDATE product_option_values
                SET price_adjustment_cents=1
              WHERE id=$1`,
          [lowerValueId]
        );
      }, /Variant calculated price/);

      await migrate("down", 1);
      const rolledBackColumns = await pool.query(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema='public'
            AND column_name=ANY($1::text[])`,
        [
          [
            "base_price_cents",
            "price_adjustment_cents",
            "regular_price_is_overridden",
          ],
        ]
      );
      assert.equal(rolledBackColumns.rowCount, 0);
      const rolledBackPrices = await pool.query(
        `SELECT id,regular_price_cents,sale_price_cents FROM product_variants
          WHERE id=ANY($1::uuid[])`,
        [legacyVariants.map(({ id }) => id)]
      );
      for (const legacy of legacyVariants) {
        const restored = rolledBackPrices.rows.find(
          (variant) => variant.id === legacy.id
        );
        assert.equal(restored.regular_price_cents, legacy.regularPriceCents);
        assert.equal(restored.sale_price_cents, legacy.salePriceCents);
      }

      await migrate("up", 1);
      const reapplied = await pool.query(
        `SELECT base_price_cents FROM catalog_products WHERE id=$1`,
        [products.defaultFirst]
      );
      assert.equal(reapplied.rows[0].base_price_cents, 3000);
    } finally {
      if (targetVerified) {
        await verifyTarget();
        await migrate("down", total);
        await migrate("up");
      }
      await pool.end();
    }
  }
);
