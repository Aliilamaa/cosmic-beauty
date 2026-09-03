import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { config as loadEnvironment } from "dotenv";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { createCatalogProductService } from "../services/catalogProductService.js";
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

function productWrite(product, patch = {}) {
  return {
    name: product.name,
    slug: product.slug,
    brandId: product.brandId,
    categoryId: product.categoryId,
    description: product.description,
    ingredients: product.ingredients,
    howToUse: product.howToUse,
    warnings: product.warnings,
    isFeatured: product.isFeatured,
    basePriceCents: product.basePriceCents,
    version: product.version,
    ...patch,
  };
}

function configurationWrite(product, adjustValue) {
  return {
    version: product.version,
    optionTypes: product.optionTypes
      .filter((type) => type.isActive)
      .map((type) => ({
        id: type.id,
        name: type.name,
        isActive: true,
        values: type.values
          .filter((value) => value.isActive)
          .map((value) => ({
            id: value.id,
            value: value.value,
            isActive: true,
            priceAdjustmentCents: adjustValue(value),
          })),
      })),
    variants: product.variants
      .filter((variant) => variant.isActive)
      .map((variant) => ({
        id: variant.id,
        sku: variant.sku,
        regularPriceCents: variant.regularPriceCents,
        salePriceCents: variant.salePriceCents,
        lowStockThreshold: variant.lowStockThreshold,
        galleryImageId: variant.galleryImageId,
        isDefault: variant.isDefault,
        isActive: true,
        isRegularPriceOverridden: variant.isRegularPriceOverridden,
        version: variant.version,
        optionValueIds: variant.optionValueIds,
      })),
  };
}

function variantWrite(product, variant, patch = {}) {
  return {
    sku: variant.sku,
    regularPriceCents: variant.regularPriceCents,
    salePriceCents: variant.salePriceCents,
    lowStockThreshold: variant.lowStockThreshold,
    galleryImageId: variant.galleryImageId,
    isDefault: variant.isDefault,
    isActive: variant.isActive,
    isRegularPriceOverridden: variant.isRegularPriceOverridden,
    version: variant.version,
    productVersion: product.version,
    optionValueIds: variant.optionValueIds,
    ...patch,
  };
}

test(
  "dynamic variant pricing backend is generic, atomic, and concurrency-safe",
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
      await migrate("up");

      const actorId = createId();
      await pool.query(
        `INSERT INTO admin_users (id,name,username,email,role)
         VALUES ($1,'Pricing Backend Admin','pricing_backend_admin',
                 'pricing-backend@example.test','admin')`,
        [actorId]
      );
      const brandId = createId();
      const categoryId = createId();
      await pool.query(
        `INSERT INTO catalog_brands
          (id,name,created_by_user_id,updated_by_user_id)
         VALUES ($1,'Pricing Backend Brand',$2,$2)`,
        [brandId, actorId]
      );
      await pool.query(
        `INSERT INTO catalog_categories
          (id,name,display_order,created_by_user_id,updated_by_user_id)
         VALUES ($1,'Pricing Backend Category',0,$2,$2)`,
        [categoryId, actorId]
      );
      const service = createCatalogProductService({ pool });

      const skeletal = await service.createProduct(
        { name: "Skeletal Pricing Draft", slug: "skeletal-pricing-draft" },
        actorId
      );
      assert.equal(skeletal.basePriceCents, null);
      const directClient = await pool.connect();
      try {
        await directClient.query("BEGIN");
        await directClient.query(
          `INSERT INTO product_variants
            (id,product_id,sku,regular_price_cents,is_default,is_active,
             regular_price_is_overridden,combination_key,
             created_by_user_id,updated_by_user_id)
           VALUES ($1,$2,'DIRECT-MISSING-BASE',1000,true,true,false,'default',$3,$3)`,
          [createId(), skeletal.id, actorId]
        );
        await assert.rejects(
          directClient.query("SET CONSTRAINTS ALL IMMEDIATE"),
          /Automatic variant pricing/
        );
      } finally {
        await directClient.query("ROLLBACK").catch(() => {});
        directClient.release();
      }
      const manualWithoutBasis = await service.createVariant(
        skeletal.id,
        {
          sku: "MISSING-BASE",
          regularPriceCents: 1000,
          isDefault: true,
          productVersion: skeletal.version,
        },
        actorId
      );
      assert.equal(manualWithoutBasis.variant.regularPriceCents, 1000);
      assert.equal(manualWithoutBasis.variant.isRegularPriceOverridden, true);
      await assert.rejects(
        service.transitionProduct(
          skeletal.id,
          "activate",
          manualWithoutBasis.productVersion,
          actorId
        ),
        (error) =>
          error.code === "PRODUCT_ACTIVATION_INCOMPLETE" &&
          !error.details.fields.some(({ field }) => field === "basePriceCents")
      );

      let product = await service.createProduct(
        {
          name: "Generic Pricing Product",
          slug: "generic-pricing-product",
          brandId,
          categoryId,
          description: "Generic dynamic pricing integration coverage.",
          basePriceCents: 3000,
        },
        actorId
      );
      const typeAId = createId();
      const typeBId = createId();
      const valueA0Id = createId();
      const valueA5Id = createId();
      const valueB0Id = createId();
      const valueB3Id = createId();
      const automaticId = createId();
      const manualId = createId();
      const legacyId = createId();
      const archivedAutomaticId = createId();
      await service.replaceConfiguration(
        product.id,
        {
          version: product.version,
          optionTypes: [
            {
              id: typeAId,
              name: "Generic type A",
              values: [
                {
                  id: valueA0Id,
                  value: "A zero",
                  priceAdjustmentCents: "",
                },
                {
                  id: valueA5Id,
                  value: "A adjusted",
                  priceAdjustmentCents: 500,
                },
              ],
            },
            {
              id: typeBId,
              name: "Generic type B",
              values: [
                { id: valueB0Id, value: "B zero" },
                {
                  id: valueB3Id,
                  value: "B adjusted",
                  priceAdjustmentCents: 300,
                },
              ],
            },
          ],
          variants: [
            {
              id: automaticId,
              sku: "GENERIC-AUTO",
              isRegularPriceOverridden: false,
              salePriceCents: 3500,
              optionValueIds: [valueA5Id, valueB3Id],
            },
            {
              id: manualId,
              sku: "GENERIC-MANUAL",
              regularPriceCents: 4500,
              salePriceCents: 3500,
              isRegularPriceOverridden: true,
              optionValueIds: [valueA0Id, valueB0Id],
            },
            {
              id: legacyId,
              sku: "GENERIC-LEGACY",
              regularPriceCents: 3200,
              optionValueIds: [valueA5Id, valueB0Id],
            },
            {
              id: archivedAutomaticId,
              sku: "GENERIC-ARCHIVED-AUTO",
              isRegularPriceOverridden: false,
              isActive: false,
              optionValueIds: [valueA5Id, valueB0Id],
            },
          ],
        },
        actorId
      );
      product = await service.getProduct(product.id);
      assert.equal(product.basePriceCents, 3000);
      assert.equal(
        product.optionTypes
          .flatMap(({ values }) => values)
          .find(({ id }) => id === valueA0Id).priceAdjustmentCents,
        0
      );
      let automatic = product.variants.find(({ id }) => id === automaticId);
      let manual = product.variants.find(({ id }) => id === manualId);
      let legacy = product.variants.find(({ id }) => id === legacyId);
      let archivedAutomatic = product.variants.find(
        ({ id }) => id === archivedAutomaticId
      );
      assert.deepEqual(
        [
          automatic.regularPriceCents,
          automatic.calculatedRegularPriceCents,
          automatic.isRegularPriceOverridden,
        ],
        [3800, 3800, false]
      );
      assert.deepEqual(
        [
          manual.regularPriceCents,
          manual.calculatedRegularPriceCents,
          manual.isRegularPriceOverridden,
        ],
        [4500, 3000, true]
      );
      assert.equal(legacy.isRegularPriceOverridden, true);

      const archivedVersionBeforeAdjustment = archivedAutomatic.version;
      await service.replaceConfiguration(
        product.id,
        configurationWrite(product, (value) => {
          if (value.id === valueA5Id) return 700;
          if (value.id === valueB0Id) return "";
          return value.priceAdjustmentCents;
        }),
        actorId
      );
      product = await service.getProduct(product.id);
      automatic = product.variants.find(({ id }) => id === automaticId);
      manual = product.variants.find(({ id }) => id === manualId);
      legacy = product.variants.find(({ id }) => id === legacyId);
      archivedAutomatic = product.variants.find(
        ({ id }) => id === archivedAutomaticId
      );
      assert.equal(automatic.regularPriceCents, 4000);
      assert.equal(manual.regularPriceCents, 4500);
      assert.equal(legacy.regularPriceCents, 3200);
      assert.equal(archivedAutomatic.regularPriceCents, 3700);
      assert.equal(
        archivedAutomatic.version,
        archivedVersionBeforeAdjustment + 1
      );

      const selectionUpdate = await service.updateVariant(
        product.id,
        automatic.id,
        variantWrite(product, automatic, {
          isRegularPriceOverridden: false,
          salePriceCents: 3000,
          optionValueIds: [valueA0Id, valueB3Id],
        }),
        actorId
      );
      assert.equal(selectionUpdate.variant.regularPriceCents, 3300);
      assert.equal(selectionUpdate.variant.calculatedRegularPriceCents, 3300);
      product = await service.getProduct(product.id);
      automatic = product.variants.find(({ id }) => id === automaticId);
      manual = product.variants.find(({ id }) => id === manualId);

      const beforeBaseVersions = new Map(
        product.variants.map((variant) => [variant.id, variant.version])
      );
      product = await service.updateProduct(
        product.id,
        productWrite(product, { basePriceCents: 3500 }),
        actorId
      );
      product = await service.getProduct(product.id);
      automatic = product.variants.find(({ id }) => id === automaticId);
      manual = product.variants.find(({ id }) => id === manualId);
      legacy = product.variants.find(({ id }) => id === legacyId);
      archivedAutomatic = product.variants.find(
        ({ id }) => id === archivedAutomaticId
      );
      assert.equal(automatic.regularPriceCents, 3800);
      assert.equal(manual.regularPriceCents, 4500);
      assert.equal(legacy.regularPriceCents, 3200);
      assert.equal(archivedAutomatic.regularPriceCents, 4200);
      assert.equal(automatic.version, beforeBaseVersions.get(automaticId) + 1);
      assert.equal(manual.version, beforeBaseVersions.get(manualId));

      await assert.rejects(
        service.updateVariant(
          product.id,
          manual.id,
          variantWrite(product, manual, {
            isRegularPriceOverridden: false,
          }),
          actorId
        ),
        (error) => error.code === "SALE_PRICE_INVALID"
      );
      product = await service.getProduct(product.id);
      manual = product.variants.find(({ id }) => id === manualId);
      const reset = await service.updateVariant(
        product.id,
        manual.id,
        variantWrite(product, manual, {
          isRegularPriceOverridden: false,
          salePriceCents: null,
        }),
        actorId
      );
      assert.deepEqual(
        [
          reset.variant.regularPriceCents,
          reset.variant.calculatedRegularPriceCents,
          reset.variant.isRegularPriceOverridden,
        ],
        [3500, 3500, false]
      );

      product = await service.getProduct(product.id);
      legacy = product.variants.find(({ id }) => id === legacyId);
      const legacyPayload = variantWrite(product, legacy, {
        regularPriceCents: 3300,
      });
      delete legacyPayload.isRegularPriceOverridden;
      const legacyUpdate = await service.updateVariant(
        product.id,
        legacy.id,
        legacyPayload,
        actorId
      );
      assert.equal(legacyUpdate.variant.regularPriceCents, 3300);
      assert.equal(legacyUpdate.variant.isRegularPriceOverridden, true);

      product = await service.getProduct(product.id);
      const rollbackSnapshot = {
        basePriceCents: product.basePriceCents,
        version: product.version,
        automatic: product.variants.find(({ id }) => id === automaticId),
      };
      await assert.rejects(
        service.updateProduct(
          product.id,
          productWrite(product, { basePriceCents: 2500 }),
          actorId
        ),
        (error) =>
          error.code === "SALE_PRICE_INVALID" &&
          error.details.fields[0].sku === "GENERIC-AUTO"
      );
      product = await service.getProduct(product.id);
      automatic = product.variants.find(({ id }) => id === automaticId);
      assert.equal(product.basePriceCents, rollbackSnapshot.basePriceCents);
      assert.equal(product.version, rollbackSnapshot.version);
      assert.equal(
        automatic.regularPriceCents,
        rollbackSnapshot.automatic.regularPriceCents
      );
      assert.equal(automatic.version, rollbackSnapshot.automatic.version);

      const imageId = createId();
      await pool.query(
        `INSERT INTO product_images
          (id,product_id,main_storage_key,thumbnail_storage_key,main_width,
           main_height,main_byte_size,thumbnail_width,thumbnail_height,
           thumbnail_byte_size,alt_text,display_order,created_by_user_id,
           updated_by_user_id)
         VALUES ($1,$2,$3,$4,100,100,1000,50,50,500,'Pricing product',0,$5,$5)`,
        [
          imageId,
          product.id,
          `${imageId}/main.webp`,
          `${imageId}/thumbnail.webp`,
          actorId,
        ]
      );
      await service.transitionProduct(
        product.id,
        "activate",
        product.version,
        actorId
      );
      product = await service.getProduct(product.id);
      const staleProductVersion = product.version;
      const staleAutomaticVersion = product.variants.find(
        ({ id }) => id === automaticId
      ).version;
      await assert.rejects(
        service.replaceConfiguration(
          product.id,
          configurationWrite(product, (value) => value.priceAdjustmentCents),
          actorId
        ),
        (error) => error.code === "PRODUCT_NOT_DRAFT"
      );
      await service.updateProduct(
        product.id,
        productWrite(product, { basePriceCents: 4000 }),
        actorId
      );
      product = await service.getProduct(product.id);
      assert.equal(product.status, "active");
      assert.equal(product.basePriceCents, 4000);
      automatic = product.variants.find(({ id }) => id === automaticId);
      manual = product.variants.find(({ id }) => id === manualId);
      legacy = product.variants.find(({ id }) => id === legacyId);
      archivedAutomatic = product.variants.find(
        ({ id }) => id === archivedAutomaticId
      );
      assert.equal(automatic.regularPriceCents, 4300);
      assert.equal(manual.regularPriceCents, 4000);
      assert.equal(legacy.regularPriceCents, 3300);
      assert.equal(archivedAutomatic.regularPriceCents, 4700);

      await assert.rejects(
        service.updateProduct(
          product.id,
          productWrite(product, {
            basePriceCents: 4100,
            version: staleProductVersion,
          }),
          actorId
        ),
        (error) => error.code === "PRODUCT_VERSION_CONFLICT"
      );
      await assert.rejects(
        service.updateVariant(
          product.id,
          automatic.id,
          variantWrite(product, automatic, {
            version: staleAutomaticVersion,
          }),
          actorId
        ),
        (error) => error.code === "VARIANT_VERSION_CONFLICT"
      );

      const listing = await service.listProducts({
        search: "generic-pricing-product",
      });
      assert.equal(listing.products.length, 1);
      assert.equal(listing.products[0].basePriceCents, 4000);
      assert.equal(listing.products[0].minimumPriceCents, 3000);
      assert.equal(listing.products[0].maximumPriceCents, 4000);

      const pricesBeforeClearingBasis = new Map(
        product.variants.map((variant) => [
          variant.id,
          variant.regularPriceCents,
        ])
      );
      await service.updateProduct(
        product.id,
        productWrite(product, { basePriceCents: null }),
        actorId
      );
      product = await service.getProduct(product.id);
      assert.equal(product.status, "active");
      assert.equal(product.basePriceCents, null);
      for (const variant of product.variants) {
        assert.equal(variant.isRegularPriceOverridden, true);
        assert.equal(
          variant.regularPriceCents,
          pricesBeforeClearingBasis.get(variant.id)
        );
      }
    } finally {
      if (targetVerified) {
        await verifyTarget();
        await pool.query("DROP SCHEMA public CASCADE");
        await pool.query("CREATE SCHEMA public");
        await migrate("up");
      }
      await pool.end();
    }
  }
);
