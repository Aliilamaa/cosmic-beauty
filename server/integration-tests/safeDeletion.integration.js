import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { config as loadEnvironment } from "dotenv";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { createCatalogProductService } from "../services/catalogProductService.js";
import { createInventoryService } from "../services/inventoryService.js";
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
  },
  migrationsDirectory = fileURLToPath(
    new URL("../db/migrations", import.meta.url)
  ),
  pool = new pg.Pool(databaseUrl);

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

async function createDraft(service, actorUserId, label, withVariant = true) {
  let product = await service.createProduct(
    {
      name: `Delete ${label}`,
      slug: `delete-${label}`,
      basePriceCents: 1200,
      sellableMode: "configurable",
    },
    actorUserId
  );
  if (!withVariant) return product;
  const created = await service.createVariant(
    product.id,
    {
      sku: `DELETE-${label.toUpperCase()}`,
      regularPriceCents: 1200,
      isRegularPriceOverridden: true,
      salePriceCents: null,
      isDefault: true,
      isActive: true,
      optionValueIds: [],
      productVersion: product.version,
    },
    actorUserId
  );
  await service.createVariant(
    product.id,
    {
      sku: `DELETE-${label.toUpperCase()}-RETAINED`,
      regularPriceCents: 1200,
      isRegularPriceOverridden: true,
      salePriceCents: null,
      isDefault: true,
      isActive: false,
      optionValueIds: [],
      productVersion: created.productVersion,
    },
    actorUserId
  );
  return service.getProduct(product.id);
}

async function createLegacyDraft(actorUserId, label) {
  const product = {
      id: createId(),
      name: `Delete ${label}`,
      slug: `delete-${label}`,
      version: 1,
    },
    variant = {
      id: createId(),
      sku: `DELETE-${label.toUpperCase()}`,
      version: 1,
    };
  await pool.query(
    `INSERT INTO catalog_products(id,name,slug,base_price_cents,created_by_user_id,updated_by_user_id)
     VALUES($1,$2,$3,1200,$4,$4)`,
    [product.id, product.name, product.slug, actorUserId]
  );
  await pool.query(
    `INSERT INTO product_variants(id,product_id,sku,regular_price_cents,regular_price_is_overridden,
       is_default,is_active,combination_key,created_by_user_id,updated_by_user_id)
     VALUES($1,$2,$3,1200,true,true,true,'default',$4,$4)`,
    [variant.id, product.id, variant.sku, actorUserId]
  );
  return { ...product, variants: [variant] };
}

async function insertImage(productId, actorUserId) {
  const id = createId(),
    mainStorageKey = `${id}/main.webp`,
    thumbnailStorageKey = `${id}/thumbnail.webp`;
  await pool.query(
    `INSERT INTO product_images
      (id,product_id,main_storage_key,thumbnail_storage_key,media_type,
       main_width,main_height,main_byte_size,thumbnail_width,thumbnail_height,
       thumbnail_byte_size,alt_text,display_order,created_by_user_id,
       updated_by_user_id)
     VALUES ($1,$2,$3,$4,'image/webp',1200,1200,4096,480,480,1024,
             'Safe delete image',0,$5,$5)`,
    [id, productId, mainStorageKey, thumbnailStorageKey, actorUserId]
  );
  return { id, mainStorageKey, thumbnailStorageKey };
}

async function assertBlocked(operation, code) {
  await assert.rejects(operation, (error) => {
    assert.equal(error.status, 409);
    assert.equal(error.code, code);
    assert.ok(error.message.length > 0);
    return true;
  });
}

test(
  "original migration 009 to correction 010 preserves catalog history and deletion atomicity",
  { timeout: 120_000 },
  async () => {
    const total = await migrationCount();
    let targetVerified = false,
      syntheticReferenceCreated = false,
      syntheticVariantReferenceCreated = false;
    try {
      await verifyTarget();
      targetVerified = true;
      assert.equal(
        (await pool.query("SELECT count(*)::integer count FROM pgmigrations"))
          .rows[0].count,
        total,
        "every migration on disk is applied before the lifecycle runs"
      );
      await pool.query("TRUNCATE catalog_products CASCADE");
      await pool.query("TRUNCATE inventory_history CASCADE");
      await migrate("down", total);
      await migrate("up", 8);

      const actorUserId = createId();
      await pool.query(
        `INSERT INTO admin_users (id,name,username,email,role)
         VALUES ($1,'Safe Delete Admin','safe_delete_admin',
                 'safe-delete@example.test','admin')`,
        [actorUserId]
      );
      const brandId = createId(),
        categoryId = createId();
      await pool.query(
        `INSERT INTO catalog_brands
          (id,name,created_by_user_id,updated_by_user_id)
         VALUES ($1,'Safe Delete Brand',$2,$2)`,
        [brandId, actorUserId]
      );
      await pool.query(
        `INSERT INTO catalog_categories
          (id,name,display_order,created_by_user_id,updated_by_user_id)
         VALUES ($1,'Safe Delete Category',0,$2,$2)`,
        [categoryId, actorUserId]
      );
      const productService = createCatalogProductService({ pool }),
        inventoryService = createInventoryService({ pool });

      let rollbackProduct = await createLegacyDraft(actorUserId, "rollback");
      const rollbackVariant = rollbackProduct.variants[0];
      await inventoryService.adjustInventory(
        rollbackVariant.id,
        {
          requestId: createId(),
          quantityChange: 2,
          reason: "new_stock_received",
        },
        actorUserId
      );
      await migrate("up", 1);
      const originalMigrationState = await pool.query(
        `SELECT
          EXISTS (
            SELECT 1 FROM information_schema.columns
             WHERE table_schema='public' AND table_name='inventory_history'
               AND column_name='variant_id_snapshot'
          ) snapshots,
          (SELECT array_agg(name ORDER BY run_on,id) FROM pgmigrations) migrations`
      );
      assert.equal(originalMigrationState.rows[0].snapshots, false);
      assert.deepEqual(originalMigrationState.rows[0].migrations, [
        "001_admin_auth_foundation",
        "002_store_details",
        "003_catalog_categories_brands",
        "004_catalog_products_media",
        "005_inventory",
        "006_admin_username_authentication",
        "007_transactional_email",
        "008_dynamic_variant_pricing",
        "009_safe_variant_deletion",
      ]);
      const originalDirect = await pool.connect();
      try {
        await originalDirect.query("BEGIN");
        await originalDirect.query(
          "SELECT set_config('cosmic_beauty.catalog_delete_scope','variant',true)"
        );
        await assert.rejects(
          originalDirect.query("DELETE FROM product_variants WHERE id=$1", [
            rollbackVariant.id,
          ]),
          /archived, not deleted/i
        );
      } finally {
        await originalDirect.query("ROLLBACK").catch(() => {});
        originalDirect.release();
      }

      await migrate("up", 1);
      const backfilled = await pool.query(
        `SELECT product_id_snapshot,variant_id_snapshot,
                product_name_snapshot,sku_snapshot
           FROM inventory_history WHERE variant_id=$1`,
        [rollbackVariant.id]
      );
      assert.deepEqual(backfilled.rows[0], {
        product_id_snapshot: rollbackProduct.id,
        variant_id_snapshot: rollbackVariant.id,
        product_name_snapshot: rollbackProduct.name,
        sku_snapshot: rollbackVariant.sku,
      });
      await migrate("down", 1);
      const direct = await pool.connect();
      try {
        await direct.query("BEGIN");
        await direct.query(
          "SELECT set_config('cosmic_beauty.catalog_delete_scope','variant',true)"
        );
        await assert.rejects(
          direct.query("DELETE FROM inventory_levels WHERE variant_id=$1", [
            rollbackVariant.id,
          ]),
          /inventory history or quantities/i
        );
      } finally {
        await direct.query("ROLLBACK").catch(() => {});
        direct.release();
      }
      await migrate("up", 1);

      await pool.query(
        "UPDATE catalog_products SET name='Diverged identity' WHERE id=$1",
        [rollbackProduct.id]
      );
      await assert.rejects(
        migrate("down", 1),
        /rollback would risk inventory history loss/i
      );
      await pool.query("UPDATE catalog_products SET name=$2 WHERE id=$1", [
        rollbackProduct.id,
        rollbackProduct.name,
      ]);

      await assert.rejects(
        pool.query(
          `INSERT INTO inventory_history
            (id,request_id,variant_id,on_hand_before,on_hand_change,on_hand_after,
             reserved_before,reserved_change,reserved_after,available_before,
             available_after,source,actor_user_id)
           VALUES ($1,$2,$3,2,-2,0,0,0,0,2,0,'catalog_deletion',$4)`,
          [createId(), createId(), rollbackVariant.id, actorUserId]
        ),
        /Catalog-deletion inventory movement is invalid/i
      );

      const directUnsafe = await pool.connect();
      try {
        await directUnsafe.query("BEGIN");
        await assert.rejects(
          directUnsafe.query("DELETE FROM product_variants WHERE id=$1", [
            rollbackVariant.id,
          ]),
          /archived.*delet|foreign key|RESTRICT/i
        );
      } finally {
        await directUnsafe.query("ROLLBACK").catch(() => {});
        directUnsafe.release();
      }

      await migrate("up", 2);

      await productService.createVariant(
        rollbackProduct.id,
        {
          sku: "DELETE-ROLLBACK-RETAINED",
          regularPriceCents: 1200,
          isRegularPriceOverridden: true,
          isDefault: true,
          isActive: false,
          optionValueIds: [],
          productVersion: rollbackProduct.version,
        },
        actorUserId
      );
      rollbackProduct = await productService.getProduct(rollbackProduct.id);
      const image = await insertImage(rollbackProduct.id, actorUserId);
      await pool.query(
        "UPDATE product_variants SET gallery_image_id=$2 WHERE id=$1",
        [rollbackVariant.id, image.id]
      );
      const deletedVariant = await productService.deleteVariant(
        rollbackProduct.id,
        rollbackVariant.id,
        {
          productVersion: rollbackProduct.version,
          version: rollbackVariant.version,
        },
        actorUserId
      );
      assert.equal(deletedVariant.productVersion, rollbackProduct.version + 1);
      assert.equal(deletedVariant.writtenOffInventoryQuantity, 2);
      assert.equal(
        Number(
          (
            await pool.query(
              "SELECT count(*) count FROM product_variants WHERE id=$1",
              [rollbackVariant.id]
            )
          ).rows[0].count
        ),
        0
      );
      assert.equal(
        Number(
          (
            await pool.query(
              "SELECT count(*) count FROM product_images WHERE id=$1",
              [image.id]
            )
          ).rows[0].count
        ),
        1,
        "variant deletion leaves its gallery image"
      );
      const detachedHistory = await pool.query(
        `SELECT variant_id,product_id_snapshot,variant_id_snapshot,
                product_name_snapshot,sku_snapshot,source,on_hand_after
           FROM inventory_history WHERE variant_id_snapshot=$1
          ORDER BY occurred_at,id`,
        [rollbackVariant.id]
      );
      assert.equal(detachedHistory.rowCount, 2);
      assert.ok(detachedHistory.rows.every((row) => row.variant_id === null));
      assert.ok(
        detachedHistory.rows.every(
          (row) =>
            row.product_id_snapshot === rollbackProduct.id &&
            row.variant_id_snapshot === rollbackVariant.id &&
            row.product_name_snapshot === rollbackProduct.name &&
            row.sku_snapshot === rollbackVariant.sku
        )
      );
      assert.equal(
        detachedHistory.rows.filter((row) => row.source === "catalog_deletion")
          .length,
        1
      );
      assert.equal(detachedHistory.rows.at(-1).on_hand_after, 0);
      await assert.rejects(
        pool.query(
          "UPDATE inventory_history SET sku_snapshot='MUTATED' WHERE variant_id_snapshot=$1",
          [rollbackVariant.id]
        ),
        /Inventory history is immutable/i
      );
      await assert.rejects(
        pool.query(
          "DELETE FROM inventory_history WHERE variant_id_snapshot=$1",
          [rollbackVariant.id]
        ),
        /Inventory history is immutable/i
      );
      const historicalApi = await inventoryService.listHistory(
        rollbackVariant.id
      );
      assert.equal(historicalApi.history.length, 2);
      assert.equal(
        historicalApi.history[0].variantIdSnapshot,
        rollbackVariant.id
      );
      await migrate("down", 2);
      await assert.rejects(
        migrate("down", 1),
        /rollback would risk inventory history loss/i
      );
      await migrate("up", 2);
      await migrate("up", total - 12);
      const reused = await productService.createVariant(
        rollbackProduct.id,
        {
          sku: rollbackVariant.sku,
          regularPriceCents: 1200,
          isRegularPriceOverridden: true,
          isDefault: true,
          optionValueIds: [],
          productVersion: deletedVariant.productVersion,
        },
        actorUserId
      );
      assert.equal(reused.variant.sku, rollbackVariant.sku);

      rollbackProduct = await productService.getProduct(rollbackProduct.id);
      await pool.query(
        `CREATE TABLE synthetic_variant_reference (
          variant_id uuid PRIMARY KEY REFERENCES product_variants(id) ON DELETE RESTRICT
        )`
      );
      syntheticVariantReferenceCreated = true;
      await pool.query(
        "INSERT INTO synthetic_variant_reference(variant_id) VALUES ($1)",
        [reused.variant.id]
      );
      await assertBlocked(
        productService.deleteVariant(
          rollbackProduct.id,
          reused.variant.id,
          {
            productVersion: rollbackProduct.version,
            version: reused.variant.version,
          },
          actorUserId
        ),
        "VARIANT_DELETE_BLOCKED"
      );
      await pool.query("DROP TABLE synthetic_variant_reference");
      syntheticVariantReferenceCreated = false;
      await assert.rejects(
        productService.deleteVariant(
          rollbackProduct.id,
          rollbackProduct.variants[0].id,
          {
            productVersion: rollbackProduct.version - 1,
            version: rollbackProduct.variants[0].version,
          },
          actorUserId
        ),
        (error) => error.code === "PRODUCT_VERSION_CONFLICT"
      );

      let archivedProduct = await createDraft(
        productService,
        actorUserId,
        "archived-variant"
      );
      const archivedVariant = archivedProduct.variants[0];
      archivedProduct = await productService.transitionProduct(
        archivedProduct.id,
        "archive",
        archivedProduct.version,
        actorUserId
      );
      await productService.deleteVariant(
        archivedProduct.id,
        archivedVariant.id,
        {
          productVersion: archivedProduct.version,
          version: archivedVariant.version,
        },
        actorUserId
      );
      archivedProduct = await productService.getProduct(archivedProduct.id);
      assert.equal(
        archivedProduct.variants.some(
          (variant) => variant.id === archivedVariant.id
        ),
        false
      );

      const inventoryProduct = await createDraft(
        productService,
        actorUserId,
        "inventory"
      );
      const inventoryVariant = inventoryProduct.variants[0];
      await inventoryService.adjustInventory(
        inventoryVariant.id,
        {
          requestId: createId(),
          quantityChange: 2,
          reason: "new_stock_received",
        },
        actorUserId
      );
      const reservationClient = await pool.connect(),
        reservationHistoryId = createId();
      try {
        await reservationClient.query("BEGIN");
        await reservationClient.query(
          `INSERT INTO inventory_history
            (id,request_id,variant_id,on_hand_before,on_hand_change,on_hand_after,
             reserved_before,reserved_change,reserved_after,available_before,
             available_after,source,source_reference_type,source_reference_id)
           VALUES ($1,$2,$3,2,0,2,0,1,1,2,1,'reservation','qa','reservation-1')`,
          [reservationHistoryId, createId(), inventoryVariant.id]
        );
        await reservationClient.query(
          `UPDATE inventory_levels
              SET reserved_quantity=1,last_history_id=$2,version=version+1,
                  updated_at=now(),updated_by_user_id=$3
            WHERE variant_id=$1`,
          [inventoryVariant.id, reservationHistoryId, actorUserId]
        );
        await reservationClient.query("COMMIT");
      } catch (error) {
        await reservationClient.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        reservationClient.release();
      }
      await assertBlocked(
        productService.deleteVariant(
          inventoryProduct.id,
          inventoryVariant.id,
          {
            productVersion: inventoryProduct.version,
            version: inventoryVariant.version,
          },
          actorUserId
        ),
        "VARIANT_DELETE_BLOCKED"
      );
      await assertBlocked(
        productService.deleteProduct(
          inventoryProduct.id,
          { version: inventoryProduct.version },
          actorUserId
        ),
        "PRODUCT_DELETE_BLOCKED"
      );

      let activeProduct = await createDraft(
        productService,
        actorUserId,
        "active"
      );
      await pool.query(
        `UPDATE catalog_products
            SET brand_id=$2,category_id=$3,description='Deletion test',
                version=version+1,updated_at=now(),updated_by_user_id=$4
          WHERE id=$1`,
        [activeProduct.id, brandId, categoryId, actorUserId]
      );
      await insertImage(activeProduct.id, actorUserId);
      activeProduct = await productService.getProduct(activeProduct.id);
      activeProduct = await productService.transitionProduct(
        activeProduct.id,
        "activate",
        activeProduct.version,
        actorUserId
      );
      await assertBlocked(
        productService.deleteProduct(
          activeProduct.id,
          { version: activeProduct.version },
          actorUserId
        ),
        "PRODUCT_DELETE_BLOCKED"
      );
      activeProduct = await productService.getProduct(activeProduct.id);
      await assertBlocked(
        productService.deleteVariant(
          activeProduct.id,
          activeProduct.variants[0].id,
          {
            productVersion: activeProduct.version,
            version: activeProduct.variants[0].version,
          },
          actorUserId
        ),
        "VARIANT_DELETE_BLOCKED"
      );
      activeProduct = await productService.updateProduct(
        activeProduct.id,
        {
          name: activeProduct.name,
          slug: `${activeProduct.slug}-renamed`,
          brandId: activeProduct.brandId,
          categoryId: activeProduct.categoryId,
          description: activeProduct.description,
          ingredients: activeProduct.ingredients,
          howToUse: activeProduct.howToUse,
          warnings: activeProduct.warnings,
          isFeatured: activeProduct.isFeatured,
          basePriceCents: activeProduct.basePriceCents,
          version: activeProduct.version,
        },
        actorUserId
      );
      activeProduct = await productService.transitionProduct(
        activeProduct.id,
        "archive",
        activeProduct.version,
        actorUserId
      );
      await productService.deleteProduct(
        activeProduct.id,
        { version: activeProduct.version },
        actorUserId
      );
      const publishedDeletion = await pool.query(
        `SELECT
          (SELECT count(*) FROM catalog_products WHERE id=$1)::integer product,
          (SELECT count(*) FROM product_slug_history WHERE product_id=$1)::integer slugs,
          (SELECT count(*) FROM audit_events
            WHERE action='catalog.product.deleted' AND target_id=$1::text)::integer audit`,
        [activeProduct.id]
      );
      assert.deepEqual(publishedDeletion.rows[0], {
        product: 0,
        slugs: 0,
        audit: 1,
      });

      let activeVariantsProduct = await productService.createProduct(
        {
          name: "Delete archived Active variant",
          slug: "delete-archived-active-variant",
          brandId,
          categoryId,
          description: "Deletion test",
          basePriceCents: 1200,
        },
        actorUserId
      );
      const activeOptionTypeId = createId(),
        firstValueId = createId(),
        secondValueId = createId();
      await insertImage(activeVariantsProduct.id, actorUserId);
      await productService.replaceConfiguration(
        activeVariantsProduct.id,
        {
          version: activeVariantsProduct.version,
          optionTypes: [
            {
              id: activeOptionTypeId,
              name: "Generic option",
              isActive: true,
              values: [
                {
                  id: firstValueId,
                  value: "First",
                  priceAdjustmentCents: 0,
                  isActive: true,
                },
                {
                  id: secondValueId,
                  value: "Second",
                  priceAdjustmentCents: 100,
                  isActive: true,
                },
              ],
            },
          ],
          variants: [
            {
              sku: "ACTIVE-FIRST",
              regularPriceCents: 1200,
              isRegularPriceOverridden: false,
              isDefault: false,
              isActive: true,
              optionValueIds: [firstValueId],
            },
            {
              sku: "ACTIVE-SECOND",
              regularPriceCents: 1300,
              isRegularPriceOverridden: false,
              isDefault: false,
              isActive: true,
              optionValueIds: [secondValueId],
            },
          ],
        },
        actorUserId
      );
      activeVariantsProduct = await productService.getProduct(
        activeVariantsProduct.id
      );
      activeVariantsProduct = await productService.transitionProduct(
        activeVariantsProduct.id,
        "activate",
        activeVariantsProduct.version,
        actorUserId
      );
      activeVariantsProduct = await productService.getProduct(
        activeVariantsProduct.id
      );
      const archivedActiveVariant = activeVariantsProduct.variants.find(
          (variant) => variant.sku === "ACTIVE-SECOND"
        ),
        archivedActiveResult = await productService.setVariantActive(
          activeVariantsProduct.id,
          archivedActiveVariant.id,
          false,
          {
            productVersion: activeVariantsProduct.version,
            version: archivedActiveVariant.version,
          },
          actorUserId
        );
      await productService.deleteVariant(
        activeVariantsProduct.id,
        archivedActiveVariant.id,
        {
          productVersion: archivedActiveResult.productVersion,
          version: archivedActiveResult.variant.version,
        },
        actorUserId
      );
      activeVariantsProduct = await productService.getProduct(
        activeVariantsProduct.id
      );
      assert.equal(activeVariantsProduct.status, "active");
      assert.equal(
        activeVariantsProduct.variants.some(
          (variant) => variant.id === archivedActiveVariant.id
        ),
        false
      );

      const target = await createDraft(
          productService,
          actorUserId,
          "target",
          false
        ),
        referring = await createDraft(
          productService,
          actorUserId,
          "referring",
          false
        );
      await productService.replaceCompleteLook(
        referring.id,
        { version: referring.version, relatedProductIds: [target.id] },
        actorUserId
      );
      await productService.deleteProduct(
        target.id,
        { version: target.version },
        actorUserId
      );
      const incomingRemoved = await pool.query(
        "SELECT count(*)::integer count FROM product_complete_look WHERE related_product_id=$1",
        [target.id]
      );
      assert.equal(incomingRemoved.rows[0].count, 0);

      let owned = await createDraft(
        productService,
        actorUserId,
        "owned",
        false
      );
      const ownedImage = await insertImage(owned.id, actorUserId),
        optionTypeId = createId(),
        optionValueId = createId();
      await productService.replaceQuickFacts(
        owned.id,
        {
          version: owned.version,
          quickFacts: [{ label: "Finish", value: "Radiant" }],
        },
        actorUserId
      );
      owned = await productService.getProduct(owned.id);
      await productService.replaceConfiguration(
        owned.id,
        {
          version: owned.version,
          optionTypes: [
            {
              id: optionTypeId,
              name: "Generic option",
              isActive: true,
              values: [
                {
                  id: optionValueId,
                  value: "Generic value",
                  priceAdjustmentCents: 200,
                  isActive: true,
                },
              ],
            },
          ],
          variants: [
            {
              sku: "DELETE-OWNED",
              regularPriceCents: 1400,
              isRegularPriceOverridden: false,
              salePriceCents: null,
              galleryImageId: ownedImage.id,
              isDefault: false,
              isActive: true,
              optionValueIds: [optionValueId],
            },
          ],
        },
        actorUserId
      );
      owned = await productService.getProduct(owned.id);
      const ownedVariant = owned.variants[0];
      await inventoryService.adjustInventory(
        ownedVariant.id,
        {
          requestId: createId(),
          quantityChange: 4,
          reason: "new_stock_received",
        },
        actorUserId
      );
      const outbound = await createDraft(
        productService,
        actorUserId,
        "outbound",
        false
      );
      await productService.replaceCompleteLook(
        owned.id,
        { version: owned.version, relatedProductIds: [outbound.id] },
        actorUserId
      );
      owned = await productService.getProduct(owned.id);
      const ownedDeletion = await productService.deleteProduct(
        owned.id,
        { version: owned.version },
        actorUserId
      );
      assert.equal(ownedDeletion.writtenOffInventoryQuantity, 4);
      const ownedCounts = await pool.query(
        `SELECT
          (SELECT count(*) FROM catalog_products WHERE id=$1)::integer product,
          (SELECT count(*) FROM product_variants WHERE product_id=$1)::integer variants,
          (SELECT count(*) FROM product_option_types WHERE product_id=$1)::integer option_types,
          (SELECT count(*) FROM product_images WHERE product_id=$1)::integer images,
          (SELECT count(*) FROM product_quick_facts WHERE product_id=$1)::integer facts,
          (SELECT count(*) FROM product_complete_look WHERE product_id=$1)::integer outgoing,
          (SELECT count(*) FROM catalog_brands WHERE id=$3)::integer brand,
          (SELECT count(*) FROM catalog_categories WHERE id=$4)::integer category,
          (SELECT count(*) FROM catalog_image_cleanup_queue
            WHERE storage_key=ANY($2::text[]))::integer queued`,
        [
          owned.id,
          [ownedImage.mainStorageKey, ownedImage.thumbnailStorageKey],
          brandId,
          categoryId,
        ]
      );
      assert.deepEqual(ownedCounts.rows[0], {
        product: 0,
        variants: 0,
        option_types: 0,
        images: 0,
        facts: 0,
        outgoing: 0,
        brand: 1,
        category: 1,
        queued: 2,
      });
      const productAudit = await pool.query(
        `SELECT metadata FROM audit_events
          WHERE action='catalog.product.deleted' AND target_id=$1`,
        [owned.id]
      );
      assert.equal(productAudit.rowCount, 1);
      assert.equal(productAudit.rows[0].metadata.name, owned.name);
      const ownedHistory = await pool.query(
        `SELECT variant_id,product_id_snapshot,variant_id_snapshot,
                product_name_snapshot,sku_snapshot,source
           FROM inventory_history WHERE variant_id_snapshot=$1`,
        [ownedVariant.id]
      );
      assert.ok(ownedHistory.rows.every((row) => row.variant_id === null));
      assert.equal(
        ownedHistory.rows.filter((row) => row.source === "catalog_deletion")
          .length,
        1
      );

      const protectedProduct = await createDraft(
        productService,
        actorUserId,
        "future-reference"
      );
      await inventoryService.adjustInventory(
        protectedProduct.variants[0].id,
        {
          requestId: createId(),
          quantityChange: 3,
          reason: "new_stock_received",
        },
        actorUserId
      );
      const protectedImage = await insertImage(
        protectedProduct.id,
        actorUserId
      );
      await pool.query(
        `CREATE TABLE synthetic_product_reference (
          product_id uuid PRIMARY KEY REFERENCES catalog_products(id) ON DELETE RESTRICT
        )`
      );
      syntheticReferenceCreated = true;
      await pool.query(
        "INSERT INTO synthetic_product_reference(product_id) VALUES ($1)",
        [protectedProduct.id]
      );
      await assertBlocked(
        productService.deleteProduct(
          protectedProduct.id,
          { version: protectedProduct.version },
          actorUserId
        ),
        "PRODUCT_DELETE_BLOCKED"
      );
      const rollbackState = await pool.query(
        `SELECT
          (SELECT count(*) FROM catalog_products WHERE id=$1)::integer product,
          (SELECT count(*) FROM product_images WHERE id=$2)::integer image,
          (SELECT count(*) FROM catalog_image_cleanup_queue
            WHERE storage_key=ANY($3::text[]))::integer queued,
          (SELECT count(*) FROM audit_events
            WHERE action='catalog.product.deleted' AND target_id=$1::text)::integer audit,
          (SELECT on_hand_quantity FROM inventory_levels
            WHERE variant_id=$4)::integer on_hand,
          (SELECT count(*) FROM inventory_history
            WHERE variant_id_snapshot=$4 AND source='catalog_deletion')::integer deletion_history`,
        [
          protectedProduct.id,
          protectedImage.id,
          [protectedImage.mainStorageKey, protectedImage.thumbnailStorageKey],
          protectedProduct.variants[0].id,
        ]
      );
      assert.deepEqual(rollbackState.rows[0], {
        product: 1,
        image: 1,
        queued: 0,
        audit: 0,
        on_hand: 3,
        deletion_history: 0,
      });

      const concurrent = await createDraft(
          productService,
          actorUserId,
          "concurrent"
        ),
        concurrentVariant = concurrent.variants[0];
      const outcomes = await Promise.allSettled([
        productService.deleteVariant(
          concurrent.id,
          concurrentVariant.id,
          {
            productVersion: concurrent.version,
            version: concurrentVariant.version,
          },
          actorUserId
        ),
        inventoryService.adjustInventory(
          concurrentVariant.id,
          {
            requestId: createId(),
            quantityChange: 1,
            reason: "new_stock_received",
          },
          actorUserId
        ),
      ]);
      assert.ok(
        [1, 2].includes(
          outcomes.filter((outcome) => outcome.status === "fulfilled").length
        )
      );
      const concurrentState = await pool.query(
        `SELECT variant.id,level.on_hand_quantity,
                (SELECT count(*) FROM inventory_history history
                  WHERE history.variant_id_snapshot=variant.id)::integer history_count
           FROM product_variants variant
           LEFT JOIN inventory_levels level ON level.variant_id=variant.id
          WHERE variant.id=$1`,
        [concurrentVariant.id]
      );
      if (concurrentState.rowCount) {
        assert.equal(concurrentState.rows[0].on_hand_quantity, 1);
        assert.equal(concurrentState.rows[0].history_count, 1);
      } else {
        const detachedConcurrent = await pool.query(
          `SELECT variant_id,source,on_hand_after FROM inventory_history
            WHERE variant_id_snapshot=$1 ORDER BY occurred_at,id`,
          [concurrentVariant.id]
        );
        assert.ok(
          detachedConcurrent.rows.every((row) => row.variant_id === null)
        );
        if (detachedConcurrent.rowCount) {
          assert.equal(
            detachedConcurrent.rows.filter(
              (row) => row.source === "catalog_deletion"
            ).length,
            1
          );
          assert.equal(detachedConcurrent.rows.at(-1).on_hand_after, 0);
        }
      }

      let simpleProduct = await productService.createProduct(
        {
          name: "True Simple Product",
          slug: "true-simple-product",
          brandId,
          categoryId,
          description: "A zero-variant sellable product.",
          basePriceCents: 3700,
          sellableMode: "simple",
          simpleSku: "TRUE-SIMPLE-01",
          simpleSalePriceCents: 3500,
          simpleLowStockThreshold: 3,
        },
        actorUserId
      );
      await insertImage(simpleProduct.id, actorUserId);
      simpleProduct = await productService.transitionProduct(
        simpleProduct.id,
        "activate",
        simpleProduct.version,
        actorUserId
      );
      let simpleAggregate = await productService.getProduct(simpleProduct.id);
      assert.equal(simpleAggregate.sellableMode, "simple");
      assert.equal(simpleAggregate.variants.length, 0);
      assert.equal(simpleAggregate.onHandQuantity, 0);
      const simpleListing = await productService.listProducts({
        search: simpleAggregate.slug,
        status: "all",
      });
      assert.equal(simpleListing.products.length, 1);
      assert.equal(simpleListing.products[0].id, simpleAggregate.id);
      assert.equal(simpleListing.pagination.total, 1);
      let recoveredProduct = await productService.createProduct(
        {
          name: "Recovered zero-variant product",
          slug: "recovered-zero-variant-product",
          brandId,
          categoryId,
          description: "A recoverable Draft with no retained variants.",
          basePriceCents: 1800,
          sellableMode: "configurable",
        },
        actorUserId
      );
      await insertImage(recoveredProduct.id, actorUserId);
      recoveredProduct = await productService.updateProduct(
        recoveredProduct.id,
        {
          name: recoveredProduct.name,
          slug: recoveredProduct.slug,
          brandId,
          categoryId,
          description: "A recoverable Draft with no retained variants.",
          basePriceCents: 1800,
          sellableMode: "simple",
          simpleSku: "RECOVERED-NORMAL-01",
          simpleSalePriceCents: 1600,
          simpleLowStockThreshold: null,
          version: recoveredProduct.version,
        },
        actorUserId
      );
      assert.equal(recoveredProduct.sellableMode, "simple");
      recoveredProduct = await productService.transitionProduct(
        recoveredProduct.id,
        "activate",
        recoveredProduct.version,
        actorUserId
      );
      assert.equal(recoveredProduct.status, "active");
      await inventoryService.adjustInventory(
        simpleProduct.id,
        {
          requestId: createId(),
          quantityChange: 10,
          reason: "new_stock_received",
          version: simpleAggregate.simpleInventoryVersion,
        },
        actorUserId
      );
      simpleProduct = await productService.transitionProduct(
        simpleProduct.id,
        "archive",
        simpleProduct.version,
        actorUserId
      );
      simpleProduct = await productService.transitionProduct(
        simpleProduct.id,
        "restore",
        simpleProduct.version,
        actorUserId
      );
      simpleProduct = await productService.transitionProduct(
        simpleProduct.id,
        "activate",
        simpleProduct.version,
        actorUserId
      );
      simpleProduct = await productService.transitionProduct(
        simpleProduct.id,
        "draft",
        simpleProduct.version,
        actorUserId
      );
      assert.equal(simpleProduct.status, "draft");

      const simpleOptionTypeId = createId(),
        simpleFirstValueId = createId(),
        simpleSecondValueId = createId(),
        simpleFirstVariantId = createId(),
        simpleSecondVariantId = createId();
      await assert.rejects(
        productService.replaceConfiguration(
          simpleProduct.id,
          {
            version: simpleProduct.version,
            optionTypes: [
              {
                id: simpleOptionTypeId,
                name: "Pack",
                isActive: true,
                values: [
                  {
                    id: simpleFirstValueId,
                    value: "Single",
                    isActive: true,
                    priceAdjustmentCents: 0,
                  },
                ],
              },
            ],
            variants: [
              {
                id: simpleFirstVariantId,
                sku: "TRUE-CONFIG-01",
                regularPriceCents: null,
                isRegularPriceOverridden: false,
                isDefault: false,
                isActive: true,
                optionValueIds: [simpleFirstValueId],
              },
            ],
            stockAllocations: [
              { variantId: simpleFirstVariantId, quantity: 9 },
            ],
          },
          actorUserId
        ),
        /Variation stock must total 10 units\. Currently assigned: 9\./i
      );
      const allocationRollback = await pool.query(
        `SELECT level.on_hand_quantity,
                (SELECT count(*) FROM product_variants WHERE product_id=$1)::integer variants,
                (SELECT count(*) FROM product_option_types WHERE product_id=$1)::integer options
           FROM simple_inventory_levels level WHERE level.product_id=$1`,
        [simpleProduct.id]
      );
      assert.deepEqual(allocationRollback.rows[0], {
        on_hand_quantity: 10,
        variants: 0,
        options: 0,
      });

      /* A Draft that never held Simple stock has nothing to conserve, so each
         new Variation takes its own independent starting stock. */
      const freshProduct = await productService.createProduct(
          {
            name: "Fresh Configurable Draft",
            slug: "fresh-configurable-draft",
            brandId,
            categoryId,
            description: "A Draft given Variations before it ever held stock.",
            basePriceCents: 2500,
            sellableMode: "simple",
            simpleSku: "FRESH-CONFIG-00",
            simpleSalePriceCents: null,
            simpleLowStockThreshold: null,
          },
          actorUserId
        ),
        freshOptionTypeId = createId(),
        freshFirstValueId = createId(),
        freshSecondValueId = createId(),
        freshFirstVariantId = createId(),
        freshSecondVariantId = createId(),
        freshConfiguration = {
          optionTypes: [
            {
              id: freshOptionTypeId,
              name: "Size",
              isActive: true,
              values: [
                {
                  id: freshFirstValueId,
                  value: "60 Gummies",
                  isActive: true,
                  priceAdjustmentCents: 0,
                },
                {
                  id: freshSecondValueId,
                  value: "120 Gummies",
                  isActive: true,
                  priceAdjustmentCents: 1000,
                },
              ],
            },
          ],
          variants: [
            {
              id: freshFirstVariantId,
              sku: "FRESH-CONFIG-60",
              regularPriceCents: null,
              isRegularPriceOverridden: false,
              salePriceCents: null,
              isDefault: false,
              isActive: true,
              optionValueIds: [freshFirstValueId],
            },
            {
              id: freshSecondVariantId,
              sku: "FRESH-CONFIG-120",
              regularPriceCents: null,
              isRegularPriceOverridden: false,
              salePriceCents: null,
              isDefault: false,
              isActive: true,
              optionValueIds: [freshSecondValueId],
            },
          ],
        };
      await productService.replaceConfiguration(
        freshProduct.id,
        {
          ...freshConfiguration,
          version: freshProduct.version,
          stockAllocations: [
            { variantId: freshFirstVariantId, quantity: 5 },
            { variantId: freshSecondVariantId, quantity: 3 },
          ],
        },
        actorUserId
      );
      const freshConfigured = await productService.getProduct(freshProduct.id);
      assert.equal(freshConfigured.sellableMode, "configurable");
      assert.deepEqual(
        Object.fromEntries(
          freshConfigured.variants.map((variant) => [
            variant.sku,
            variant.onHandQuantity,
          ])
        ),
        { "FRESH-CONFIG-60": 5, "FRESH-CONFIG-120": 3 }
      );
      const firstConfiguration = await productService.replaceConfiguration(
        simpleProduct.id,
        {
          version: simpleProduct.version,
          optionTypes: [
            {
              id: simpleOptionTypeId,
              name: "Pack",
              isActive: true,
              values: [
                {
                  id: simpleFirstValueId,
                  value: "Single",
                  isActive: true,
                  priceAdjustmentCents: 0,
                },
                {
                  id: simpleSecondValueId,
                  value: "Double",
                  isActive: true,
                  priceAdjustmentCents: 500,
                },
              ],
            },
          ],
          variants: [
            {
              id: simpleFirstVariantId,
              sku: "TRUE-CONFIG-01",
              regularPriceCents: null,
              isRegularPriceOverridden: false,
              salePriceCents: null,
              isDefault: false,
              isActive: true,
              optionValueIds: [simpleFirstValueId],
            },
            {
              id: simpleSecondVariantId,
              sku: "TRUE-CONFIG-02",
              regularPriceCents: null,
              isRegularPriceOverridden: false,
              salePriceCents: null,
              isDefault: false,
              isActive: true,
              optionValueIds: [simpleSecondValueId],
            },
          ],
          stockAllocations: [
            { variantId: simpleFirstVariantId, quantity: 4 },
            { variantId: simpleSecondVariantId, quantity: 6 },
          ],
        },
        actorUserId
      );
      let configured = {
        product: await productService.getProduct(simpleProduct.id),
        transferId: firstConfiguration.transferId,
        transferredQuantity: firstConfiguration.transferredQuantity,
      };
      assert.equal(configured.product.sellableMode, "configurable");
      assert.equal(configured.transferredQuantity, 10);
      assert.deepEqual(
        configured.product.variants.map((variant) => variant.onHandQuantity),
        [4, 6]
      );
      const balancedOutbound = await pool.query(
        `SELECT COALESCE(sum(on_hand_change),0)::integer total,count(*)::integer movements
           FROM inventory_history WHERE source='catalog_mode_transfer' AND source_reference_id=$1`,
        [configured.transferId]
      );
      assert.deepEqual(balancedOutbound.rows[0], { total: 0, movements: 3 });

      const firstConfiguredVariant = configured.product.variants.find(
        (variant) => variant.id === simpleFirstVariantId
      );
      const originalConfiguredSku = firstConfiguredVariant.sku;
      const skuUpdate = await productService.updateVariantSku(
        simpleProduct.id,
        simpleFirstVariantId,
        {
          sku: "TRUE-CONFIG-EDITED",
          version: firstConfiguredVariant.version,
          productVersion: configured.product.version,
        },
        actorUserId
      );
      configured = {
        ...configured,
        product: await productService.getProduct(simpleProduct.id),
      };
      assert.equal(configured.product.version, skuUpdate.productVersion);
      const retainedTransferSku = await pool.query(
        `SELECT DISTINCT sku_snapshot FROM inventory_history
          WHERE variant_id_snapshot=$1 AND source='catalog_mode_transfer'`,
        [simpleFirstVariantId]
      );
      assert.deepEqual(retainedTransferSku.rows, [
        { sku_snapshot: originalConfiguredSku },
      ]);

      await inventoryService.adjustInventory(
        simpleFirstVariantId,
        {
          requestId: createId(),
          quantityChange: 2147483643,
          reason: "inventory_correction",
        },
        actorUserId
      );
      await assert.rejects(
        productService.convertSellableMode(
          simpleProduct.id,
          {
            version: configured.product.version,
            targetMode: "simple",
            simpleSku: "TRUE-SIMPLE-02",
            confirmAggregation: true,
          },
          actorUserId
        ),
        (error) => error.code === "MODE_CONVERSION_STOCK_OVERFLOW"
      );
      await assert.rejects(
        productService.removeAllVariants(
          simpleProduct.id,
          {
            version: configured.product.version,
            productSku: "TRUE-SIMPLE-02",
            confirmRemoval: true,
          },
          actorUserId
        ),
        (error) => error.code === "REMOVE_ALL_VARIANTS_STOCK_OVERFLOW"
      );
      assert.equal(
        (await productService.getProduct(simpleProduct.id)).sellableMode,
        "configurable"
      );
      await inventoryService.adjustInventory(
        simpleFirstVariantId,
        {
          requestId: createId(),
          quantityChange: -2147483643,
          reason: "inventory_correction",
        },
        actorUserId
      );

      const conversionReservationId = createId(),
        conversionReservationHistoryId = createId();
      await pool.query(
        `INSERT INTO inventory_history
          (id,request_id,variant_id,on_hand_before,on_hand_change,on_hand_after,
           reserved_before,reserved_change,reserved_after,available_before,available_after,
           source,source_reference_type,source_reference_id)
         VALUES($1,$2,$3,4,0,4,0,1,1,4,3,'reservation','order',$4)`,
        [
          conversionReservationHistoryId,
          createId(),
          simpleFirstVariantId,
          conversionReservationId,
        ]
      );
      await pool.query(
        `UPDATE inventory_levels SET reserved_quantity=1,last_history_id=$2,
          version=version+1,updated_at=now() WHERE variant_id=$1`,
        [simpleFirstVariantId, conversionReservationHistoryId]
      );
      await assert.rejects(
        productService.convertSellableMode(
          simpleProduct.id,
          {
            version: configured.product.version,
            targetMode: "simple",
            simpleSku: "TRUE-SIMPLE-02",
            confirmAggregation: true,
          },
          actorUserId
        ),
        (error) => error.code === "MODE_CONVERSION_RESERVED"
      );
      await assert.rejects(
        productService.removeAllVariants(
          simpleProduct.id,
          {
            version: configured.product.version,
            productSku: "TRUE-SIMPLE-02",
            confirmRemoval: true,
          },
          actorUserId
        ),
        (error) => error.code === "REMOVE_ALL_VARIANTS_RESERVED"
      );
      const conversionReleaseHistoryId = createId();
      await pool.query(
        `INSERT INTO inventory_history
          (id,request_id,variant_id,on_hand_before,on_hand_change,on_hand_after,
           reserved_before,reserved_change,reserved_after,available_before,available_after,
           source,source_reference_type,source_reference_id)
         VALUES($1,$2,$3,4,0,4,1,-1,0,3,4,'reservation_release','order',$4)`,
        [
          conversionReleaseHistoryId,
          createId(),
          simpleFirstVariantId,
          conversionReservationId,
        ]
      );
      await pool.query(
        `UPDATE inventory_levels SET reserved_quantity=0,last_history_id=$2,
          version=version+1,updated_at=now() WHERE variant_id=$1`,
        [simpleFirstVariantId, conversionReleaseHistoryId]
      );
      await assert.rejects(
        productService.removeAllVariants(
          simpleProduct.id,
          {
            version: configured.product.version - 1,
            productSku: "TRUE-SIMPLE-02",
            confirmRemoval: true,
          },
          actorUserId
        ),
        (error) => error.code === "PRODUCT_VERSION_CONFLICT"
      );

      const removedAll = await productService.removeAllVariants(
        simpleProduct.id,
        {
          version: configured.product.version,
          productSku: "TRUE-SIMPLE-02",
          productSalePriceCents: null,
          productLowStockThreshold: null,
          confirmRemoval: true,
        },
        actorUserId
      );
      const simpleAgain = {
        product: await productService.getProduct(simpleProduct.id),
        transferId: (
          await pool.query(
            `SELECT source_reference_id FROM inventory_history
              WHERE source='catalog_mode_transfer' AND variant_id_snapshot=$1
              ORDER BY occurred_at DESC,id DESC LIMIT 1`,
            [simpleFirstVariantId]
          )
        ).rows[0].source_reference_id,
      };
      assert.equal(removedAll.removedVariantCount, 2);
      assert.equal(removedAll.transferredQuantity, 10);
      assert.equal(simpleAgain.product.sellableMode, "simple");
      assert.equal(simpleAgain.product.onHandQuantity, 10);
      assert.equal(simpleAgain.product.variants.length, 0);
      assert.equal(simpleAgain.product.optionTypes[0].isActive, true);
      const balancedInbound = await pool.query(
        `SELECT COALESCE(sum(on_hand_change),0)::integer total,count(*)::integer movements
           FROM inventory_history WHERE source='catalog_mode_transfer' AND source_reference_id=$1`,
        [simpleAgain.transferId]
      );
      assert.deepEqual(balancedInbound.rows[0], { total: 0, movements: 3 });

      let retainedConfiguration = simpleAgain.product;
      await assert.rejects(
        productService.deleteOptionValue(
          simpleProduct.id,
          simpleOptionTypeId,
          simpleFirstValueId,
          { version: retainedConfiguration.version },
          actorUserId
        ),
        (error) => error.code === "OPTION_VALUE_DELETE_BLOCKED"
      );
      await productService.replaceConfiguration(
        simpleProduct.id,
        {
          version: retainedConfiguration.version,
          optionTypes: [],
          variants: [],
        },
        actorUserId
      );
      retainedConfiguration = await productService.getProduct(simpleProduct.id);
      for (const optionValueId of [simpleFirstValueId, simpleSecondValueId]) {
        await productService.deleteOptionValue(
          simpleProduct.id,
          simpleOptionTypeId,
          optionValueId,
          { version: retainedConfiguration.version },
          actorUserId
        );
        retainedConfiguration = await productService.getProduct(
          simpleProduct.id
        );
      }
      await productService.deleteOptionType(
        simpleProduct.id,
        simpleOptionTypeId,
        { version: retainedConfiguration.version },
        actorUserId
      );
      retainedConfiguration = await productService.getProduct(simpleProduct.id);
      assert.equal(retainedConfiguration.variants.length, 0);
      assert.equal(retainedConfiguration.optionTypes.length, 0);
      let finalVariantProduct = await productService.createProduct(
        {
          name: "Final retained variant guard",
          slug: "final-retained-variant-guard",
          basePriceCents: 1200,
          sellableMode: "configurable",
        },
        actorUserId
      );
      await productService.createVariant(
        finalVariantProduct.id,
        {
          sku: "FINAL-RETAINED-01",
          regularPriceCents: 1200,
          isRegularPriceOverridden: true,
          isDefault: true,
          optionValueIds: [],
          productVersion: finalVariantProduct.version,
        },
        actorUserId
      );
      finalVariantProduct = await productService.getProduct(
        finalVariantProduct.id
      );
      await assert.rejects(
        productService.deleteVariant(
          finalVariantProduct.id,
          finalVariantProduct.variants[0].id,
          {
            version: finalVariantProduct.variants[0].version,
            productVersion: finalVariantProduct.version,
          },
          actorUserId
        ),
        (error) => error.code === "REMOVE_ALL_VARIANTS_REQUIRED"
      );
      await assert.rejects(
        productService.createVariant(
          rollbackProduct.id,
          {
            sku: "TRUE-SIMPLE-02",
            regularPriceCents: 1200,
            isRegularPriceOverridden: true,
            isDefault: true,
            optionValueIds: [],
            productVersion: (
              await productService.getProduct(rollbackProduct.id)
            ).version,
          },
          actorUserId
        ),
        (error) => error.code === "PRODUCT_CONFLICT"
      );
      const skuRace = await Promise.allSettled(
        ["a", "b"].map((suffix) =>
          productService.createProduct(
            {
              name: `Concurrent SKU ${suffix}`,
              slug: `concurrent-sku-${suffix}`,
              brandId,
              categoryId,
              basePriceCents: 1200,
              sellableMode: "simple",
              simpleSku: "CONCURRENT-GLOBAL-SKU",
            },
            actorUserId
          )
        )
      );
      assert.equal(
        skuRace.filter((outcome) => outcome.status === "fulfilled").length,
        1,
        skuRace
          .filter((outcome) => outcome.status === "rejected")
          .map((outcome) => `${outcome.reason.code}: ${outcome.reason.message}`)
          .join("; ")
      );
      assert.equal(
        skuRace.filter(
          (outcome) =>
            outcome.status === "rejected" &&
            outcome.reason.code === "SKU_CONFLICT"
        ).length,
        1
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::integer count FROM catalog_skus WHERE sku='CONCURRENT-GLOBAL-SKU'"
          )
        ).rows[0].count,
        1
      );
      await migrate("down", total - 12);
      await assert.rejects(
        migrate("down", 2),
        /rollback would lose or misrepresent Simple-product inventory history/i
      );

      const audit = await pool.query(
        `SELECT action,target_id FROM audit_events
          WHERE action IN ('catalog.variant.deleted','catalog.product.deleted')`
      );
      assert.ok(
        audit.rows.some((row) => row.action === "catalog.variant.deleted")
      );
      assert.ok(
        audit.rows.some((row) => row.action === "catalog.product.deleted")
      );
    } finally {
      if (targetVerified) {
        if (syntheticVariantReferenceCreated)
          await pool
            .query("DROP TABLE IF EXISTS synthetic_variant_reference")
            .catch(() => {});
        if (syntheticReferenceCreated)
          await pool
            .query("DROP TABLE IF EXISTS synthetic_product_reference")
            .catch(() => {});
        await pool.query("TRUNCATE catalog_products CASCADE").catch(() => {});
        await pool.query("TRUNCATE inventory_history CASCADE").catch(() => {});
        await migrate("down", total).catch(() => {});
        await migrate("up").catch(() => {});
      }
      await pool.end();
    }
  }
);
