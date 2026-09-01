import assert from "node:assert/strict";
import { access, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import bcrypt from "bcryptjs";
import { config as loadEnvironment } from "dotenv";
import pg from "pg";
import { runner } from "node-pg-migrate";
import sharp from "sharp";
import { createApp } from "../app.js";
import { createCatalogBrandService } from "../services/catalogBrandService.js";
import { createCatalogCategoryService } from "../services/catalogCategoryService.js";
import { createCatalogImageCleanupService } from "../services/catalogImageCleanupService.js";
import { createCatalogImageService } from "../services/catalogImageService.js";
import { createCatalogProductService } from "../services/catalogProductService.js";
import {
  createStorageKey,
  ImageStorageError,
} from "../services/imageStorageAdapter.js";
import { createInventoryService } from "../services/inventoryService.js";
import { createRecommendationService } from "../services/recommendationService.js";
import { createId } from "../utils/authTokens.js";

loadEnvironment({
  path: fileURLToPath(new URL("../.env.test", import.meta.url)),
  quiet: true,
});

const REQUIRED_DATABASE = "cosmic_beauty_test";
const REQUIRED_ROLE = "cosmic_beauty_app";
const CLIENT_URL = "http://localhost:5173";
const SYNTHETIC_PASSWORD = "synthetic Phase Three passphrase";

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

async function getMigrationCounts() {
  const entries = await readdir(migrationsDirectory, { withFileTypes: true });
  const migrationNames = entries
    .filter(
      (entry) => entry.isFile() && /^\d+_[a-z0-9_]+[.]js$/i.test(entry.name)
    )
    .map((entry) => entry.name)
    .sort();
  const numbered = (minimum, maximum) =>
    migrationNames.filter((name) => {
      const number = Number.parseInt(name.split("_", 1)[0], 10);
      return number >= minimum && number <= maximum;
    });
  return {
    names: migrationNames,
    total: migrationNames.length,
    phaseOneTwo: numbered(1, 2).length,
    phaseThree: numbered(3, 5).length,
    usernameAmendment: numbered(6, 6).length,
    emailAmendment: numbered(7, 7).length,
    pricingAmendment: numbered(8, 8).length,
    deletionAmendment: numbered(9, 9).length,
    deletionCorrection: numbered(10, 10).length,
    simpleProductAmendment: numbered(11, 11).length,
    setsAmendment: numbered(12, 12).length,
    taxonomyDeletionCleanup: numbered(13, 13).length,
    ordersAmendment: numbered(14, 14).length,
    transactionsAmendment: numbered(15, 15).length,
    transactionMoneyAmendment: numbered(16, 16).length,
    websiteContentAmendment: numbered(17, 17).length,
    notificationsAmendment: numbered(18, 18).length,
    hierarchyAmendment: numbered(19, 19).length,
  };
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

async function verifyTarget(queryable = pool) {
  const result = await queryable.query(
    "SELECT current_database() database_name,current_user role_name"
  );
  assert.equal(result.rows[0].database_name, REQUIRED_DATABASE);
  assert.equal(result.rows[0].role_name, REQUIRED_ROLE);
  assert.equal(process.env.TEST_DB_USER, REQUIRED_ROLE);
  assert.equal(process.env.CONFIRM_DISPOSABLE_DATABASE, REQUIRED_DATABASE);
}

function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
    server.once("error", reject);
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function sessionCookie(response) {
  return response.headers.get("set-cookie")?.split(";", 1)[0];
}

function createMemoryImageStorage() {
  const files = new Map();
  const failingPuts = new Set();
  const failingDeletes = new Set();
  const failingExists = new Set();
  return {
    files,
    failingPuts,
    failingDeletes,
    failingExists,
    async initialize() {},
    async put(key, contents) {
      if (failingPuts.has(key)) throw new ImageStorageError("put");
      files.set(key, Buffer.from(contents));
    },
    async read(key) {
      if (!files.has(key)) {
        throw new ImageStorageError("read", { notFound: true });
      }
      return Buffer.from(files.get(key));
    },
    async delete(key) {
      if (failingDeletes.has(key)) throw new ImageStorageError("delete");
      files.delete(key);
    },
    async exists(key) {
      if (failingExists.has(key)) throw new ImageStorageError("exists");
      return files.has(key);
    },
  };
}

async function insertUser(role, username, email) {
  const id = createId();
  const hash = await bcrypt.hash(SYNTHETIC_PASSWORD, 4);
  await pool.query(
    `INSERT INTO admin_users
       (id,name,username,email,role,password_hash,password_set_at)
     VALUES ($1,$2,$3,$4,$5,$6,now())`,
    [id, `Synthetic ${role}`, username, email, role, hash]
  );
  return id;
}

async function expectTransactionFailure(operation, match) {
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
  assert.ok(failure, "Expected the database transaction to be rejected");
  if (match) {
    assert.match(`${failure.message ?? ""} ${failure.constraint ?? ""}`, match);
  }
  return failure;
}

async function withRejectingTrigger(
  { table, event, trigger, functionName },
  run
) {
  await pool.query(`
    CREATE FUNCTION ${functionName}() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'Synthetic inventory persistence failure';
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER ${trigger} ${event} ON ${table}
      FOR EACH ROW EXECUTE FUNCTION ${functionName}();
  `);
  try {
    await run();
  } finally {
    await pool.query(`DROP TRIGGER IF EXISTS ${trigger} ON ${table}`);
    await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
  }
}

async function assertArchiveLifecycleTuples(table, id, actorUserId) {
  assert.ok(id, `Expected a ${table} lifecycle fixture identifier`);
  const fixture = await pool.query(`SELECT id FROM ${table} WHERE id=$1`, [id]);
  assert.equal(
    fixture.rowCount,
    1,
    `Expected the ${table} lifecycle fixture to exist`
  );
  const invalidTuples = [
    { isActive: true, hasArchivedAt: true, hasActor: false },
    { isActive: true, hasArchivedAt: false, hasActor: true },
    { isActive: true, hasArchivedAt: true, hasActor: true },
    { isActive: false, hasArchivedAt: false, hasActor: false },
    { isActive: false, hasArchivedAt: true, hasActor: false },
    { isActive: false, hasArchivedAt: false, hasActor: true },
  ];
  for (const tuple of invalidTuples) {
    await expectTransactionFailure(
      (client) =>
        client.query(
          `UPDATE ${table}
              SET is_active=$2,
                  archived_at=CASE WHEN $3 THEN now() ELSE NULL::timestamptz END,
                  archived_by_user_id=CASE WHEN $4 THEN $5::uuid ELSE NULL::uuid END,
                  updated_at=now(),updated_by_user_id=$5
            WHERE id=$1`,
          [id, tuple.isActive, tuple.hasArchivedAt, tuple.hasActor, actorUserId]
        ),
      /archive_check|check constraint/i
    );
  }
}

async function assertImageLifecycleTuples({
  imageId,
  actorUserId,
  mainStorageKey,
  thumbnailStorageKey,
}) {
  const invalidTuples = [
    {
      hasArchivedAt: true,
      hasArchiveActor: false,
      hasPurgeAfter: false,
      hasPurgedAt: false,
      hasPurgeActor: false,
      hasMain: true,
      hasThumbnail: true,
    },
    {
      hasArchivedAt: false,
      hasArchiveActor: true,
      hasPurgeAfter: false,
      hasPurgedAt: false,
      hasPurgeActor: false,
      hasMain: true,
      hasThumbnail: true,
    },
    {
      hasArchivedAt: false,
      hasArchiveActor: true,
      hasPurgeAfter: true,
      hasPurgedAt: false,
      hasPurgeActor: false,
      hasMain: true,
      hasThumbnail: true,
    },
    {
      hasArchivedAt: true,
      hasArchiveActor: false,
      hasPurgeAfter: true,
      hasPurgedAt: false,
      hasPurgeActor: false,
      hasMain: true,
      hasThumbnail: true,
    },
    {
      hasArchivedAt: true,
      hasArchiveActor: true,
      hasPurgeAfter: false,
      hasPurgedAt: false,
      hasPurgeActor: false,
      hasMain: true,
      hasThumbnail: true,
    },
    {
      hasArchivedAt: false,
      hasArchiveActor: false,
      hasPurgeAfter: true,
      hasPurgedAt: false,
      hasPurgeActor: false,
      hasMain: true,
      hasThumbnail: true,
    },
    {
      hasArchivedAt: true,
      hasArchiveActor: true,
      hasPurgeAfter: true,
      hasPurgedAt: false,
      hasPurgeActor: true,
      hasMain: true,
      hasThumbnail: true,
    },
    {
      hasArchivedAt: true,
      hasArchiveActor: true,
      hasPurgeAfter: true,
      hasPurgedAt: true,
      hasPurgeActor: false,
      hasMain: true,
      hasThumbnail: true,
    },
    {
      hasArchivedAt: true,
      hasArchiveActor: true,
      hasPurgeAfter: true,
      hasPurgedAt: false,
      hasPurgeActor: false,
      hasMain: false,
      hasThumbnail: false,
    },
    {
      hasArchivedAt: true,
      hasArchiveActor: true,
      hasPurgeAfter: true,
      hasPurgedAt: true,
      hasPurgeActor: false,
      hasMain: true,
      hasThumbnail: false,
    },
    {
      hasArchivedAt: true,
      hasArchiveActor: true,
      hasPurgeAfter: true,
      hasPurgedAt: true,
      hasPurgeActor: false,
      hasMain: false,
      hasThumbnail: true,
    },
    {
      hasArchivedAt: false,
      hasArchiveActor: false,
      hasPurgeAfter: false,
      hasPurgedAt: false,
      hasPurgeActor: false,
      hasMain: false,
      hasThumbnail: false,
    },
    {
      hasArchivedAt: false,
      hasArchiveActor: false,
      hasPurgeAfter: false,
      hasPurgedAt: true,
      hasPurgeActor: false,
      hasMain: true,
      hasThumbnail: true,
    },
    {
      hasArchivedAt: false,
      hasArchiveActor: false,
      hasPurgeAfter: false,
      hasPurgedAt: false,
      hasPurgeActor: true,
      hasMain: true,
      hasThumbnail: true,
    },
    {
      hasArchivedAt: false,
      hasArchiveActor: false,
      hasPurgeAfter: true,
      hasPurgedAt: true,
      hasPurgeActor: false,
      hasMain: false,
      hasThumbnail: false,
    },
  ];
  for (const tuple of invalidTuples) {
    await expectTransactionFailure(
      (client) =>
        client.query(
          `UPDATE product_images
              SET archived_at=CASE WHEN $2 THEN now() ELSE NULL::timestamptz END,
                  archived_by_user_id=CASE WHEN $3 THEN $9::uuid ELSE NULL::uuid END,
                  purge_after=CASE WHEN $4 THEN now()+interval '30 days' ELSE NULL::timestamptz END,
                  purged_at=CASE WHEN $5 THEN now()+interval '31 days' ELSE NULL::timestamptz END,
                  purged_by_user_id=CASE WHEN $6 THEN $9::uuid ELSE NULL::uuid END,
                  main_storage_key=CASE WHEN $7 THEN $10::text ELSE NULL::text END,
                  thumbnail_storage_key=CASE WHEN $8 THEN $11::text ELSE NULL::text END,
                  updated_at=now(),updated_by_user_id=$9
            WHERE id=$1`,
          [
            imageId,
            tuple.hasArchivedAt,
            tuple.hasArchiveActor,
            tuple.hasPurgeAfter,
            tuple.hasPurgedAt,
            tuple.hasPurgeActor,
            tuple.hasMain,
            tuple.hasThumbnail,
            actorUserId,
            mainStorageKey,
            thumbnailStorageKey,
          ]
        ),
      /lifecycle_check|storage_keys_check|thirty days|check constraint/i
    );
  }
}

function productUpdate(product, overrides = {}) {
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
    version: product.version,
    ...overrides,
  };
}

async function insertImage({
  productId,
  actorUserId,
  imageStorage,
  displayOrder = 0,
  altText = "Synthetic catalog image",
}) {
  const id = createId();
  const mainStorageKey = createStorageKey(id, "main");
  const thumbnailStorageKey = createStorageKey(id, "thumbnail");
  await imageStorage.put(mainStorageKey, Buffer.from(`main-${id}`));
  await imageStorage.put(thumbnailStorageKey, Buffer.from(`thumb-${id}`));
  try {
    const result = await pool.query(
      `INSERT INTO product_images
        (id,product_id,main_storage_key,thumbnail_storage_key,media_type,
         main_width,main_height,main_byte_size,thumbnail_width,thumbnail_height,
         thumbnail_byte_size,alt_text,display_order,created_by_user_id,
         updated_by_user_id)
       VALUES ($1,$2,$3,$4,'image/webp',1200,1200,4096,480,480,1024,
               $5,$6,$7,$7)
       RETURNING *`,
      [
        id,
        productId,
        mainStorageKey,
        thumbnailStorageKey,
        altText,
        displayOrder,
        actorUserId,
      ]
    );
    return result.rows[0];
  } catch (error) {
    await imageStorage.delete(mainStorageKey);
    await imageStorage.delete(thumbnailStorageKey);
    throw error;
  }
}

async function createDefaultDraft({
  productService,
  actorUserId,
  brandId,
  categoryId,
  name,
  slug,
  sku,
  isFeatured = false,
}) {
  let product = await productService.createProduct(
    {
      name,
      slug,
      brandId,
      categoryId,
      description: "Synthetic integration-test description.",
      basePriceCents: 2500,
      isFeatured,
    },
    actorUserId
  );
  const configuration = await productService.replaceConfiguration(
    product.id,
    {
      version: product.version,
      optionTypes: [],
      variants: [
        {
          sku,
          regularPriceCents: 2500,
          salePriceCents: 2000,
          lowStockThreshold: 5,
          isDefault: true,
          isActive: true,
          optionValueIds: [],
        },
      ],
    },
    actorUserId
  );
  product = await productService.getProduct(product.id);
  assert.equal(product.version, configuration.version);
  return product;
}

async function createActiveProduct(options) {
  let product = await createDefaultDraft(options);
  await insertImage({
    productId: product.id,
    actorUserId: options.actorUserId,
    imageStorage: options.imageStorage,
  });
  product = await options.productService.transitionProduct(
    product.id,
    "activate",
    product.version,
    options.actorUserId
  );
  return options.productService.getProduct(product.id);
}

async function login(apiUrl, username) {
  const response = await fetch(`${apiUrl}/api/admin/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: CLIENT_URL },
    body: JSON.stringify({ username, password: SYNTHETIC_PASSWORD }),
  });
  assert.equal(response.status, 200);
  return {
    cookie: sessionCookie(response),
    body: await response.json(),
  };
}

function mutationHeaders(session, origin = CLIENT_URL) {
  return {
    Cookie: session.cookie,
    "Content-Type": "application/json",
    Origin: origin,
    "X-CSRF-Token": session.body.csrfToken,
  };
}

function multipartHeaders(session, origin = CLIENT_URL) {
  return {
    Cookie: session.cookie,
    Origin: origin,
    "X-CSRF-Token": session.body.csrfToken,
  };
}

function imageForm({ contents, filename, type, altText, expectedVersion }) {
  const form = new FormData();
  form.append("image", new Blob([contents], { type }), filename);
  form.append("altText", altText);
  form.append("expectedVersion", String(expectedVersion));
  return form;
}

async function syntheticImage(format = "png", options = {}) {
  const pipeline = sharp({
    create: {
      width: options.width ?? 48,
      height: options.height ?? 32,
      channels: 3,
      background: options.background ?? { r: 40, g: 80, b: 120 },
    },
  });
  if (options.orientation)
    pipeline.withMetadata({ orientation: options.orientation });
  return pipeline[format]().toBuffer();
}

async function temporaryImageFile(contents, mimetype = "image/png") {
  const file = {
    path: path.join(os.tmpdir(), `cosmic-product-image-${createId()}.upload`),
    mimetype,
  };
  await writeFile(file.path, contents);
  return file;
}

async function temporaryUploadNames() {
  return new Set(
    (await readdir(os.tmpdir())).filter((name) =>
      name.startsWith("cosmic-product-image-")
    )
  );
}

test(
  "Phase 3 disposable migration, catalog, image, inventory, permission, and concurrency lifecycle",
  { timeout: 180_000 },
  async (t) => {
    let server;
    let disposableTargetVerified = false;
    const imageStorage = createMemoryImageStorage();
    const context = {};
    try {
      await t.test(
        "verifies the disposable target and up-down-up lifecycle",
        async () => {
          await verifyTarget();
          disposableTargetVerified = true;
          const migrationCounts = await getMigrationCounts();
          assert.deepEqual(migrationCounts.names, [
            "001_admin_auth_foundation.js",
            "002_store_details.js",
            "003_catalog_categories_brands.js",
            "004_catalog_products_media.js",
            "005_inventory.js",
            "006_admin_username_authentication.js",
            "007_transactional_email.js",
            "008_dynamic_variant_pricing.js",
            "009_safe_variant_deletion.js",
            "010_permanent_catalog_deletion_correction.js",
            "011_simple_product_inventory.js",
            "012_sets_and_bundles.js",
            "013_taxonomy_deletion_cleanup.js",
            "014_orders_foundation.js",
            "015_transactions_foundation.js",
            "016_transactions_bigint_money.js",
            "017_website_content.js",
            "018_admin_notifications.js",
            "019_unlimited_category_hierarchy.js",
          ]);
          assert.equal(migrationCounts.phaseOneTwo, 2);
          assert.equal(migrationCounts.phaseThree, 3);
          assert.equal(migrationCounts.usernameAmendment, 1);
          assert.equal(migrationCounts.emailAmendment, 1);
          assert.equal(migrationCounts.pricingAmendment, 1);
          assert.equal(migrationCounts.deletionAmendment, 1);
          assert.equal(migrationCounts.deletionCorrection, 1);
          assert.equal(migrationCounts.simpleProductAmendment, 1);
          assert.equal(migrationCounts.setsAmendment, 1);
          assert.equal(migrationCounts.taxonomyDeletionCleanup, 1);
          assert.equal(migrationCounts.ordersAmendment, 1);
          assert.equal(migrationCounts.transactionsAmendment, 1);
          assert.equal(migrationCounts.transactionMoneyAmendment, 1);
          assert.equal(migrationCounts.websiteContentAmendment, 1);
          assert.equal(migrationCounts.notificationsAmendment, 1);
          assert.equal(migrationCounts.hierarchyAmendment, 1);
          await migrate("down", migrationCounts.total);
          await migrate("up", migrationCounts.phaseOneTwo);
          const migrationActorId = createId();
          await pool.query(
            `INSERT INTO admin_users (id,name,email,role)
             VALUES ($1,'Migration Boundary Actor','migration-boundary@example.test','admin')`,
            [migrationActorId]
          );
          await migrate("up", 1);
          const seededAtTaxonomyBoundary = await pool.query(
            `SELECT name FROM catalog_categories
              WHERE parent_id IS NULL AND created_by_user_id IS NULL
              ORDER BY display_order`
          );
          assert.deepEqual(
            seededAtTaxonomyBoundary.rows.map(({ name }) => name),
            ["Makeup", "Skincare", "Haircare", "Supplements", "Body Care"]
          );
          const taxonomyBoundary = await pool.query(
            `SELECT
               to_regclass('public.catalog_categories') categories,
               to_regclass('public.catalog_brands') brands,
               to_regclass('public.catalog_products') products,
               to_regprocedure('validate_catalog_category()') category_validator,
               to_regprocedure('validate_catalog_brand()') brand_validator,
               to_regprocedure('protect_active_product_taxonomy_dependencies()') product_dependencies,
               EXISTS (SELECT 1 FROM pg_trigger
                        WHERE tgname='catalog_category_integrity_trigger'
                          AND NOT tgisinternal) category_trigger,
               EXISTS (SELECT 1 FROM pg_trigger
                        WHERE tgname='catalog_brand_product_dependency_trigger'
                          AND NOT tgisinternal) brand_product_trigger`
          );
          assert.deepEqual(taxonomyBoundary.rows[0], {
            categories: "catalog_categories",
            brands: "catalog_brands",
            products: null,
            category_validator: "validate_catalog_category()",
            brand_validator: null,
            product_dependencies: null,
            category_trigger: true,
            brand_product_trigger: false,
          });
          const boundaryParentId = createId();
          const boundaryChildId = createId();
          const boundaryBrandId = createId();
          await pool.query(
            `INSERT INTO catalog_categories (id,name,display_order)
             VALUES ($1,'Migration Boundary Parent',100)`,
            [boundaryParentId]
          );
          await pool.query(
            `INSERT INTO catalog_categories (id,name,parent_id,display_order)
             VALUES ($1,'Migration Boundary Child',$2,0)`,
            [boundaryChildId, boundaryParentId]
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `INSERT INTO catalog_categories (id,name,parent_id,display_order)
                 VALUES ($1,'Migration Boundary Third Level',$2,0)`,
                [createId(), boundaryChildId]
              ),
            /one subcategory level/i
          );
          await pool.query(
            `UPDATE catalog_categories
                SET is_active=false,archived_at=now(),archived_by_user_id=$2,
                    updated_at=now(),updated_by_user_id=$2
              WHERE id=$1`,
            [boundaryChildId, migrationActorId]
          );
          await pool.query(
            `UPDATE catalog_categories
                SET is_active=true,archived_at=NULL,archived_by_user_id=NULL,
                    updated_at=now(),updated_by_user_id=$2
              WHERE id=$1`,
            [boundaryChildId, migrationActorId]
          );
          await pool.query(
            `INSERT INTO catalog_brands (id,name) VALUES ($1,'Migration Boundary Brand')`,
            [boundaryBrandId]
          );
          await pool.query(
            `UPDATE catalog_brands
                SET is_active=false,archived_at=now(),archived_by_user_id=$2,
                    updated_at=now(),updated_by_user_id=$2
              WHERE id=$1`,
            [boundaryBrandId, migrationActorId]
          );
          await pool.query(
            `UPDATE catalog_brands
                SET is_active=true,archived_at=NULL,archived_by_user_id=NULL,
                    updated_at=now(),updated_by_user_id=$2
              WHERE id=$1`,
            [boundaryBrandId, migrationActorId]
          );

          await migrate("up", 1);
          const productDependencyBoundary = await pool.query(
            `SELECT
               to_regclass('public.catalog_products') products,
               to_regprocedure('protect_active_product_taxonomy_dependencies()') dependency_function,
               EXISTS (SELECT 1 FROM pg_trigger
                        WHERE tgname='catalog_category_product_dependency_trigger'
                          AND NOT tgisinternal) category_trigger,
               EXISTS (SELECT 1 FROM pg_trigger
                        WHERE tgname='catalog_brand_product_dependency_trigger'
                          AND NOT tgisinternal) brand_trigger`
          );
          assert.deepEqual(productDependencyBoundary.rows[0], {
            products: "catalog_products",
            dependency_function:
              "protect_active_product_taxonomy_dependencies()",
            category_trigger: true,
            brand_trigger: true,
          });
          await migrate("up", 1);
          const expectedIntegrityTriggers = [
            {
              table_name: "catalog_products",
              trigger_name: "catalog_products_activation_integrity",
            },
            {
              table_name: "product_option_types",
              trigger_name: "product_option_types_integrity",
            },
            {
              table_name: "product_option_values",
              trigger_name: "product_option_values_integrity",
            },
            {
              table_name: "product_variants",
              trigger_name: "product_variants_integrity",
            },
            {
              table_name: "variant_option_values",
              trigger_name: "variant_option_values_integrity",
            },
          ];
          const loadIntegrityTriggers = async () =>
            (
              await pool.query(
                `SELECT relation.relname table_name,trigger.tgname trigger_name
                   FROM pg_trigger trigger
                   JOIN pg_class relation ON relation.oid=trigger.tgrelid
                  WHERE NOT trigger.tgisinternal
                    AND trigger.tgfoid=to_regprocedure('enforce_variant_integrity()')
                  ORDER BY relation.relname,trigger.tgname`
              )
            ).rows;
          assert.deepEqual(
            await loadIntegrityTriggers(),
            expectedIntegrityTriggers
          );
          const integrityFunctions = await pool.query(
            `SELECT to_regprocedure('enforce_variant_integrity()') dispatcher,
                    to_regprocedure('validate_product_activation_for(uuid)') activation,
                    to_regprocedure('validate_variant_integrity_for(uuid)') validator`
          );
          assert.ok(integrityFunctions.rows[0].dispatcher);
          assert.ok(integrityFunctions.rows[0].activation);
          assert.ok(integrityFunctions.rows[0].validator);

          await pool.query(
            `ALTER TRIGGER product_variants_integrity ON product_variants
             RENAME TO legacy_product_variants_integrity`
          );
          assert.equal((await loadIntegrityTriggers()).length, 5);

          await migrate("down", 1);
          const inventoryRolledBack = await pool.query(
            `SELECT to_regclass('public.catalog_products') products,
                    to_regclass('public.product_variants') variants,
                    to_regclass('public.inventory_levels') inventory,
                    to_regclass('public.inventory_history') inventory_history,
                    to_regprocedure('enforce_variant_integrity()') dispatcher`
          );
          assert.equal(
            inventoryRolledBack.rows[0].products,
            "catalog_products"
          );
          assert.equal(
            inventoryRolledBack.rows[0].variants,
            "product_variants"
          );
          assert.equal(inventoryRolledBack.rows[0].inventory, null);
          assert.equal(inventoryRolledBack.rows[0].inventory_history, null);
          assert.ok(inventoryRolledBack.rows[0].dispatcher);
          const inventoryRollbackTaxonomyProtection = await pool.query(
            `SELECT
               to_regprocedure('protect_active_product_taxonomy_dependencies()') dependency_function,
               EXISTS (SELECT 1 FROM pg_trigger
                        WHERE tgname='catalog_category_product_dependency_trigger'
                          AND NOT tgisinternal) category_trigger,
               EXISTS (SELECT 1 FROM pg_trigger
                        WHERE tgname='catalog_brand_product_dependency_trigger'
                          AND NOT tgisinternal) brand_trigger`
          );
          assert.deepEqual(inventoryRollbackTaxonomyProtection.rows[0], {
            dependency_function:
              "protect_active_product_taxonomy_dependencies()",
            category_trigger: true,
            brand_trigger: true,
          });

          await migrate("down", 1);
          const productsRolledBack = await pool.query(
            `SELECT to_regclass('public.catalog_categories') categories,
                    to_regclass('public.catalog_products') products,
                    to_regclass('public.product_variants') variants,
                    to_regprocedure('enforce_variant_integrity()') dispatcher,
                    to_regprocedure('validate_product_activation_for(uuid)') activation,
                    to_regprocedure('validate_variant_integrity_for(uuid)') validator,
                    to_regprocedure('validate_catalog_category()') category_validator,
                    to_regprocedure('protect_active_product_taxonomy_dependencies()') product_dependencies,
                    EXISTS (SELECT 1 FROM pg_trigger
                             WHERE tgname='catalog_category_product_dependency_trigger'
                               AND NOT tgisinternal) category_product_trigger,
                    EXISTS (SELECT 1 FROM pg_trigger
                             WHERE tgname='catalog_brand_product_dependency_trigger'
                               AND NOT tgisinternal) brand_product_trigger`
          );
          assert.equal(
            productsRolledBack.rows[0].categories,
            "catalog_categories"
          );
          assert.equal(productsRolledBack.rows[0].products, null);
          assert.equal(productsRolledBack.rows[0].variants, null);
          assert.equal(productsRolledBack.rows[0].dispatcher, null);
          assert.equal(productsRolledBack.rows[0].activation, null);
          assert.equal(productsRolledBack.rows[0].validator, null);
          assert.equal(
            productsRolledBack.rows[0].category_validator,
            "validate_catalog_category()"
          );
          assert.equal(productsRolledBack.rows[0].product_dependencies, null);
          assert.equal(
            productsRolledBack.rows[0].category_product_trigger,
            false
          );
          assert.equal(productsRolledBack.rows[0].brand_product_trigger, false);
          await pool.query(
            `INSERT INTO catalog_categories (id,name,display_order)
             VALUES ($1,'Post Product Rollback Category',101)`,
            [createId()]
          );
          await pool.query(
            `UPDATE catalog_brands SET name='Migration Boundary Brand Updated',
                    updated_at=now(),updated_by_user_id=$2
              WHERE id=$1`,
            [boundaryBrandId, migrationActorId]
          );

          await migrate("down", 1);
          const rolledBack = await pool.query(
            `SELECT to_regclass('public.admin_users') admin_users,
                  to_regclass('public.store_details') store_details,
                  to_regclass('public.catalog_categories') categories,
                  to_regclass('public.catalog_products') products,
                  to_regclass('public.inventory_levels') inventory`
          );
          assert.equal(rolledBack.rows[0].admin_users, "admin_users");
          assert.equal(rolledBack.rows[0].store_details, "store_details");
          assert.equal(rolledBack.rows[0].categories, null);
          assert.equal(rolledBack.rows[0].products, null);
          assert.equal(rolledBack.rows[0].inventory, null);
          assert.equal(
            Number(
              (await pool.query("SELECT count(*) FROM pgmigrations")).rows[0]
                .count
            ),
            migrationCounts.phaseOneTwo
          );
          await migrate("up", 1);
          await migrate("up", 1);
          await migrate("up", 1);
          const expectedTables = [
            "catalog_categories",
            "catalog_brands",
            "catalog_products",
            "product_slug_history",
            "product_quick_facts",
            "product_option_types",
            "product_option_values",
            "product_variants",
            "variant_option_values",
            "product_images",
            "product_complete_look",
            "catalog_image_cleanup_queue",
            "inventory_levels",
            "inventory_history",
          ];
          const migrated = await pool.query(
            `SELECT count(*)::integer count FROM pg_tables
            WHERE schemaname='public' AND tablename=ANY($1::text[])`,
            [expectedTables]
          );
          assert.equal(migrated.rows[0].count, expectedTables.length);
          assert.deepEqual(
            await loadIntegrityTriggers(),
            expectedIntegrityTriggers
          );
          const restoredFunctions = await pool.query(
            `SELECT to_regprocedure('enforce_variant_integrity()') dispatcher,
                    to_regprocedure('validate_product_activation_for(uuid)') activation,
                    to_regprocedure('validate_variant_integrity_for(uuid)') validator,
                    to_regprocedure('ensure_variant_inventory()') inventory,
                    to_regprocedure('prevent_variant_sku_history_change()') sku_history,
                    to_regprocedure('enforce_inventory_level_history_link()') inventory_history_link`
          );
          for (const value of Object.values(restoredFunctions.rows[0]))
            assert.ok(value);
          const inventoryLink = await pool.query(
            `SELECT
               EXISTS (
                 SELECT 1 FROM pg_constraint
                  WHERE conname='inventory_levels_last_history_same_variant_fk'
                    AND confdeltype='r' AND confupdtype='r'
               ) same_variant_restrict_fk,
               EXISTS (
                 SELECT 1 FROM pg_constraint
                  WHERE conname='inventory_levels_initial_history_check'
               ) initial_history_check,
               EXISTS (
                 SELECT 1 FROM pg_trigger
                  WHERE tgname='inventory_levels_history_link_trigger'
                    AND NOT tgisinternal
               ) integrity_trigger`
          );
          assert.deepEqual(inventoryLink.rows[0], {
            same_variant_restrict_fk: true,
            initial_history_check: true,
            integrity_trigger: true,
          });
          assert.equal(
            Number(
              (await pool.query("SELECT count(*) FROM pgmigrations")).rows[0]
                .count
            ),
            migrationCounts.phaseOneTwo + migrationCounts.phaseThree
          );

          await migrate(
            "down",
            migrationCounts.phaseOneTwo + migrationCounts.phaseThree
          );
          await migrate("up");
          const fullyAppliedMigrations = await pool.query(
            "SELECT name FROM pgmigrations ORDER BY run_on,id"
          );
          assert.deepEqual(
            fullyAppliedMigrations.rows.map(({ name }) => `${name}.js`),
            migrationCounts.names
          );
          const setsSchema = await pool.query(
            `SELECT to_regclass('public.product_set_components') components,
                    EXISTS(SELECT 1 FROM information_schema.columns
                      WHERE table_name='catalog_products' AND column_name='set_type') set_type,
                    to_regprocedure('validate_set_integrity_for(uuid)') validator`
          );
          assert.deepEqual(setsSchema.rows[0], {
            components: "product_set_components",
            set_type: true,
            validator: "validate_set_integrity_for(uuid)",
          });
          const taxonomyDeletionObjects = async () =>
            (
              await pool.query(
                `SELECT
                   to_regprocedure('prevent_catalog_taxonomy_delete()') blocker,
                   EXISTS(SELECT 1 FROM pg_trigger
                     WHERE tgname='catalog_categories_delete_trigger' AND NOT tgisinternal) category_delete_trigger,
                   EXISTS(SELECT 1 FROM pg_trigger
                     WHERE tgname='catalog_brands_delete_trigger' AND NOT tgisinternal) brand_delete_trigger,
                   to_regprocedure('validate_catalog_category()') category_validator,
                   EXISTS(SELECT 1 FROM pg_trigger
                     WHERE tgname='catalog_category_integrity_trigger' AND NOT tgisinternal) category_integrity_trigger,
                   EXISTS(SELECT 1 FROM pg_trigger
                     WHERE tgname='catalog_category_product_dependency_trigger' AND NOT tgisinternal) category_product_trigger,
                   EXISTS(SELECT 1 FROM pg_trigger
                     WHERE tgname='catalog_brand_product_dependency_trigger' AND NOT tgisinternal) brand_product_trigger`
              )
            ).rows[0];
          assert.deepEqual(await taxonomyDeletionObjects(), {
            blocker: null,
            category_delete_trigger: false,
            brand_delete_trigger: false,
            category_validator: "validate_catalog_category()",
            category_integrity_trigger: true,
            category_product_trigger: true,
            brand_product_trigger: true,
          });
          // Rolls back everything above 012 so the taxonomy delete blockers that
          // migration 013 removed are restored for the assertions below. Counting
          // back from whatever is applied keeps this correct as migrations are
          // added.
          const appliedBeforeRollback = (
            await pool.query("SELECT count(*)::integer count FROM pgmigrations")
          ).rows[0].count;
          await migrate("down", appliedBeforeRollback - 12);
          assert.deepEqual(await taxonomyDeletionObjects(), {
            blocker: "prevent_catalog_taxonomy_delete()",
            category_delete_trigger: true,
            brand_delete_trigger: true,
            category_validator: "validate_catalog_category()",
            category_integrity_trigger: true,
            category_product_trigger: true,
            brand_product_trigger: true,
          });
          const rollbackTaxonomyId = createId();
          await pool.query(
            "INSERT INTO catalog_brands (id,name) VALUES ($1,'013 Rollback Brand')",
            [rollbackTaxonomyId]
          );
          await expectTransactionFailure(
            (client) =>
              client.query("DELETE FROM catalog_brands WHERE id=$1", [
                rollbackTaxonomyId,
              ]),
            /retained records/i
          );
          await pool
            .query("DELETE FROM catalog_brands WHERE id=$1", [
              rollbackTaxonomyId,
            ])
            .catch(() => {});
          await migrate("up", 1);
          await pool.query("DELETE FROM catalog_brands WHERE id=$1", [
            rollbackTaxonomyId,
          ]);

          await migrate("down", 1);
          await migrate("down", 1);
          const setsRolledBack = await pool.query(
            `SELECT to_regclass('public.product_set_components') components,
                    EXISTS(SELECT 1 FROM information_schema.columns
                      WHERE table_name='catalog_products' AND column_name='set_type') set_type`
          );
          assert.deepEqual(setsRolledBack.rows[0], {
            components: null,
            set_type: false,
          });
          // Restore everything remaining rather than a fixed number of steps,
          // so this lifecycle does not drift each time a migration is added.
          await migrate("up");
        }
      );

      context.adminId = await insertUser(
        "admin",
        "phase3_admin_user",
        "phase3-admin@example.test"
      );
      context.staffId = await insertUser(
        "staff",
        "phase3_staff_user",
        "phase3-staff@example.test"
      );
      context.categoryService = createCatalogCategoryService({ pool });
      context.brandService = createCatalogBrandService({ pool });
      context.productService = createCatalogProductService({ pool });
      context.imageService = createCatalogImageService({ pool, imageStorage });
      context.imageCleanupService = createCatalogImageCleanupService({
        pool,
        imageStorage,
      });
      context.inventoryService = createInventoryService({ pool });
      context.recommendationService = createRecommendationService({ pool });
      server = await listen(
        createApp({
          clientUrl: CLIENT_URL,
          pool,
          imageStorage,
          authConfig: {
            bcryptCost: 4,
            cookieSameSite: "lax",
            cookieSecure: false,
            passwordTokenTtlMilliseconds: 60 * 60 * 1000,
            rateLimitHmacKey: process.env.AUTH_RATE_LIMIT_HMAC_KEY,
            sessionTtlMilliseconds: 8 * 60 * 60 * 1000,
          },
        })
      );
      context.apiUrl = `http://127.0.0.1:${server.address().port}`;

      await t.test(
        "enforces authentication, Admin/Staff access, trusted origin, and CSRF",
        async () => {
          for (const path of ["catalog/products", "inventory"]) {
            const response = await fetch(`${context.apiUrl}/api/admin/${path}`);
            assert.equal(response.status, 401);
          }
          context.adminSession = await login(
            context.apiUrl,
            "phase3_admin_user"
          );
          context.staffSession = await login(
            context.apiUrl,
            "phase3_staff_user"
          );
          for (const session of [context.adminSession, context.staffSession]) {
            for (const path of [
              "catalog/categories",
              "catalog/brands",
              "catalog/products",
              "inventory",
            ]) {
              const response = await fetch(
                `${context.apiUrl}/api/admin/${path}`,
                {
                  headers: { Cookie: session.cookie },
                }
              );
              assert.equal(response.status, 200);
            }
          }
          const missingCsrf = await fetch(
            `${context.apiUrl}/api/admin/catalog/brands`,
            {
              method: "POST",
              headers: {
                Cookie: context.staffSession.cookie,
                "Content-Type": "application/json",
                Origin: CLIENT_URL,
              },
              body: JSON.stringify({ name: "Rejected Brand" }),
            }
          );
          assert.equal(missingCsrf.status, 403);
          const badOrigin = await fetch(
            `${context.apiUrl}/api/admin/catalog/brands`,
            {
              method: "POST",
              headers: mutationHeaders(
                context.staffSession,
                "https://untrusted.example.test"
              ),
              body: JSON.stringify({ name: "Rejected Origin Brand" }),
            }
          );
          assert.equal(badOrigin.status, 403);
          const staffBrand = await fetch(
            `${context.apiUrl}/api/admin/catalog/brands`,
            {
              method: "POST",
              headers: mutationHeaders(context.staffSession),
              body: JSON.stringify({ name: "Synthetic API Brand" }),
            }
          );
          assert.equal(staffBrand.status, 201);
          context.apiBrand = (await staffBrand.json()).brand;
          const adminCategory = await fetch(
            `${context.apiUrl}/api/admin/catalog/categories`,
            {
              method: "POST",
              headers: mutationHeaders(context.adminSession),
              body: JSON.stringify({
                name: "Synthetic API Category",
                displayOrder: 90,
              }),
            }
          );
          assert.equal(adminCategory.status, 201);
          context.apiCategory = (await adminCategory.json()).category;
        }
      );

      await t.test(
        "enforces taxonomy integrity, versions, dependencies, search, and counts",
        async () => {
          const seeded = await pool.query(
            `SELECT name FROM catalog_categories
              WHERE parent_id IS NULL AND created_by_user_id IS NULL
              ORDER BY display_order`
          );
          assert.deepEqual(
            seeded.rows.map((row) => row.name),
            ["Makeup", "Skincare", "Haircare", "Supplements", "Body Care"]
          );
          let root = await context.categoryService.createCategory(
            { name: "Count Root", displayOrder: 100 },
            context.adminId
          );
          const child = await context.categoryService.createCategory(
            { name: "Count Child", parentId: root.id, displayOrder: 0 },
            context.staffId
          );
          let brand = await context.brandService.createBrand(
            { name: "Count Brand" },
            context.staffId
          );
          await assert.rejects(
            context.categoryService.createCategory(
              { name: " count child ", parentId: root.id },
              context.adminId
            ),
            (error) => error.code === "CATEGORY_CONFLICT"
          );
          await assert.rejects(
            context.brandService.createBrand(
              { name: " COUNT BRAND " },
              context.adminId
            ),
            (error) => error.code === "BRAND_CONFLICT"
          );
          // Migration 019 lifted the one-subcategory-level limit, so a third
          // level is ordinary now. It is returned to the top level immediately
          // afterwards, because the guarded rollback in this suite's teardown
          // refuses to strand categories nested deeper than the legacy model.
          const thirdLevel = await context.categoryService.createCategory(
            { name: "Third Level", parentId: child.id, displayOrder: 0 },
            context.staffId
          );
          assert.equal(thirdLevel.parentId, child.id);
          const flattened = await context.categoryService.updateCategory(
            thirdLevel.id,
            {
              name: thirdLevel.name,
              parentId: null,
              displayOrder: thirdLevel.displayOrder,
              version: thirdLevel.version,
            },
            context.staffId
          );
          assert.equal(flattened.parentId, null);
          // A category can never be moved beneath its own subtree, at any depth.
          await assert.rejects(
            context.categoryService.updateCategory(
              root.id,
              {
                name: root.name,
                parentId: child.id,
                displayOrder: root.displayOrder,
                version: root.version,
              },
              context.staffId
            ),
            (error) => error.code === "CATEGORY_CYCLE"
          );
          root = await context.categoryService.updateCategory(
            root.id,
            {
              name: "Count Root Renamed",
              parentId: null,
              displayOrder: 101,
              version: root.version,
            },
            context.staffId
          );
          await assert.rejects(
            context.categoryService.updateCategory(
              root.id,
              {
                name: root.name,
                parentId: null,
                displayOrder: root.displayOrder,
                version: root.version - 1,
              },
              context.adminId
            ),
            (error) => error.code === "CATEGORY_VERSION_CONFLICT"
          );
          brand = await context.brandService.updateBrand(
            brand.id,
            { name: "Count Brand Renamed", version: brand.version },
            context.adminId
          );
          const normalizedActors = await pool.query(
            `SELECT category.normalized_name category_name,
                    category.created_by_user_id category_creator,
                    category.updated_by_user_id category_updater,
                    brand.normalized_name brand_name,
                    brand.created_by_user_id brand_creator,
                    brand.updated_by_user_id brand_updater
               FROM catalog_categories category
               JOIN catalog_brands brand ON brand.id=$2
              WHERE category.id=$1`,
            [root.id, brand.id]
          );
          assert.deepEqual(normalizedActors.rows[0], {
            category_name: "count root renamed",
            category_creator: context.adminId,
            category_updater: context.staffId,
            brand_name: "count brand renamed",
            brand_creator: context.staffId,
            brand_updater: context.adminId,
          });
          await assert.rejects(
            context.brandService.updateBrand(
              brand.id,
              { name: "Stale Brand", version: brand.version - 1 },
              context.staffId
            ),
            (error) => error.code === "BRAND_VERSION_CONFLICT"
          );
          const draft = await context.productService.createProduct(
            {
              name: "Count Draft",
              slug: "count-draft",
              brandId: brand.id,
              categoryId: child.id,
            },
            context.staffId
          );
          const active = await createActiveProduct({
            productService: context.productService,
            actorUserId: context.adminId,
            brandId: brand.id,
            categoryId: child.id,
            imageStorage,
            name: "Count Active",
            slug: "count-active",
            sku: "COUNT-ACTIVE",
          });
          let archived = await createActiveProduct({
            productService: context.productService,
            actorUserId: context.staffId,
            brandId: brand.id,
            categoryId: child.id,
            imageStorage,
            name: "Count Archived",
            slug: "count-archived",
            sku: "COUNT-ARCHIVED",
          });
          archived = await context.productService.transitionProduct(
            archived.id,
            "archive",
            archived.version,
            context.staffId
          );
          const categories = await context.categoryService.listCategories();
          for (const id of [root.id, child.id]) {
            const counted = categories.find((item) => item.id === id);
            assert.equal(counted.draftProductCount, 1);
            assert.equal(counted.activeProductCount, 1);
            assert.equal(counted.archivedProductCount, 1);
          }
          const countedBrand = (
            await context.brandService.listBrands({ search: "brand renamed" })
          ).find((item) => item.id === brand.id);
          assert.deepEqual(
            [
              countedBrand.draftProductCount,
              countedBrand.activeProductCount,
              countedBrand.archivedProductCount,
            ],
            [1, 1, 1]
          );
          await assert.rejects(
            context.categoryService.setCategoryActive(
              child.id,
              false,
              { version: child.version },
              context.adminId
            ),
            (error) => error.code === "CATEGORY_HAS_DEPENDENCIES"
          );
          await assert.rejects(
            context.categoryService.setCategoryActive(
              root.id,
              false,
              { version: root.version },
              context.adminId
            ),
            (error) => error.code === "CATEGORY_HAS_DEPENDENCIES"
          );
          await assert.rejects(
            context.brandService.setBrandActive(
              brand.id,
              false,
              { version: brand.version },
              context.staffId
            ),
            (error) => error.code === "BRAND_HAS_DEPENDENCIES"
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE catalog_categories
                    SET is_active=false,archived_at=now(),archived_by_user_id=$2,
                        updated_at=now(),updated_by_user_id=$2
                  WHERE id=$1`,
                [child.id, context.adminId]
              ),
            /category with Active products cannot be archived/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE catalog_brands
                    SET is_active=false,archived_at=now(),archived_by_user_id=$2,
                        updated_at=now(),updated_by_user_id=$2
                  WHERE id=$1`,
                [brand.id, context.staffId]
              ),
            /brand with Active products cannot be archived/i
          );
          for (const [table, id] of [
            ["catalog_categories", child.id],
            ["catalog_brands", brand.id],
          ]) {
            await expectTransactionFailure(
              (client) =>
                client.query(`DELETE FROM ${table} WHERE id=$1`, [id]),
              /foreign key|still referenced/i
            );
          }

          const boundaryCategory = await context.categoryService.createCategory(
            { name: "C".repeat(160), displayOrder: 102 },
            context.adminId
          );
          const boundaryBrand = await context.brandService.createBrand(
            { name: "B".repeat(160) },
            context.staffId
          );
          assert.equal(boundaryCategory.name.length, 160);
          assert.equal(boundaryBrand.name.length, 160);
          await assert.rejects(
            context.categoryService.createCategory(
              { name: "C".repeat(161) },
              context.adminId
            ),
            (error) => error.code === "CATALOG_VALIDATION_ERROR"
          );
          await assert.rejects(
            context.brandService.createBrand(
              { name: "B".repeat(161) },
              context.staffId
            ),
            (error) => error.code === "CATALOG_VALIDATION_ERROR"
          );

          let draftOnlyCategory = await context.categoryService.createCategory(
            { name: "Draft-only Category", displayOrder: 103 },
            context.adminId
          );
          let draftOnlyBrand = await context.brandService.createBrand(
            { name: "Draft-only Brand" },
            context.adminId
          );
          await context.productService.createProduct(
            {
              name: "Draft-only Taxonomy Product",
              slug: "draft-only-taxonomy-product",
              brandId: draftOnlyBrand.id,
              categoryId: draftOnlyCategory.id,
            },
            context.staffId
          );
          draftOnlyCategory = await context.categoryService.setCategoryActive(
            draftOnlyCategory.id,
            false,
            { version: draftOnlyCategory.version },
            context.staffId
          );
          draftOnlyBrand = await context.brandService.setBrandActive(
            draftOnlyBrand.id,
            false,
            { version: draftOnlyBrand.version },
            context.staffId
          );
          assert.equal(draftOnlyCategory.isActive, false);
          assert.equal(draftOnlyBrand.isActive, false);
          assert.ok(draftOnlyCategory.archivedAt);
          assert.ok(draftOnlyBrand.archivedAt);
          await context.categoryService.setCategoryActive(
            draftOnlyCategory.id,
            true,
            { version: draftOnlyCategory.version },
            context.adminId
          );
          await context.brandService.setBrandActive(
            draftOnlyBrand.id,
            true,
            { version: draftOnlyBrand.version },
            context.adminId
          );
          context.countProduct = active;
          context.archivedProduct = archived;
          context.countBrand = brand;
          context.countChild = child;
          context.countRoot = root;
          context.countDraft = draft;
        }
      );

      await t.test(
        "deletes only archived unused taxonomy without cascades",
        async () => {
          let unusedBrand = await context.brandService.createBrand(
            { name: "Unused Delete Brand" },
            context.adminId
          );
          unusedBrand = await context.brandService.setBrandActive(
            unusedBrand.id,
            false,
            { version: unusedBrand.version },
            context.adminId
          );
          const staffDeleteBrand = await fetch(
            `${context.apiUrl}/api/admin/catalog/brands/${unusedBrand.id}`,
            {
              method: "DELETE",
              headers: mutationHeaders(context.staffSession),
              body: JSON.stringify({ version: unusedBrand.version }),
            }
          );
          assert.equal(staffDeleteBrand.status, 403);
          const adminDeleteBrand = await fetch(
            `${context.apiUrl}/api/admin/catalog/brands/${unusedBrand.id}`,
            {
              method: "DELETE",
              headers: mutationHeaders(context.adminSession),
              body: JSON.stringify({ version: unusedBrand.version }),
            }
          );
          assert.equal(adminDeleteBrand.status, 204);

          let unusedCategory = await context.categoryService.createCategory(
            { name: "Unused Delete Category", displayOrder: 110 },
            context.adminId
          );
          unusedCategory = await context.categoryService.setCategoryActive(
            unusedCategory.id,
            false,
            { version: unusedCategory.version },
            context.adminId
          );
          const adminDeleteCategory = await fetch(
            `${context.apiUrl}/api/admin/catalog/categories/${unusedCategory.id}`,
            {
              method: "DELETE",
              headers: mutationHeaders(context.adminSession),
              body: JSON.stringify({ version: unusedCategory.version }),
            }
          );
          assert.equal(adminDeleteCategory.status, 204);
          const deleted = await pool.query(
            `SELECT
               EXISTS(SELECT 1 FROM catalog_brands WHERE id=$1) brand,
               EXISTS(SELECT 1 FROM catalog_categories WHERE id=$2) category`,
            [unusedBrand.id, unusedCategory.id]
          );
          assert.deepEqual(deleted.rows[0], { brand: false, category: false });

          let referencedBrand = await context.brandService.createBrand(
            { name: "Referenced Delete Brand" },
            context.adminId
          );
          let referencedCategory = await context.categoryService.createCategory(
            { name: "Referenced Delete Category", displayOrder: 111 },
            context.adminId
          );
          const referencedChild = await context.categoryService.createCategory(
            {
              name: "Referenced Delete Child",
              parentId: referencedCategory.id,
              displayOrder: 0,
            },
            context.adminId
          );
          const referencedProduct = await context.productService.createProduct(
            {
              name: "Referenced Taxonomy Draft",
              brandId: referencedBrand.id,
              categoryId: referencedCategory.id,
            },
            context.adminId
          );
          await context.categoryService.setCategoryActive(
            referencedChild.id,
            false,
            { version: referencedChild.version },
            context.adminId
          );
          referencedCategory = await context.categoryService.setCategoryActive(
            referencedCategory.id,
            false,
            { version: referencedCategory.version },
            context.adminId
          );
          referencedBrand = await context.brandService.setBrandActive(
            referencedBrand.id,
            false,
            { version: referencedBrand.version },
            context.adminId
          );
          await assert.rejects(
            context.brandService.deleteBrand(
              referencedBrand.id,
              { version: referencedBrand.version },
              context.adminId
            ),
            (error) =>
              error.code === "BRAND_DELETE_HAS_PRODUCTS" &&
              error.message ===
                "This Brand can’t be deleted because products are assigned to it. Reassign or unassign those products first."
          );
          await assert.rejects(
            context.categoryService.deleteCategory(
              referencedCategory.id,
              { version: referencedCategory.version },
              context.adminId
            ),
            (error) =>
              error.code === "CATEGORY_DELETE_HAS_PRODUCTS" &&
              error.message ===
                "This Category can’t be deleted because products are assigned to it. Reassign or unassign those products first."
          );

          let parent = await context.categoryService.createCategory(
            { name: "Child-only Delete Parent", displayOrder: 112 },
            context.adminId
          );
          let child = await context.categoryService.createCategory(
            {
              name: "Child-only Delete Child",
              parentId: parent.id,
              displayOrder: 0,
            },
            context.adminId
          );
          child = await context.categoryService.setCategoryActive(
            child.id,
            false,
            { version: child.version },
            context.adminId
          );
          parent = await context.categoryService.setCategoryActive(
            parent.id,
            false,
            { version: parent.version },
            context.adminId
          );
          await assert.rejects(
            context.categoryService.deleteCategory(
              parent.id,
              { version: parent.version },
              context.adminId
            ),
            (error) =>
              error.code === "CATEGORY_DELETE_HAS_CHILDREN" &&
              error.message ===
                "This Category can’t be deleted because it contains subcategories. Move or delete those subcategories first."
          );

          for (const [table, id] of [
            ["catalog_brands", referencedBrand.id],
            ["catalog_categories", referencedCategory.id],
            ["catalog_categories", parent.id],
          ]) {
            await expectTransactionFailure(
              (client) =>
                client.query(`DELETE FROM ${table} WHERE id=$1`, [id]),
              /foreign key|still referenced/i
            );
          }
          const preserved = await pool.query(
            `SELECT
               EXISTS(SELECT 1 FROM catalog_products WHERE id=$1) product,
               EXISTS(SELECT 1 FROM catalog_categories WHERE id=$2) referenced_category,
               EXISTS(SELECT 1 FROM catalog_categories WHERE id=$3) child`,
            [referencedProduct.id, referencedCategory.id, child.id]
          );
          assert.deepEqual(preserved.rows[0], {
            product: true,
            referenced_category: true,
            child: true,
          });
        }
      );

      await t.test(
        "allows incomplete Drafts and enforces activation and publication integrity",
        async () => {
          const boundary = await context.productService.createProduct(
            {
              name: "N".repeat(160),
              slug: "s".repeat(200),
              description: "d".repeat(10_000),
            },
            context.adminId
          );
          assert.equal(boundary.name.length, 160);
          assert.equal(boundary.slug.length, 160);
          assert.equal(boundary.description.length, 10_000);
          for (const invalid of [
            { name: "N".repeat(161), slug: "product-name-too-long" },
            {
              name: "Description too long",
              slug: "description-too-long",
              description: "d".repeat(10_001),
            },
          ]) {
            await assert.rejects(
              context.productService.createProduct(invalid, context.adminId),
              (error) => error.code === "CATALOG_VALIDATION_ERROR"
            );
          }
          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE catalog_products
                    SET first_published_at=created_at-interval '1 second'
                  WHERE id=$1`,
                [boundary.id]
              ),
            /publication_check|check constraint/i
          );
          const partialPublicationTuples = [
            [true, false, false],
            [false, true, false],
            [false, false, true],
            [true, true, false],
            [true, false, true],
            [false, true, true],
          ];
          for (const [
            hasFirstPublished,
            hasActivated,
            hasActor,
          ] of partialPublicationTuples) {
            await expectTransactionFailure(
              (client) =>
                client.query(
                  `UPDATE catalog_products
                      SET first_published_at=CASE WHEN $2 THEN now() ELSE NULL::timestamptz END,
                          activated_at=CASE WHEN $3 THEN now() ELSE NULL::timestamptz END,
                          activated_by_user_id=CASE WHEN $4 THEN $5::uuid ELSE NULL::uuid END
                    WHERE id=$1`,
                  [
                    boundary.id,
                    hasFirstPublished,
                    hasActivated,
                    hasActor,
                    context.adminId,
                  ]
                ),
              /publication_check|check constraint/i
            );
          }
          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE catalog_products
                    SET first_published_at=now(),
                        activated_at=now()-interval '1 second',
                        activated_by_user_id=$2
                  WHERE id=$1`,
                [boundary.id, context.adminId]
              ),
            /publication_check|check constraint/i
          );
          for (const [hasRestoredAt, hasRestoredBy] of [
            [true, false],
            [false, true],
          ]) {
            await expectTransactionFailure(
              (client) =>
                client.query(
                  `UPDATE catalog_products
                      SET restored_at=CASE WHEN $2 THEN now() ELSE NULL::timestamptz END,
                          restored_by_user_id=CASE WHEN $3 THEN $4::uuid ELSE NULL::uuid END
                    WHERE id=$1`,
                  [boundary.id, hasRestoredAt, hasRestoredBy, context.staffId]
                ),
              /publication_check|check constraint/i
            );
          }
          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE catalog_products
                    SET restored_at=created_at-interval '1 second',
                        restored_by_user_id=$2
                  WHERE id=$1`,
                [boundary.id, context.staffId]
              ),
            /publication_check|check constraint/i
          );
          let product = await context.productService.createProduct(
            { name: "Incomplete Draft", slug: "incomplete-draft" },
            context.staffId
          );
          assert.equal(product.status, "draft");
          assert.equal(product.brandId, null);
          await assert.rejects(
            context.productService.transitionProduct(
              product.id,
              "activate",
              product.version,
              context.staffId
            ),
            (error) => {
              assert.equal(error.code, "PRODUCT_ACTIVATION_INCOMPLETE");
              const fields = error.details.fields.map((item) => item.field);
              for (const field of [
                "basePriceCents",
                "brandId",
                "categoryId",
                "description",
                "images",
                "variants",
              ]) {
                assert.ok(fields.includes(field));
              }
              return true;
            }
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE catalog_products SET status='active',
                  first_published_at=now(),activated_at=now(),
                  activated_by_user_id=$2,updated_by_user_id=$2 WHERE id=$1`,
                [product.id, context.adminId]
              ),
            /require|integrity/i
          );
          product = await context.productService.updateProduct(
            product.id,
            productUpdate(product, {
              brandId: context.apiBrand.id,
              categoryId: context.apiCategory.id,
              description: "Completed description.",
              basePriceCents: 1200,
              simpleSku: "INCOMPLETE-COMPLETE",
            }),
            context.staffId
          );
          const configured = product;
          await insertImage({
            productId: product.id,
            actorUserId: context.staffId,
            imageStorage,
          });
          product = await context.productService.transitionProduct(
            product.id,
            "activate",
            configured.version,
            context.staffId
          );
          const firstPublishedAt = product.firstPublishedAt;
          await assert.rejects(
            context.productService.updateProduct(
              product.id,
              productUpdate(product, { description: null }),
              context.adminId
            ),
            (error) => error.code === "PRODUCT_ACTIVATION_INCOMPLETE"
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                "UPDATE catalog_products SET first_published_at=now()+interval '1 day' WHERE id=$1",
                [product.id]
              ),
            /publication.*immutable/i
          );
          product = await context.productService.transitionProduct(
            product.id,
            "archive",
            product.version,
            context.adminId
          );
          product = await context.productService.transitionProduct(
            product.id,
            "restore",
            product.version,
            context.staffId
          );
          assert.equal(product.status, "draft");
          assert.equal(
            product.firstPublishedAt.toISOString(),
            firstPublishedAt.toISOString()
          );
          assert.ok(product.restoredAt);
          context.lifecycleProduct = product;
        }
      );

      await t.test(
        "supports Custom and Ready Set configuration, derived stock, SKU renames, and lifecycle protection",
        async () => {
          const componentA = await createActiveProduct({
            productService: context.productService,
            actorUserId: context.adminId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            imageStorage,
            name: "Set Component A",
            slug: "set-component-a",
            sku: "SET-COMP-A",
          });
          const componentB = await createActiveProduct({
            productService: context.productService,
            actorUserId: context.adminId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            imageStorage,
            name: "Set Component B",
            slug: "set-component-b",
            sku: "SET-COMP-B",
          });
          await context.inventoryService.adjustInventory(
            componentA.variants[0].id,
            {
              requestId: createId(),
              quantityChange: 10,
              reason: "new_stock_received",
            },
            context.adminId
          );
          await context.inventoryService.adjustInventory(
            componentB.variants[0].id,
            {
              requestId: createId(),
              quantityChange: 5,
              reason: "new_stock_received",
            },
            context.adminId
          );
          let custom = await context.productService.createProduct(
            {
              name: "Custom Integration Set",
              brandId: context.apiBrand.id,
              categoryId: context.apiCategory.id,
              description: "A Custom Set fixture.",
              basePriceCents: 5000,
              sellableMode: "simple",
              setType: "custom",
              simpleSku: "CUSTOM-INTEGRATION-SET",
            },
            context.adminId
          );
          await insertImage({
            productId: custom.id,
            actorUserId: context.adminId,
            imageStorage,
          });
          await assert.rejects(
            context.productService.transitionProduct(
              custom.id,
              "activate",
              custom.version,
              context.adminId
            ),
            (error) =>
              error.code === "PRODUCT_ACTIVATION_INCOMPLETE" &&
              error.details.fields.some(
                (field) => field.field === "setComponents"
              )
          );
          await pool.query(
            `INSERT INTO product_set_components
              (set_product_id,component_sku,required_quantity,display_order,created_by_user_id)
             VALUES ($1,'SET-COMP-A',1,0,$2)`,
            [custom.id, context.adminId]
          );
          await assert.rejects(
            context.productService.transitionProduct(
              custom.id,
              "activate",
              custom.version,
              context.adminId
            ),
            (error) =>
              error.code === "PRODUCT_ACTIVATION_INCOMPLETE" &&
              error.details.fields.some(
                (field) =>
                  field.field === "setComponents" &&
                  field.entity === "set" &&
                  field.message ===
                    "A Custom Set must contain at least 2 different items."
              )
          );
          await pool.query(
            "DELETE FROM product_set_components WHERE set_product_id=$1",
            [custom.id]
          );
          for (const requiredQuantity of [1, 2])
            await assert.rejects(
              context.productService.replaceSetConfiguration(
                custom.id,
                {
                  version: custom.version,
                  setType: "custom",
                  components: [{ sku: "SET-COMP-A", requiredQuantity }],
                },
                context.adminId
              ),
              (error) =>
                error.code === "CUSTOM_SET_MINIMUM_ITEMS" &&
                error.message ===
                  "A Custom Set must contain at least 2 different items." &&
                error.details.fields[0].field === "setComponents" &&
                error.details.fields[0].entity === "set"
            );
          await assert.rejects(
            context.productService.replaceSetConfiguration(
              custom.id,
              {
                version: custom.version,
                setType: "custom",
                components: [
                  { sku: "CUSTOM-INTEGRATION-SET", requiredQuantity: 1 },
                  { sku: "SET-COMP-A", requiredQuantity: 1 },
                ],
              },
              context.adminId
            ),
            (error) => error.code === "CUSTOM_SET_SELF"
          );
          await context.inventoryService.adjustInventory(
            componentB.variants[0].id,
            {
              requestId: createId(),
              quantityChange: -5,
              reason: "damaged_item",
            },
            context.adminId
          );
          await assert.rejects(
            context.productService.replaceSetConfiguration(
              custom.id,
              {
                version: custom.version,
                setType: "custom",
                components: [
                  { sku: "SET-COMP-A", requiredQuantity: 2 },
                  { sku: "SET-COMP-B", requiredQuantity: 1 },
                ],
              },
              context.adminId
            ),
            (error) =>
              error.code === "CUSTOM_SET_COMPONENT_STOCK" &&
              error.details.fields[0].sku === "SET-COMP-B" &&
              error.details.fields[0].availableQuantity === 0 &&
              error.details.fields[0].requiredQuantity === 1
          );
          assert.equal(
            (
              await pool.query(
                "SELECT count(*)::integer count FROM product_set_components WHERE set_product_id=$1",
                [custom.id]
              )
            ).rows[0].count,
            0
          );
          await context.inventoryService.adjustInventory(
            componentB.variants[0].id,
            {
              requestId: createId(),
              quantityChange: 5,
              reason: "new_stock_received",
            },
            context.adminId
          );
          await assert.rejects(
            context.productService.replaceSetConfiguration(
              custom.id,
              {
                version: custom.version,
                setType: "custom",
                components: [
                  { sku: "SET-COMP-A", requiredQuantity: 2 },
                  { sku: "SET-COMP-B", requiredQuantity: 6 },
                ],
              },
              context.adminId
            ),
            (error) => error.code === "CUSTOM_SET_COMPONENT_STOCK"
          );
          const configured =
            await context.productService.replaceSetConfiguration(
              custom.id,
              {
                version: custom.version,
                setType: "custom",
                components: [
                  { sku: "SET-COMP-A", requiredQuantity: 2 },
                  { sku: "SET-COMP-B", requiredQuantity: 1 },
                ],
              },
              context.adminId
            );
          custom = await context.productService.getProduct(custom.id);
          assert.equal(custom.version, configured.version);
          assert.equal(custom.availableQuantity, 5);
          assert.deepEqual(
            custom.setComponents.map((item) => item.regularPriceCents),
            [2500, 2500]
          );
          await assert.rejects(
            context.productService.replaceSetConfiguration(
              custom.id,
              {
                version: custom.version - 1,
                setType: "custom",
                components: [
                  { sku: "SET-COMP-A", requiredQuantity: 2 },
                  { sku: "SET-COMP-B", requiredQuantity: 1 },
                ],
              },
              context.adminId
            ),
            (error) => error.code === "PRODUCT_VERSION_CONFLICT"
          );
          await context.inventoryService.adjustInventory(
            componentB.variants[0].id,
            {
              requestId: createId(),
              quantityChange: -5,
              reason: "damaged_item",
            },
            context.adminId
          );
          await assert.rejects(
            context.productService.transitionProduct(
              custom.id,
              "activate",
              custom.version,
              context.adminId
            ),
            (error) =>
              error.code === "PRODUCT_ACTIVATION_INCOMPLETE" &&
              error.details.fields.some(
                (field) =>
                  field.sku === "SET-COMP-B" && field.availableQuantity === 0
              )
          );
          await context.inventoryService.adjustInventory(
            componentB.variants[0].id,
            {
              requestId: createId(),
              quantityChange: 5,
              reason: "new_stock_received",
            },
            context.adminId
          );
          custom = await context.productService.transitionProduct(
            custom.id,
            "activate",
            custom.version,
            context.adminId
          );
          await assert.rejects(
            context.inventoryService.adjustInventory(
              custom.id,
              {
                requestId: createId(),
                quantityChange: 1,
                reason: "new_stock_received",
              },
              context.adminId
            ),
            (error) => error.code === "CUSTOM_SET_DERIVED_INVENTORY"
          );
          const renamed = await context.productService.updateVariantSku(
            componentA.id,
            componentA.variants[0].id,
            {
              sku: "SET-COMP-A-RENAMED",
              version: componentA.variants[0].version,
              productVersion: componentA.version,
            },
            context.adminId
          );
          const relation = await pool.query(
            "SELECT component_sku FROM product_set_components WHERE set_product_id=$1 ORDER BY display_order",
            [custom.id]
          );
          assert.equal(relation.rows[0].component_sku, "SET-COMP-A-RENAMED");
          await assert.rejects(
            context.productService.transitionProduct(
              componentA.id,
              "archive",
              renamed.productVersion,
              context.adminId
            ),
            (error) => error.code === "ACTIVE_SET_COMPONENT_CONFLICT"
          );
          const search = await context.productService.searchSetComponentSkus(
            custom.id,
            { search: "SET-COMP-B" }
          );
          assert.equal(search.items[0].sku, "SET-COMP-B");
          assert.equal(search.items[0].regularPriceCents, 2500);
          await context.inventoryService.adjustInventory(
            componentB.variants[0].id,
            {
              requestId: createId(),
              quantityChange: -5,
              reason: "damaged_item",
            },
            context.adminId
          );
          const soldOutCustom = await context.productService.getProduct(
            custom.id
          );
          assert.equal(soldOutCustom.status, "active");
          assert.equal(soldOutCustom.availableQuantity, 0);
          await context.inventoryService.adjustInventory(
            componentB.variants[0].id,
            {
              requestId: createId(),
              quantityChange: 5,
              reason: "new_stock_received",
            },
            context.adminId
          );
          const recoveredCustom = await context.productService.getProduct(
            custom.id
          );
          assert.equal(recoveredCustom.status, "active");
          assert.equal(recoveredCustom.availableQuantity, 5);
          const nested = await context.productService.createProduct(
            {
              name: "Nested Custom Set",
              sellableMode: "simple",
              setType: "custom",
              simpleSku: "NESTED-CUSTOM-SET",
            },
            context.adminId
          );
          await assert.rejects(
            context.productService.replaceSetConfiguration(
              nested.id,
              {
                version: nested.version,
                setType: "custom",
                components: [
                  { sku: "CUSTOM-INTEGRATION-SET", requiredQuantity: 1 },
                  { sku: "SET-COMP-B", requiredQuantity: 1 },
                ],
              },
              context.adminId
            ),
            (error) => error.code === "CUSTOM_SET_NESTING"
          );
          let ready = await context.productService.createProduct(
            {
              name: "Ready Integration Set",
              brandId: context.apiBrand.id,
              categoryId: context.apiCategory.id,
              description: "A stocked Ready Set fixture.",
              basePriceCents: 4000,
              sellableMode: "simple",
              setType: "ready",
              simpleSku: "READY-INTEGRATION-SET",
            },
            context.adminId
          );
          await insertImage({
            productId: ready.id,
            actorUserId: context.adminId,
            imageStorage,
          });
          ready = await context.productService.transitionProduct(
            ready.id,
            "activate",
            ready.version,
            context.adminId
          );
          const readyStock = await context.inventoryService.adjustInventory(
            ready.id,
            {
              requestId: createId(),
              quantityChange: 3,
              reason: "new_stock_received",
            },
            context.adminId
          );
          assert.equal(readyStock.availableQuantity, 3);
          context.customSet = custom;
        }
      );

      await t.test(
        "keeps generated public slugs stable through product edits and lifecycle changes",
        async () => {
          let product = await createActiveProduct({
            productService: context.productService,
            actorUserId: context.staffId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            imageStorage,
            name: "Public Slug Product",
            slug: "public-slug-original",
            sku: "PUBLIC-SLUG-ONE",
          });
          product = await context.productService.updateProduct(
            product.id,
            productUpdate(product, { slug: "public-slug-active" }),
            context.staffId
          );
          product = await context.productService.transitionProduct(
            product.id,
            "archive",
            product.version,
            context.adminId
          );
          product = await context.productService.updateProduct(
            product.id,
            productUpdate(product, { slug: "public-slug-archived" }),
            context.staffId
          );
          product = await context.productService.transitionProduct(
            product.id,
            "restore",
            product.version,
            context.staffId
          );
          product = await context.productService.updateProduct(
            product.id,
            productUpdate(product, { slug: "public-slug-restored" }),
            context.staffId
          );
          assert.equal(product.slug, "public-slug-product");
          assert.equal(
            Number(
              (
                await pool.query(
                  "SELECT count(*) FROM product_slug_history WHERE product_id=$1",
                  [product.id]
                )
              ).rows[0].count
            ),
            0
          );
          let draft = await context.productService.createProduct(
            { name: "Draft Slug", slug: "draft-slug" },
            context.adminId
          );
          draft = await context.productService.updateProduct(
            draft.id,
            productUpdate(draft, { slug: "draft-slug-changed" }),
            context.adminId
          );
          assert.equal(
            Number(
              (
                await pool.query(
                  "SELECT count(*) FROM product_slug_history WHERE product_id=$1",
                  [draft.id]
                )
              ).rows[0].count
            ),
            0
          );
          context.slugProduct = product;
        }
      );

      await t.test(
        "enforces Quick Fact text, order, optimistic version, and twenty-row bounds",
        async () => {
          let product = await context.productService.createProduct(
            { name: "Quick Facts Product", slug: "quick-facts-product" },
            context.staffId
          );
          const quickFacts = Array.from({ length: 20 }, (_, index) => ({
            label:
              index === 0
                ? "l".repeat(80)
                : `Fact ${String(index + 1).padStart(2, "0")}`,
            value: index === 19 ? "v".repeat(500) : `Value ${index + 1}`,
          }));
          const replaced = await context.productService.replaceQuickFacts(
            product.id,
            { version: product.version, quickFacts },
            context.staffId
          );
          product = await context.productService.getProduct(product.id);
          assert.equal(product.version, replaced.version);
          assert.deepEqual(
            product.quickFacts.map((fact) => fact.displayOrder),
            Array.from({ length: 20 }, (_, index) => index)
          );
          assert.equal(product.quickFacts.at(-1).value.length, 500);
          assert.equal(product.quickFacts[0].label.length, 80);
          await assert.rejects(
            context.productService.replaceQuickFacts(
              product.id,
              {
                version: product.version,
                quickFacts: [
                  ...quickFacts,
                  { label: "Twenty one", value: "No" },
                ],
              },
              context.adminId
            ),
            (error) => error.code === "CATALOG_VALIDATION_ERROR"
          );
          await assert.rejects(
            context.productService.replaceQuickFacts(
              product.id,
              {
                version: product.version,
                quickFacts: [{ label: "l".repeat(81), value: "Rejected" }],
              },
              context.adminId
            ),
            (error) => error.code === "CATALOG_VALIDATION_ERROR"
          );
          await assert.rejects(
            context.productService.replaceQuickFacts(
              product.id,
              {
                version: product.version,
                quickFacts: [{ label: "Long", value: "x".repeat(501) }],
              },
              context.adminId
            ),
            (error) => error.code === "CATALOG_VALIDATION_ERROR"
          );
          await assert.rejects(
            context.productService.replaceQuickFacts(
              product.id,
              { version: product.version - 1, quickFacts: [] },
              context.adminId
            ),
            (error) => error.code === "PRODUCT_VERSION_CONFLICT"
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `INSERT INTO product_quick_facts
                  (id,product_id,label,value,display_order)
                 VALUES ($1,$2,'Twenty first','Rejected',20)`,
                [createId(), product.id]
              ),
            /twenty|limit/i
          );
        }
      );

      await t.test(
        "enforces retained option/variant lifecycle, Default integrity, assignment integrity, SKU/price bounds, gallery references, and safety limits",
        async () => {
          let incompleteOptions = await context.productService.createProduct(
            {
              name: "Incomplete Visible Options",
              slug: "incomplete-visible-options",
              brandId: context.apiBrand.id,
              categoryId: context.apiCategory.id,
              description: "Intentionally incomplete option assignment.",
              basePriceCents: 1000,
            },
            context.staffId
          );
          const incompleteColor = createId();
          const incompleteRed = createId();
          const incompleteSize = createId();
          const incompleteSmall = createId();
          await assert.rejects(
            context.productService.replaceConfiguration(
              incompleteOptions.id,
              {
                version: incompleteOptions.version,
                optionTypes: [
                  {
                    id: incompleteColor,
                    name: "Color",
                    values: [{ id: incompleteRed, value: "Red" }],
                  },
                  {
                    id: incompleteSize,
                    name: "Size",
                    values: [{ id: incompleteSmall, value: "Small" }],
                  },
                ],
                variants: [
                  {
                    sku: "INCOMPLETE-OPTIONS",
                    regularPriceCents: 1000,
                    optionValueIds: [incompleteRed],
                  },
                ],
              },
              context.staffId
            ),
            (error) => error.code === "VARIATION_SELECTION_REQUIRED"
          );
          incompleteOptions = await context.productService.getProduct(
            incompleteOptions.id
          );
          assert.equal(incompleteOptions.status, "draft");

          let visible = await context.productService.createProduct(
            {
              name: "Visible Options Product",
              slug: "visible-options-product",
              brandId: context.apiBrand.id,
              categoryId: context.apiCategory.id,
              description: "Visible option configuration.",
              basePriceCents: 3000,
            },
            context.adminId
          );
          const colorTypeId = createId();
          const redValueId = createId();
          const blueValueId = createId();
          const sizeTypeId = createId();
          const smallValueId = createId();
          const redVariantId = createId();
          const blueVariantId = createId();
          const configured = await context.productService.replaceConfiguration(
            visible.id,
            {
              version: visible.version,
              optionTypes: [
                {
                  id: colorTypeId,
                  name: "Color",
                  values: [
                    { id: redValueId, value: "Red" },
                    { id: blueValueId, value: "Blue" },
                  ],
                },
                {
                  id: sizeTypeId,
                  name: "Size",
                  values: [{ id: smallValueId, value: "Small" }],
                },
              ],
              variants: [
                {
                  id: redVariantId,
                  sku: "VISIBLE-RED-SMALL",
                  regularPriceCents: 3000,
                  salePriceCents: 2500,
                  optionValueIds: [
                    redValueId.toUpperCase(),
                    smallValueId.toUpperCase(),
                  ],
                },
                {
                  id: blueVariantId,
                  sku: "VISIBLE-BLUE-SMALL",
                  regularPriceCents: 3000,
                  optionValueIds: [blueValueId, smallValueId],
                },
              ],
            },
            context.adminId
          );
          await insertImage({
            productId: visible.id,
            actorUserId: context.adminId,
            imageStorage,
          });
          visible = await context.productService.transitionProduct(
            visible.id,
            "activate",
            configured.version,
            context.adminId
          );
          visible = await context.productService.getProduct(visible.id);
          assert.deepEqual(
            [
              ...visible.variants.find((item) => item.id === redVariantId)
                .optionValueIds,
            ].sort(),
            [redValueId, smallValueId].sort(),
            "mixed-case option value UUIDs canonicalize before combination validation"
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                "DELETE FROM variant_option_values WHERE variant_id=$1 AND option_type_id=$2",
                [redVariantId, sizeTypeId]
              ),
            /active value|integrity/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE product_variants SET is_default=true,combination_key='default'
                  WHERE id=$1`,
                [redVariantId]
              ),
            /default|active variant|integrity/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `INSERT INTO product_variants
                  (id,product_id,sku,regular_price_cents,is_default,is_active,
                   combination_key,created_by_user_id,updated_by_user_id)
                 SELECT $1,product_id,'VISIBLE-DUPLICATE',regular_price_cents,
                        false,true,combination_key,$2,$2
                   FROM product_variants WHERE id=$3`,
                [createId(), context.staffId, redVariantId]
              ),
            /combination|unique|duplicate/i
          );

          const noOptions = context.countProduct;
          await expectTransactionFailure(
            (client) =>
              client.query(
                `INSERT INTO product_variants
                  (id,product_id,sku,regular_price_cents,is_default,is_active,
                   combination_key,created_by_user_id,updated_by_user_id)
                 VALUES ($1,$2,'INVISIBLE-SECOND',1000,false,true,'invisible',$3,$3)`,
                [createId(), noOptions.id, context.adminId]
              ),
            /exactly one|default|integrity/i
          );

          let retained = await createDefaultDraft({
            productService: context.productService,
            actorUserId: context.staffId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            name: "Retained Configuration",
            slug: "retained-configuration",
            sku: "RETAINED-DEFAULT",
          });
          const retainedVariantId = retained.variants[0].id;
          let lifecycle = await context.productService.setVariantActive(
            retained.id,
            retainedVariantId,
            false,
            {
              version: retained.variants[0].version,
              productVersion: retained.version,
            },
            context.staffId
          );
          assert.equal(lifecycle.variant.isActive, false);
          assert.ok(lifecycle.variant.archivedAt);
          await assert.rejects(
            context.productService.setVariantActive(
              retained.id,
              retainedVariantId,
              true,
              {
                version: retained.variants[0].version,
                productVersion: lifecycle.productVersion,
              },
              context.adminId
            ),
            (error) => error.code === "VARIANT_VERSION_CONFLICT"
          );
          const reactivated = await context.productService.setVariantActive(
            retained.id,
            retainedVariantId,
            true,
            {
              version: lifecycle.variant.version,
              productVersion: lifecycle.productVersion,
            },
            context.adminId
          );
          assert.equal(reactivated.variant.isActive, true);
          retained = await context.productService.getProduct(retained.id);
          const finishTypeId = createId();
          const matteValueId = createId();
          await context.productService.replaceConfiguration(
            retained.id,
            {
              version: retained.version,
              optionTypes: [
                {
                  id: finishTypeId,
                  name: "T".repeat(160),
                  values: [{ id: matteValueId, value: "V".repeat(160) }],
                },
              ],
              variants: [
                {
                  id: retainedVariantId,
                  version: retained.variants[0].version,
                  sku: "AA",
                  regularPriceCents: 1,
                  optionValueIds: [matteValueId],
                },
              ],
            },
            context.staffId
          );
          retained = await context.productService.getProduct(retained.id);
          const typeCreatedAt = retained.optionTypes[0].createdAt;
          await context.productService.replaceConfiguration(
            retained.id,
            {
              version: retained.version,
              optionTypes: [
                {
                  id: finishTypeId,
                  name: "T".repeat(160),
                  isActive: false,
                  values: [
                    {
                      id: matteValueId,
                      value: "V".repeat(160),
                      isActive: false,
                    },
                  ],
                },
              ],
              variants: [
                {
                  id: retainedVariantId,
                  version: retained.variants[0].version,
                  sku: "AA",
                  regularPriceCents: 1,
                  isActive: false,
                  optionValueIds: [matteValueId],
                },
              ],
            },
            context.adminId
          );
          retained = await context.productService.getProduct(retained.id);
          assert.equal(retained.optionTypes[0].isActive, false);
          assert.equal(retained.optionTypes[0].values[0].isActive, false);
          assert.equal(retained.variants[0].isActive, false);
          assert.equal(
            retained.optionTypes[0].createdAt.toISOString(),
            typeCreatedAt.toISOString()
          );
          const archivedConfigurationBefore = (
            await pool.query(
              `SELECT 'type' record_type,id,is_active,display_order,updated_at,
                      archived_at,archived_by_user_id,NULL::integer version
                 FROM product_option_types WHERE id=$1
               UNION ALL
               SELECT 'value',id,is_active,display_order,updated_at,
                      archived_at,archived_by_user_id,NULL::integer
                 FROM product_option_values WHERE id=$2
               UNION ALL
               SELECT 'variant',id,is_active,NULL::integer,updated_at,
                      archived_at,archived_by_user_id,version
                 FROM product_variants WHERE id=$3
               ORDER BY record_type`,
              [finishTypeId, matteValueId, retainedVariantId]
            )
          ).rows;
          await context.productService.replaceConfiguration(
            retained.id,
            {
              version: retained.version,
              optionTypes: [
                {
                  id: finishTypeId,
                  name: retained.optionTypes[0].name,
                  isActive: false,
                  values: [
                    {
                      id: matteValueId,
                      value: retained.optionTypes[0].values[0].value,
                      isActive: false,
                    },
                  ],
                },
              ],
              variants: [
                {
                  id: retainedVariantId,
                  version: retained.variants[0].version,
                  sku: retained.variants[0].sku,
                  regularPriceCents: retained.variants[0].regularPriceCents,
                  salePriceCents: retained.variants[0].salePriceCents,
                  lowStockThreshold: retained.variants[0].lowStockThreshold,
                  isActive: false,
                  optionValueIds: [matteValueId],
                },
              ],
            },
            context.staffId
          );
          const archivedConfigurationAfter = (
            await pool.query(
              `SELECT 'type' record_type,id,is_active,display_order,updated_at,
                      archived_at,archived_by_user_id,NULL::integer version
                 FROM product_option_types WHERE id=$1
               UNION ALL
               SELECT 'value',id,is_active,display_order,updated_at,
                      archived_at,archived_by_user_id,NULL::integer
                 FROM product_option_values WHERE id=$2
               UNION ALL
               SELECT 'variant',id,is_active,NULL::integer,updated_at,
                      archived_at,archived_by_user_id,version
                 FROM product_variants WHERE id=$3
               ORDER BY record_type`,
              [finishTypeId, matteValueId, retainedVariantId]
            )
          ).rows;
          assert.deepEqual(
            archivedConfigurationAfter.map(
              ({ updated_at: _updatedAt, version: _version, ...row }) => row
            ),
            archivedConfigurationBefore.map(
              ({ updated_at: _updatedAt, version: _version, ...row }) => row
            ),
            "retained archived configuration keeps its lifecycle identity"
          );
          retained = await context.productService.getProduct(retained.id);
          await context.productService.replaceConfiguration(
            retained.id,
            {
              version: retained.version,
              optionTypes: [
                {
                  id: finishTypeId,
                  name: "T".repeat(160),
                  values: [{ id: matteValueId, value: "V".repeat(160) }],
                },
              ],
              variants: [
                {
                  id: retainedVariantId,
                  version: retained.variants[0].version,
                  sku: "A".repeat(64),
                  regularPriceCents: 2_147_483_647,
                  salePriceCents: 1,
                  optionValueIds: [matteValueId],
                },
              ],
            },
            context.staffId
          );
          retained = await context.productService.getProduct(retained.id);
          assert.equal(retained.optionTypes[0].id, finishTypeId);
          assert.equal(retained.optionTypes[0].values[0].id, matteValueId);
          assert.equal(retained.optionTypes[0].name.length, 160);
          assert.equal(retained.optionTypes[0].values[0].value.length, 160);
          assert.equal(retained.variants[0].id, retainedVariantId);
          assert.equal(retained.variants[0].sku.length, 64);
          await assert.rejects(
            context.productService.replaceConfiguration(
              retained.id,
              {
                version: retained.version,
                optionTypes: [
                  {
                    id: finishTypeId,
                    name: "T".repeat(161),
                    values: [{ id: matteValueId, value: "V".repeat(160) }],
                  },
                ],
                variants: [
                  {
                    id: retainedVariantId,
                    version: retained.variants[0].version,
                    sku: retained.variants[0].sku,
                    regularPriceCents: retained.variants[0].regularPriceCents,
                    salePriceCents: retained.variants[0].salePriceCents,
                    optionValueIds: [matteValueId],
                  },
                ],
              },
              context.staffId
            ),
            (error) => error.code === "CATALOG_VALIDATION_ERROR"
          );

          for (const invalidVariant of [
            { sku: "A", regularPriceCents: 100 },
            { sku: "BAD SKU", regularPriceCents: 100 },
            { sku: "PRICE-ZERO", regularPriceCents: 0 },
            {
              sku: "SALE-EQUAL",
              regularPriceCents: 100,
              salePriceCents: 100,
            },
          ]) {
            await assert.rejects(
              context.productService.createVariant(retained.id, {
                ...invalidVariant,
                productVersion: retained.version,
                optionValueIds: [matteValueId],
              }),
              (error) =>
                error.code ===
                (invalidVariant.sku === "SALE-EQUAL"
                  ? "SALE_PRICE_INVALID"
                  : "CATALOG_VALIDATION_ERROR")
            );
          }

          const galleryImage = await insertImage({
            productId: retained.id,
            actorUserId: context.staffId,
            imageStorage,
          });
          const galleryUpdate = await context.productService.updateVariant(
            retained.id,
            retainedVariantId,
            {
              version: retained.variants[0].version,
              productVersion: retained.version,
              sku: retained.variants[0].sku,
              regularPriceCents: retained.variants[0].regularPriceCents,
              salePriceCents: retained.variants[0].salePriceCents,
              lowStockThreshold: retained.variants[0].lowStockThreshold,
              galleryImageId: galleryImage.id,
              optionValueIds: [matteValueId],
            },
            context.staffId
          );
          const sharedReference = await context.productService.createVariant(
            retained.id,
            {
              productVersion: galleryUpdate.productVersion,
              sku: "SHARED-GALLERY-ARCHIVED",
              regularPriceCents: 100,
              isActive: false,
              galleryImageId: galleryImage.id,
              optionValueIds: [matteValueId],
            },
            context.adminId
          );
          assert.equal(sharedReference.variant.galleryImageId, galleryImage.id);
          await assert.rejects(
            context.productService.createVariant(
              retained.id,
              {
                productVersion: sharedReference.productVersion,
                sku: retained.variants[0].sku,
                regularPriceCents: 100,
                isActive: false,
                optionValueIds: [matteValueId],
              },
              context.staffId
            ),
            (error) => error.code === "SKU_CONFLICT"
          );
          await assert.rejects(
            context.imageService.archiveImage(
              retained.id,
              galleryImage.id,
              galleryImage.version,
              context.adminId
            ),
            (error) => error.code === "PRODUCT_IMAGE_IN_USE"
          );

          const other = await createDefaultDraft({
            productService: context.productService,
            actorUserId: context.adminId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            name: "Other Gallery Product",
            slug: "other-gallery-product",
            sku: "OTHER-GALLERY",
          });
          const otherImage = await insertImage({
            productId: other.id,
            actorUserId: context.adminId,
            imageStorage,
          });
          await expectTransactionFailure(
            (client) =>
              client.query(
                "UPDATE product_variants SET gallery_image_id=$1 WHERE id=$2",
                [otherImage.id, retainedVariantId]
              ),
            /foreign key|same product|gallery/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `INSERT INTO variant_option_values
                  (variant_id,option_type_id,option_value_id) VALUES ($1,$2,$3)`,
                [other.variants[0].id, finishTypeId, matteValueId]
              ),
            /same product|integrity/i
          );
          const otherTypeId = createId();
          await pool.query(
            `INSERT INTO product_option_types
              (id,product_id,name,display_order,is_active,archived_at,
               archived_by_user_id,created_by_user_id,updated_by_user_id)
             VALUES ($1,$2,'Other owner type',0,false,now(),$3,$3,$3)`,
            [otherTypeId, other.id, context.adminId]
          );
          const otherTypeFixture = (
            await pool.query(
              `SELECT product_id,is_active,archived_at,archived_by_user_id
                 FROM product_option_types WHERE id=$1`,
              [otherTypeId]
            )
          ).rows[0];
          assert.ok(otherTypeFixture, "Expected the owner option-type fixture");
          assert.equal(otherTypeFixture.product_id, other.id);
          assert.equal(otherTypeFixture.is_active, false);
          assert.ok(otherTypeFixture.archived_at);
          assert.equal(otherTypeFixture.archived_by_user_id, context.adminId);
          await expectTransactionFailure(
            (client) =>
              client.query(
                "UPDATE product_option_types SET product_id=$1 WHERE id=$2",
                [other.id, finishTypeId]
              ),
            /owner|move|integrity/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                "UPDATE product_option_values SET option_type_id=$1 WHERE id=$2",
                [otherTypeId, matteValueId]
              ),
            /foreign key|owner|move|integrity/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                "UPDATE product_variants SET product_id=$1 WHERE id=$2",
                [other.id, retainedVariantId]
              ),
            /foreign key|owner|move|gallery|integrity/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                "UPDATE product_images SET product_id=$1 WHERE id=$2",
                [other.id, galleryImage.id]
              ),
            /cannot move|owner|integrity/i
          );
          for (const [table, id] of [
            ["product_option_types", finishTypeId],
            ["product_option_values", matteValueId],
            ["product_variants", retainedVariantId],
          ]) {
            await expectTransactionFailure(
              (client) =>
                client.query(`DELETE FROM ${table} WHERE id=$1`, [id]),
              /archived, not deleted|foreign key|RESTRICT/i
            );
          }

          const limits = await context.productService.createProduct(
            { name: "Configuration Limits", slug: "configuration-limits" },
            context.adminId
          );
          for (let index = 0; index < 5; index += 1) {
            await pool.query(
              `INSERT INTO product_option_types
                (id,product_id,name,display_order,created_by_user_id,updated_by_user_id)
               VALUES ($1,$2,$3,$4,$5,$5)`,
              [createId(), limits.id, `Type ${index}`, index, context.adminId]
            );
          }
          await expectTransactionFailure(
            (client) =>
              client.query(
                `INSERT INTO product_option_types
                  (id,product_id,name,display_order,created_by_user_id,updated_by_user_id)
                 VALUES ($1,$2,'Sixth',5,$3,$3)`,
                [createId(), limits.id, context.adminId]
              ),
            /five active option types/i
          );
          const valueType = (
            await pool.query(
              "SELECT id FROM product_option_types WHERE product_id=$1 ORDER BY display_order LIMIT 1",
              [limits.id]
            )
          ).rows[0];
          for (let index = 0; index < 100; index += 1) {
            await pool.query(
              `INSERT INTO product_option_values
                (id,option_type_id,value,display_order,created_by_user_id,updated_by_user_id)
               VALUES ($1,$2,$3,$4,$5,$5)`,
              [
                createId(),
                valueType.id,
                `Value ${index}`,
                index,
                context.adminId,
              ]
            );
          }
          await expectTransactionFailure(
            (client) =>
              client.query(
                `INSERT INTO product_option_values
                  (id,option_type_id,value,display_order,created_by_user_id,updated_by_user_id)
                 VALUES ($1,$2,'Value 101',100,$3,$3)`,
                [createId(), valueType.id, context.adminId]
              ),
            /one hundred active values/i
          );
          const archivedType = (
            await pool.query(
              `SELECT id FROM product_option_types WHERE product_id=$1
                ORDER BY display_order DESC LIMIT 1`,
              [limits.id]
            )
          ).rows[0];
          await pool.query(
            `UPDATE product_option_types SET is_active=false,archived_at=now(),
              archived_by_user_id=$2,updated_at=now(),updated_by_user_id=$2
              WHERE id=$1`,
            [archivedType.id, context.adminId]
          );
          await pool.query(
            `INSERT INTO product_option_types
              (id,product_id,name,display_order,created_by_user_id,updated_by_user_id)
             VALUES ($1,$2,'Replacement fifth type',5,$3,$3)`,
            [createId(), limits.id, context.adminId]
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE product_option_types SET is_active=true,archived_at=NULL,
                  archived_by_user_id=NULL,updated_at=now(),updated_by_user_id=$2
                  WHERE id=$1`,
                [archivedType.id, context.staffId]
              ),
            /five active option types/i
          );
          const archivedValue = (
            await pool.query(
              `SELECT id FROM product_option_values WHERE option_type_id=$1
                ORDER BY display_order LIMIT 1`,
              [valueType.id]
            )
          ).rows[0];
          await pool.query(
            `UPDATE product_option_values SET is_active=false,archived_at=now(),
              archived_by_user_id=$2,updated_at=now(),updated_by_user_id=$2
              WHERE id=$1`,
            [archivedValue.id, context.staffId]
          );
          await pool.query(
            `INSERT INTO product_option_values
              (id,option_type_id,value,display_order,created_by_user_id,updated_by_user_id)
             VALUES ($1,$2,'Replacement value',100,$3,$3)`,
            [createId(), valueType.id, context.adminId]
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE product_option_values SET is_active=true,archived_at=NULL,
                  archived_by_user_id=NULL,updated_at=now(),updated_by_user_id=$2
                  WHERE id=$1`,
                [archivedValue.id, context.adminId]
              ),
            /one hundred active values/i
          );
          context.visibleProduct = await context.productService.getProduct(
            visible.id
          );
          context.retainedProduct = retained;
          context.lifecycleOptionTypeId = finishTypeId;
          context.lifecycleOptionValueId = matteValueId;
          context.lifecycleVariantId = retainedVariantId;
        }
      );

      await t.test(
        "serializes the five-hundred-active-variant limit for creation and reactivation",
        async () => {
          const limitedProduct = await context.productService.createProduct(
            {
              name: "Concurrent Variant Limit",
              slug: "concurrent-variant-limit",
              brandId: context.apiBrand.id,
              categoryId: context.apiCategory.id,
              description: "Synthetic active-variant boundary verification.",
              basePriceCents: 1000,
            },
            context.adminId
          );
          await pool.query(
            `INSERT INTO product_option_types
              (id,product_id,name,display_order,created_by_user_id,updated_by_user_id)
             VALUES ($1,$2,'Synthetic boundary option',0,$3,$3)`,
            [createId(), limitedProduct.id, context.adminId]
          );
          const seedVariants = Array.from({ length: 499 }, (_, index) => ({
            id: createId(),
            sku: `LIMIT-${String(index + 1).padStart(3, "0")}`,
            combinationKey: `limit-${index + 1}`,
          }));
          await pool.query(
            `INSERT INTO product_variants
              (id,product_id,sku,regular_price_cents,is_default,is_active,
               combination_key,created_by_user_id,updated_by_user_id)
             SELECT seed.id,$1,seed.sku,1000,false,true,seed.combination_key,$2,$2
               FROM unnest($3::uuid[],$4::text[],$5::text[])
                 AS seed(id,sku,combination_key)`,
            [
              limitedProduct.id,
              context.adminId,
              seedVariants.map((variant) => variant.id),
              seedVariants.map((variant) => variant.sku),
              seedVariants.map((variant) => variant.combinationKey),
            ]
          );

          const runConcurrentMutations = async (mutations) =>
            Promise.all(
              mutations.map(async (mutation) => {
                const client = await pool.connect();
                try {
                  await client.query("BEGIN");
                  await mutation(client);
                  await client.query("COMMIT");
                  return { status: "fulfilled" };
                } catch (error) {
                  await client.query("ROLLBACK").catch(() => {});
                  return { status: "rejected", error };
                } finally {
                  client.release();
                }
              })
            );

          const concurrentCreateIds = [createId(), createId()];
          const createResults = await runConcurrentMutations(
            concurrentCreateIds.map(
              (variantId, index) => (client) =>
                client.query(
                  `INSERT INTO product_variants
                  (id,product_id,sku,regular_price_cents,is_default,is_active,
                   combination_key,created_by_user_id,updated_by_user_id)
                 VALUES ($1,$2,$3,1000,false,true,$4,$5,$5)`,
                  [
                    variantId,
                    limitedProduct.id,
                    `LIMIT-CREATE-${index + 1}`,
                    `limit-create-${index + 1}`,
                    context.staffId,
                  ]
                )
            )
          );
          assert.equal(
            createResults.filter((result) => result.status === "fulfilled")
              .length,
            1
          );
          const rejectedCreate = createResults.find(
            (result) => result.status === "rejected"
          );
          assert.equal(rejectedCreate.error.code, "23514");
          assert.match(
            rejectedCreate.error.message,
            /five hundred active variants/i
          );
          let activeCount = await pool.query(
            `SELECT count(*)::integer count FROM product_variants
              WHERE product_id=$1 AND is_active`,
            [limitedProduct.id]
          );
          assert.equal(activeCount.rows[0].count, 500);

          await pool.query(
            `UPDATE product_variants
                SET is_active=false,archived_at=now(),archived_by_user_id=$2,
                    version=version+1,updated_at=now(),updated_by_user_id=$2
              WHERE id=$1`,
            [seedVariants[0].id, context.adminId]
          );
          const archivedVariantIds = [createId(), createId()];
          await pool.query(
            `INSERT INTO product_variants
              (id,product_id,sku,regular_price_cents,is_default,is_active,
               combination_key,archived_at,archived_by_user_id,
               created_by_user_id,updated_by_user_id)
             SELECT seed.id,$1,seed.sku,1000,false,false,seed.combination_key,
                    now(),$2,$2,$2
               FROM unnest($3::uuid[],$4::text[],$5::text[])
                 AS seed(id,sku,combination_key)`,
            [
              limitedProduct.id,
              context.staffId,
              archivedVariantIds,
              ["LIMIT-REACTIVATE-1", "LIMIT-REACTIVATE-2"],
              ["limit-reactivate-1", "limit-reactivate-2"],
            ]
          );
          const reactivationResults = await runConcurrentMutations(
            archivedVariantIds.map(
              (variantId) => (client) =>
                client.query(
                  `UPDATE product_variants
                    SET is_active=true,archived_at=NULL,archived_by_user_id=NULL,
                        version=version+1,updated_at=now(),updated_by_user_id=$2
                  WHERE id=$1`,
                  [variantId, context.adminId]
                )
            )
          );
          assert.equal(
            reactivationResults.filter(
              (result) => result.status === "fulfilled"
            ).length,
            1
          );
          const rejectedReactivation = reactivationResults.find(
            (result) => result.status === "rejected"
          );
          assert.equal(rejectedReactivation.error.code, "23514");
          assert.match(
            rejectedReactivation.error.message,
            /five hundred active variants/i
          );
          activeCount = await pool.query(
            `SELECT count(*)::integer count FROM product_variants
              WHERE product_id=$1 AND is_active`,
            [limitedProduct.id]
          );
          assert.equal(activeCount.rows[0].count, 500);
        }
      );

      await t.test(
        "rejects every partial option-type, option-value, and variant archive tuple",
        async () => {
          await assertArchiveLifecycleTuples(
            "product_option_types",
            context.lifecycleOptionTypeId,
            context.adminId
          );
          await assertArchiveLifecycleTuples(
            "product_option_values",
            context.lifecycleOptionValueId,
            context.staffId
          );
          await assertArchiveLifecycleTuples(
            "product_variants",
            context.lifecycleVariantId,
            context.adminId
          );
        }
      );

      await t.test(
        "enforces authenticated multipart image boundaries and records attributed lifecycle actions",
        async () => {
          let product = await createDefaultDraft({
            productService: context.productService,
            actorUserId: context.adminId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            name: "Multipart Image Product",
            slug: "multipart-image-product",
            sku: "MULTIPART-IMAGE",
          });
          const png = await syntheticImage("png"),
            uploadUrl = `${context.apiUrl}/api/admin/catalog/products/${product.id}/images`,
            temporaryBefore = await temporaryUploadNames();

          const unauthenticated = await fetch(uploadUrl, {
            method: "POST",
            headers: { Origin: CLIENT_URL },
            body: imageForm({
              contents: png,
              filename: "unauthenticated.png",
              type: "image/png",
              altText: "Unauthenticated image",
              expectedVersion: product.version,
            }),
          });
          assert.equal(unauthenticated.status, 401);

          const missingCsrfHeaders = multipartHeaders(context.adminSession);
          delete missingCsrfHeaders["X-CSRF-Token"];
          const missingCsrf = await fetch(uploadUrl, {
            method: "POST",
            headers: missingCsrfHeaders,
            body: imageForm({
              contents: png,
              filename: "missing-csrf.png",
              type: "image/png",
              altText: "Missing CSRF image",
              expectedVersion: product.version,
            }),
          });
          assert.equal(missingCsrf.status, 403);

          const invalidCsrf = await fetch(uploadUrl, {
            method: "POST",
            headers: {
              ...multipartHeaders(context.adminSession),
              "X-CSRF-Token": "invalid-csrf-token",
            },
            body: imageForm({
              contents: png,
              filename: "invalid-csrf.png",
              type: "image/png",
              altText: "Invalid CSRF image",
              expectedVersion: product.version,
            }),
          });
          assert.equal(invalidCsrf.status, 403);

          const foreignOrigin = await fetch(uploadUrl, {
            method: "POST",
            headers: multipartHeaders(
              context.adminSession,
              "https://untrusted.example.test"
            ),
            body: imageForm({
              contents: png,
              filename: "foreign-origin.png",
              type: "image/png",
              altText: "Foreign origin image",
              expectedVersion: product.version,
            }),
          });
          assert.equal(foreignOrigin.status, 403);
          assert.deepEqual(await temporaryUploadNames(), temporaryBefore);

          const adminUpload = await fetch(uploadUrl, {
            method: "POST",
            headers: multipartHeaders(context.adminSession),
            body: imageForm({
              contents: png,
              filename: "admin-image.png",
              type: "image/png",
              altText: "Admin multipart image",
              expectedVersion: product.version,
            }),
          });
          assert.equal(adminUpload.status, 201);
          const adminUploadBody = await adminUpload.json();
          assert.equal(adminUploadBody.image.mediaType, "image/webp");
          product = await context.productService.getProduct(product.id);
          assert.equal(product.version, adminUploadBody.productVersion);

          const boundaryWebp = await syntheticImage("webp"),
            boundaryUpload = Buffer.concat([
              boundaryWebp,
              Buffer.alloc(3 * 1024 * 1024 - boundaryWebp.byteLength),
            ]),
            staffUpload = await fetch(uploadUrl, {
              method: "POST",
              headers: multipartHeaders(context.staffSession),
              body: imageForm({
                contents: boundaryUpload,
                filename: "staff-boundary.webp",
                type: "image/webp",
                altText: "Staff boundary image",
                expectedVersion: product.version,
              }),
            });
          assert.equal(staffUpload.status, 201);
          const staffUploadBody = await staffUpload.json();
          product = await context.productService.getProduct(product.id);
          assert.equal(product.version, staffUploadBody.productVersion);
          assert.deepEqual(await temporaryUploadNames(), temporaryBefore);

          const oversizedUpload = await fetch(uploadUrl, {
            method: "POST",
            headers: multipartHeaders(context.adminSession),
            body: imageForm({
              contents: Buffer.concat([
                boundaryWebp,
                Buffer.alloc(3 * 1024 * 1024 + 1 - boundaryWebp.byteLength),
              ]),
              filename: "oversized.webp",
              type: "image/webp",
              altText: "Oversized image",
              expectedVersion: product.version,
            }),
          });
          assert.equal(oversizedUpload.status, 413);
          assert.deepEqual(await oversizedUpload.json(), {
            status: "error",
            message: "Product images must be no larger than 3 MB",
            code: "PRODUCT_IMAGE_UPLOAD_LIMIT",
          });
          assert.deepEqual(await temporaryUploadNames(), temporaryBefore);

          for (const image of [adminUploadBody.image, staffUploadBody.image]) {
            const mainKey = createStorageKey(image.id, "main"),
              thumbnailKey = createStorageKey(image.id, "thumbnail"),
              main = imageStorage.files.get(mainKey),
              thumbnail = imageStorage.files.get(thumbnailKey);
            assert.ok(Buffer.isBuffer(main));
            assert.ok(Buffer.isBuffer(thumbnail));
            const mainMetadata = await sharp(main).metadata(),
              thumbnailMetadata = await sharp(thumbnail).metadata();
            for (const metadata of [mainMetadata, thumbnailMetadata]) {
              assert.equal(metadata.format, "webp");
              assert.equal(metadata.orientation, undefined);
              assert.equal(metadata.exif, undefined);
              assert.equal(metadata.icc, undefined);
            }
            assert.ok(main.byteLength <= 512_000);
            assert.ok(thumbnail.byteLength <= 102_400);
            assert.ok(
              mainMetadata.width <= 1600 && mainMetadata.height <= 1600
            );
            assert.ok(
              thumbnailMetadata.width <= 480 && thumbnailMetadata.height <= 480
            );
          }

          const imageRows = await pool.query(
            `SELECT id,media_type,main_width,main_height,main_byte_size,
                    thumbnail_width,thumbnail_height,thumbnail_byte_size,
                    alt_text,created_by_user_id
               FROM product_images WHERE product_id=$1 ORDER BY display_order`,
            [product.id]
          );
          assert.equal(imageRows.rowCount, 2);
          assert.deepEqual(
            imageRows.rows.map((row) => row.created_by_user_id),
            [context.adminId, context.staffId]
          );
          assert.ok(
            imageRows.rows.every(
              (row) =>
                row.media_type === "image/webp" &&
                row.main_width <= 1600 &&
                row.main_height <= 1600 &&
                row.main_byte_size <= 512_000 &&
                row.thumbnail_width <= 480 &&
                row.thumbnail_height <= 480 &&
                row.thumbnail_byte_size <= 102_400
            )
          );

          const replacementJpeg = await syntheticImage("jpeg", {
              width: 50,
              height: 30,
              orientation: 6,
            }),
            replaceResponse = await fetch(
              `${uploadUrl}/${adminUploadBody.image.id}`,
              {
                method: "PUT",
                headers: multipartHeaders(context.staffSession),
                body: imageForm({
                  contents: replacementJpeg,
                  filename: "replacement.jpg",
                  type: "image/jpeg",
                  altText: "Staff replacement image",
                  expectedVersion: adminUploadBody.image.version,
                }),
              }
            );
          assert.equal(replaceResponse.status, 200);
          const replacementBody = await replaceResponse.json(),
            replacementStorage = await pool.query(
              "SELECT main_storage_key FROM product_images WHERE id=$1",
              [replacementBody.image.id]
            ),
            replacementMain = imageStorage.files.get(
              replacementStorage.rows[0].main_storage_key
            ),
            replacementMetadata = await sharp(replacementMain).metadata();
          assert.equal(replacementMetadata.width, 30);
          assert.equal(replacementMetadata.height, 50);
          assert.equal(replacementMetadata.orientation, undefined);
          assert.equal(replacementMetadata.exif, undefined);
          product = await context.productService.getProduct(product.id);

          const orderedIds = [
              staffUploadBody.image.id,
              adminUploadBody.image.id,
            ],
            reorderResponse = await fetch(`${uploadUrl}/order`, {
              method: "PUT",
              headers: mutationHeaders(context.adminSession),
              body: JSON.stringify({
                imageIds: orderedIds,
                expectedVersion: product.version,
              }),
            });
          assert.equal(reorderResponse.status, 200);
          product = await context.productService.getProduct(product.id);
          assert.deepEqual(
            product.images
              .filter((image) => !image.archivedAt)
              .map((image) => image.id),
            orderedIds
          );

          const staffImage = product.images.find(
              (image) => image.id === staffUploadBody.image.id
            ),
            archiveResponse = await fetch(`${uploadUrl}/${staffImage.id}`, {
              method: "DELETE",
              headers: mutationHeaders(context.staffSession),
              body: JSON.stringify({ expectedVersion: staffImage.version }),
            });
          assert.equal(archiveResponse.status, 200);
          const archiveBody = await archiveResponse.json(),
            restoreResponse = await fetch(
              `${uploadUrl}/${staffImage.id}/restore`,
              {
                method: "POST",
                headers: mutationHeaders(context.adminSession),
                body: JSON.stringify({
                  expectedVersion: archiveBody.image.version,
                }),
              }
            );
          assert.equal(restoreResponse.status, 200);

          const authenticatedRead = await fetch(
            `${context.apiUrl}/api/admin/catalog/images/${adminUploadBody.image.id}/main`,
            { headers: { Cookie: context.staffSession.cookie } }
          );
          assert.equal(authenticatedRead.status, 200);
          assert.equal(
            authenticatedRead.headers.get("content-type"),
            "image/webp"
          );
          const unauthenticatedRead = await fetch(
            `${context.apiUrl}/api/admin/catalog/images/${adminUploadBody.image.id}/main`
          );
          assert.equal(unauthenticatedRead.status, 401);

          product = await context.productService.getProduct(product.id);
          const corruptResponse = await fetch(uploadUrl, {
            method: "POST",
            headers: multipartHeaders(context.adminSession),
            body: imageForm({
              contents: Buffer.from("corrupt image"),
              filename: "corrupt.jpg",
              type: "image/jpeg",
              altText: "Corrupt image",
              expectedVersion: product.version,
            }),
          });
          assert.equal(corruptResponse.status, 422);
          const corruptBody = await corruptResponse.json(),
            exposed = JSON.stringify(corruptBody);
          assert.doesNotMatch(exposed, /cosmic-product-image|catalog-images/i);
          assert.doesNotMatch(exposed, /[A-Za-z]:[\\/]|\/tmp\//);
          assert.deepEqual(await temporaryUploadNames(), temporaryBefore);

          const audit = await pool.query(
            `SELECT actor_user_id,action,metadata
               FROM audit_events
              WHERE target_id=$1
                AND action IN ('catalog.product.image_added',
                               'catalog.product.image_replaced',
                               'catalog.product.images_reordered',
                               'catalog.product.image_archived',
                               'catalog.product.image_restored')`,
            [product.id]
          );
          const actionActors = new Map(
            audit.rows.map((row) => [
              `${row.action}:${row.metadata?.imageId ?? "none"}`,
              row.actor_user_id,
            ])
          );
          assert.equal(
            actionActors.get(
              `catalog.product.image_added:${adminUploadBody.image.id}`
            ),
            context.adminId
          );
          assert.equal(
            actionActors.get(
              `catalog.product.image_added:${staffUploadBody.image.id}`
            ),
            context.staffId
          );
          assert.equal(
            actionActors.get(
              `catalog.product.image_replaced:${adminUploadBody.image.id}`
            ),
            context.staffId
          );
          assert.equal(
            actionActors.get("catalog.product.images_reordered:none"),
            context.adminId
          );
          assert.equal(
            actionActors.get(
              `catalog.product.image_archived:${staffUploadBody.image.id}`
            ),
            context.staffId
          );
          assert.equal(
            actionActors.get(
              `catalog.product.image_restored:${staffUploadBody.image.id}`
            ),
            context.adminId
          );
        }
      );

      await t.test(
        "cleans reserved storage after connection, insert, audit, commit, and partial storage failures",
        async () => {
          const product = await createDefaultDraft({
              productService: context.productService,
              actorUserId: context.adminId,
              brandId: context.apiBrand.id,
              categoryId: context.apiCategory.id,
              name: "Image Failure Product",
              slug: "image-failure-product",
              sku: "IMAGE-FAILURE",
            }),
            png = await syntheticImage("png");

          function poolWithFailure(stage) {
            return {
              query: (...args) => pool.query(...args),
              async connect() {
                if (stage === "connect") {
                  throw new Error("synthetic image connect failure");
                }
                const client = await pool.connect();
                return {
                  query: async (sql, values) => {
                    if (
                      (stage === "insert" &&
                        sql.includes("INSERT INTO product_images")) ||
                      (stage === "audit" &&
                        sql.includes("INSERT INTO audit_events")) ||
                      (stage === "commit" && sql === "COMMIT")
                    ) {
                      throw new Error(`synthetic image ${stage} failure`);
                    }
                    return client.query(sql, values);
                  },
                  release: () => client.release(),
                };
              },
            };
          }

          for (const stage of ["connect", "insert", "audit", "commit"]) {
            const isolatedStorage = createMemoryImageStorage(),
              attemptedKeys = [],
              originalPut = isolatedStorage.put;
            isolatedStorage.put = async (key, contents) => {
              attemptedKeys.push(key);
              await originalPut(key, contents);
            };
            const service = createCatalogImageService({
                pool: poolWithFailure(stage),
                imageStorage: isolatedStorage,
              }),
              file = await temporaryImageFile(png);
            await assert.rejects(
              service.addImage(
                product.id,
                {
                  file,
                  altText: `Synthetic ${stage} failure image`,
                  expectedVersion: product.version,
                },
                context.staffId
              ),
              new RegExp(`synthetic image ${stage} failure`, "i")
            );
            await assert.rejects(access(file.path), { code: "ENOENT" });
            assert.equal(isolatedStorage.files.size, 0);
            assert.equal(attemptedKeys.length, 2);
            const reservations = await pool.query(
              "SELECT count(*)::integer count FROM catalog_image_cleanup_queue WHERE storage_key=ANY($1::text[])",
              [attemptedKeys]
            );
            assert.equal(reservations.rows[0].count, 0);
            assert.equal(
              Number(
                (
                  await pool.query(
                    "SELECT count(*) FROM product_images WHERE product_id=$1",
                    [product.id]
                  )
                ).rows[0].count
              ),
              0
            );
          }

          const partialStorage = createMemoryImageStorage(),
            attemptedKeys = [],
            originalPut = partialStorage.put,
            originalDelete = partialStorage.delete;
          let deferMainDeletion = true;
          partialStorage.put = async (key, contents) => {
            attemptedKeys.push(key);
            if (key.endsWith("thumbnail.webp")) {
              throw new ImageStorageError("put");
            }
            await originalPut(key, contents);
          };
          partialStorage.delete = async (key) => {
            if (deferMainDeletion && key.endsWith("main.webp")) {
              throw new ImageStorageError("delete");
            }
            await originalDelete(key);
          };
          const partialService = createCatalogImageService({
              pool,
              imageStorage: partialStorage,
            }),
            partialFile = await temporaryImageFile(png);
          await assert.rejects(
            partialService.addImage(
              product.id,
              {
                file: partialFile,
                altText: "Partial storage failure image",
                expectedVersion: product.version,
              },
              context.adminId
            ),
            (error) => error.code === "IMAGE_STORAGE_PUT_FAILED"
          );
          await assert.rejects(access(partialFile.path), { code: "ENOENT" });
          assert.equal(partialStorage.files.size, 1);
          assert.equal(attemptedKeys.length, 2);
          let reservations = await pool.query(
            "SELECT storage_key FROM catalog_image_cleanup_queue WHERE storage_key=ANY($1::text[])",
            [attemptedKeys]
          );
          assert.equal(reservations.rowCount, 1);
          assert.match(reservations.rows[0].storage_key, /\/main[.]webp$/);

          deferMainDeletion = false;
          await pool.query(
            `UPDATE catalog_image_cleanup_queue SET next_attempt_at=created_at
              WHERE storage_key=ANY($1::text[])`,
            [attemptedKeys]
          );
          const cleanupService = createCatalogImageCleanupService({
              pool,
              imageStorage: partialStorage,
            }),
            cleanup = await cleanupService.runBatch();
          assert.equal(cleanup.lockAcquired, true);
          assert.equal(cleanup.failures, 0);
          assert.equal(partialStorage.files.size, 0);
          reservations = await pool.query(
            "SELECT storage_key FROM catalog_image_cleanup_queue WHERE storage_key=ANY($1::text[])",
            [attemptedKeys]
          );
          assert.equal(reservations.rowCount, 0);
        }
      );

      await t.test(
        "enforces image limits, versions, ordering, references, final-image safety, retention, purge, and opaque keys",
        async () => {
          const product = context.countProduct;
          const oversizedImageId = createId();
          await expectTransactionFailure(
            (client) =>
              client.query(
                `INSERT INTO product_images
                  (id,product_id,main_storage_key,thumbnail_storage_key,media_type,
                   main_width,main_height,main_byte_size,thumbnail_width,
                   thumbnail_height,thumbnail_byte_size,alt_text,display_order,
                   created_by_user_id,updated_by_user_id)
                 VALUES ($1,$2,$3,$4,'image/webp',1600,1600,512001,480,480,
                         1024,'Oversized output',1,$5,$5)`,
                [
                  oversizedImageId,
                  product.id,
                  createStorageKey(oversizedImageId, "main"),
                  createStorageKey(oversizedImageId, "thumbnail"),
                  context.adminId,
                ]
              ),
            /output_limits|check constraint/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `INSERT INTO product_images
                  (id,product_id,main_storage_key,thumbnail_storage_key,media_type,
                   main_width,main_height,main_byte_size,thumbnail_width,
                   thumbnail_height,thumbnail_byte_size,alt_text,display_order,
                   created_by_user_id,updated_by_user_id)
                 VALUES ($1,$2,'C:/private/main.webp','/private/thumbnail.webp',
                         'image/webp',100,100,1000,100,100,500,
                         'Path key rejected',1,$3,$3)`,
                [createId(), product.id, context.adminId]
              ),
            /storage.*key|opaque|check constraint/i
          );
          const longAltImageId = createId();
          await expectTransactionFailure(
            (client) =>
              client.query(
                `INSERT INTO product_images
                  (id,product_id,main_storage_key,thumbnail_storage_key,media_type,
                   main_width,main_height,main_byte_size,thumbnail_width,
                   thumbnail_height,thumbnail_byte_size,alt_text,display_order,
                   created_by_user_id,updated_by_user_id)
                 VALUES ($1,$2,$3,$4,'image/webp',100,100,1000,100,100,500,
                         $5,1,$6,$6)`,
                [
                  longAltImageId,
                  product.id,
                  createStorageKey(longAltImageId, "main"),
                  createStorageKey(longAltImageId, "thumbnail"),
                  "a".repeat(301),
                  context.adminId,
                ]
              ),
            /alt|value too long|check constraint/i
          );
          for (let displayOrder = 1; displayOrder < 5; displayOrder += 1) {
            await insertImage({
              productId: product.id,
              actorUserId: context.staffId,
              imageStorage,
              displayOrder,
              altText:
                displayOrder === 1
                  ? "a".repeat(300)
                  : `Synthetic image ${displayOrder + 1}`,
            });
          }
          const capacityOutcomes = await Promise.allSettled([
            insertImage({
              productId: product.id,
              actorUserId: context.adminId,
              imageStorage,
              displayOrder: 5,
              altText: "Concurrent capacity image A",
            }),
            insertImage({
              productId: product.id,
              actorUserId: context.staffId,
              imageStorage,
              displayOrder: 6,
              altText: "Concurrent capacity image B",
            }),
          ]);
          assert.equal(
            capacityOutcomes.filter((outcome) => outcome.status === "fulfilled")
              .length,
            1
          );
          assert.equal(
            capacityOutcomes.filter((outcome) => outcome.status === "rejected")
              .length,
            1
          );
          await assert.rejects(
            insertImage({
              productId: product.id,
              actorUserId: context.adminId,
              imageStorage,
              displayOrder: 7,
            }),
            /six active images/i
          );
          let refreshed = await context.productService.getProduct(product.id);
          assert.equal(
            refreshed.images.filter((image) => !image.archivedAt).length,
            6
          );
          assert.ok(
            refreshed.images.some((image) => image.altText.length === 300)
          );
          await assert.rejects(
            context.imageService.reorderImages(
              product.id,
              [],
              refreshed.version,
              context.staffId
            ),
            (error) => error.code === "INVALID_IMAGE_ORDER"
          );
          const reversedIds = refreshed.images
            .map((image) => image.id)
            .reverse();
          const reordered = await context.imageService.reorderImages(
            product.id,
            reversedIds,
            refreshed.version,
            context.staffId
          );
          assert.deepEqual(
            (
              await pool.query(
                `SELECT id FROM product_images WHERE product_id=$1
                  AND archived_at IS NULL ORDER BY display_order`,
                [product.id]
              )
            ).rows.map((row) => row.id),
            reversedIds
          );
          await assert.rejects(
            context.imageService.reorderImages(
              product.id,
              reversedIds,
              refreshed.version,
              context.adminId
            ),
            (error) => error.code === "PRODUCT_VERSION_CONFLICT"
          );

          refreshed = await context.productService.getProduct(product.id);
          let variant = refreshed.variants[0];
          const referencedImage = refreshed.images[0];
          const variantUpdate = await context.productService.updateVariant(
            product.id,
            variant.id,
            {
              version: variant.version,
              productVersion: refreshed.version,
              sku: variant.sku,
              regularPriceCents: variant.regularPriceCents,
              salePriceCents: variant.salePriceCents,
              lowStockThreshold: variant.lowStockThreshold,
              isDefault: variant.isDefault,
              galleryImageId: referencedImage.id,
              optionValueIds: variant.optionValueIds,
            },
            context.staffId
          );
          variant = variantUpdate.variant;
          await assert.rejects(
            context.imageService.archiveImage(
              product.id,
              referencedImage.id,
              referencedImage.version - 1,
              context.adminId
            ),
            (error) => error.code === "PRODUCT_IMAGE_VERSION_CONFLICT"
          );
          await assert.rejects(
            context.imageService.archiveImage(
              product.id,
              referencedImage.id,
              referencedImage.version,
              context.adminId
            ),
            (error) => error.code === "PRODUCT_IMAGE_IN_USE"
          );
          const removable = refreshed.images.find(
            (image) => image.id !== referencedImage.id
          );
          const archived = await context.imageService.archiveImage(
            product.id,
            removable.id,
            removable.version,
            context.staffId
          );
          assert.ok(archived.image.archivedAt);
          await expectTransactionFailure(
            (client) =>
              client.query(
                "UPDATE product_variants SET gallery_image_id=$1 WHERE id=$2",
                [removable.id, variant.id]
              ),
            /active image|gallery/i
          );
          assert.ok(
            archived.image.purgeAfter.getTime() -
              archived.image.archivedAt.getTime() >=
              30 * 24 * 60 * 60 * 1000
          );
          const archivedKeys = (
            await pool.query(
              `SELECT main_storage_key,thumbnail_storage_key,archived_by_user_id,
                      updated_by_user_id,updated_at>=created_at timestamps_valid
                 FROM product_images
                WHERE id=$1`,
              [removable.id]
            )
          ).rows[0];
          const keyList = [
            archivedKeys.main_storage_key,
            archivedKeys.thumbnail_storage_key,
          ];
          assert.equal(archivedKeys.archived_by_user_id, context.staffId);
          assert.equal(archivedKeys.updated_by_user_id, context.staffId);
          assert.equal(archivedKeys.timestamps_valid, true);
          const queued = await pool.query(
            `SELECT storage_key FROM catalog_image_cleanup_queue
              WHERE storage_key=ANY($1::text[])`,
            [keyList]
          );
          assert.equal(queued.rowCount, 2);
          assert.ok(
            queued.rows.every((row) =>
              /^[0-9a-f-]{36}\/(main|thumbnail)[.]webp$/i.test(row.storage_key)
            )
          );

          const assertArchivedImageAndQueueRetained = async () => {
            const retainedState = await pool.query(
              `SELECT archived_at,restored_at,version,main_storage_key,
                      thumbnail_storage_key
                 FROM product_images WHERE id=$1`,
              [removable.id]
            );
            assert.ok(retainedState.rows[0].archived_at);
            assert.equal(retainedState.rows[0].restored_at, null);
            assert.equal(retainedState.rows[0].version, archived.image.version);
            assert.equal(retainedState.rows[0].main_storage_key, keyList[0]);
            assert.equal(
              retainedState.rows[0].thumbnail_storage_key,
              keyList[1]
            );
            assert.equal(
              Number(
                (
                  await pool.query(
                    "SELECT count(*) FROM catalog_image_cleanup_queue WHERE storage_key=ANY($1::text[])",
                    [keyList]
                  )
                ).rows[0].count
              ),
              2
            );
          };

          const missingRendition = imageStorage.files.get(keyList[1]);
          assert.ok(Buffer.isBuffer(missingRendition));
          imageStorage.files.delete(keyList[1]);
          try {
            await assert.rejects(
              context.imageService.restoreImage(
                product.id,
                removable.id,
                archived.image.version,
                context.staffId
              ),
              (error) => error.code === "PRODUCT_IMAGE_STORAGE_MISSING"
            );
            await assertArchivedImageAndQueueRetained();
          } finally {
            imageStorage.files.set(keyList[1], missingRendition);
          }

          imageStorage.failingExists.add(keyList[0]);
          let storageFailureResponse;
          try {
            storageFailureResponse = await fetch(
              `${context.apiUrl}/api/admin/catalog/products/${product.id}/images/${removable.id}/restore`,
              {
                method: "POST",
                headers: mutationHeaders(context.adminSession),
                body: JSON.stringify({
                  expectedVersion: archived.image.version,
                }),
              }
            );
          } finally {
            imageStorage.failingExists.delete(keyList[0]);
          }
          assert.equal(storageFailureResponse.status, 500);
          assert.deepEqual(await storageFailureResponse.json(), {
            status: "error",
            message: "Internal server error",
          });
          await assertArchivedImageAndQueueRetained();

          const restored = await context.imageService.restoreImage(
            product.id,
            removable.id,
            archived.image.version,
            context.adminId
          );
          assert.equal(restored.image.archivedAt, null);
          assert.ok(restored.image.restoredAt);
          assert.equal(
            (
              await pool.query(
                "SELECT restored_by_user_id FROM product_images WHERE id=$1",
                [removable.id]
              )
            ).rows[0].restored_by_user_id,
            context.adminId
          );
          assert.equal(
            Number(
              (
                await pool.query(
                  "SELECT count(*) FROM catalog_image_cleanup_queue WHERE storage_key=ANY($1::text[])",
                  [keyList]
                )
              ).rows[0].count
            ),
            0
          );

          const finalProduct = await createActiveProduct({
            productService: context.productService,
            actorUserId: context.adminId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            imageStorage,
            name: "Final Image Product",
            slug: "final-image-product",
            sku: "FINAL-IMAGE",
          });
          await assert.rejects(
            context.imageService.archiveImage(
              finalProduct.id,
              finalProduct.images[0].id,
              finalProduct.images[0].version,
              context.staffId
            ),
            (error) => error.code === "PRODUCT_IMAGE_REQUIRED"
          );
          const archivedProduct = await context.productService.getProduct(
            context.archivedProduct.id
          );
          await assert.rejects(
            context.imageService.archiveImage(
              archivedProduct.id,
              archivedProduct.images[0].id,
              archivedProduct.images[0].version,
              context.staffId
            ),
            (error) => error.code === "PRODUCT_ARCHIVED"
          );

          const purgeProduct = await createDefaultDraft({
            productService: context.productService,
            actorUserId: context.staffId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            name: "Purge Lifecycle Product",
            slug: "purge-lifecycle-product",
            sku: "PURGE-LIFECYCLE",
          });
          const purgeImage = await insertImage({
            productId: purgeProduct.id,
            actorUserId: context.staffId,
            imageStorage,
          });
          await assertImageLifecycleTuples({
            imageId: purgeImage.id,
            actorUserId: context.adminId,
            mainStorageKey: purgeImage.main_storage_key,
            thumbnailStorageKey: purgeImage.thumbnail_storage_key,
          });
          for (const [hasRestoredAt, hasRestoredBy] of [
            [true, false],
            [false, true],
          ]) {
            await expectTransactionFailure(
              (client) =>
                client.query(
                  `UPDATE product_images
                      SET restored_at=CASE WHEN $2 THEN now() ELSE NULL::timestamptz END,
                          restored_by_user_id=CASE WHEN $3 THEN $4::uuid ELSE NULL::uuid END
                    WHERE id=$1`,
                  [purgeImage.id, hasRestoredAt, hasRestoredBy, context.staffId]
                ),
              /restoration metadata may change only during restore|lifecycle_check|check constraint/i
            );
          }
          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE product_images
                    SET restored_at=created_at-interval '1 second',
                        restored_by_user_id=$2
                  WHERE id=$1`,
                [purgeImage.id, context.staffId]
              ),
            /restoration metadata may change only during restore|product_images_lifecycle_check|check constraint/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE product_images
                    SET archived_at=now(),archived_by_user_id=$2,
                        purge_after=now()+interval '29 days'
                  WHERE id=$1`,
                [purgeImage.id, context.adminId]
              ),
            /lifecycle_check|thirty days|check constraint/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE product_images
                    SET archived_at=now(),archived_by_user_id=$2,
                        purge_after=now()+interval '30 days',
                        purged_at=now()+interval '29 days',
                        main_storage_key=NULL,thumbnail_storage_key=NULL
                  WHERE id=$1`,
                [purgeImage.id, context.adminId]
              ),
            /lifecycle_check|thirty days|check constraint/i
          );
          const purgeArchive = await context.imageService.archiveImage(
            purgeProduct.id,
            purgeImage.id,
            purgeImage.version,
            context.staffId
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE product_images SET main_storage_key=NULL,
                  thumbnail_storage_key=NULL,purged_at=now(),updated_at=now()
                  WHERE id=$1`,
                [purgeImage.id]
              ),
            /thirty days|lifecycle|check constraint/i
          );
          const purgeKeys = [
            purgeImage.main_storage_key,
            purgeImage.thumbnail_storage_key,
          ];
          await pool.query(
            `UPDATE product_images SET created_at=now()-interval '32 days',
              archived_at=now()-interval '31 days',
              purge_after=now()-interval '1 day' WHERE id=$1`,
            [purgeImage.id]
          );
          await pool.query(
            `UPDATE catalog_image_cleanup_queue
              SET next_attempt_at=created_at
              WHERE storage_key=ANY($1::text[])`,
            [purgeKeys]
          );
          imageStorage.failingDeletes.add(purgeKeys[1]);
          const deferred = await context.imageCleanupService.runBatch();
          assert.equal(deferred.lockAcquired, true);
          assert.equal(deferred.purgedImages, 0);
          assert.ok(deferred.failures >= 1);
          const retained = await pool.query(
            `SELECT main_storage_key,thumbnail_storage_key,purged_at
              FROM product_images WHERE id=$1`,
            [purgeImage.id]
          );
          assert.equal(retained.rows[0].main_storage_key, purgeKeys[0]);
          assert.equal(retained.rows[0].thumbnail_storage_key, purgeKeys[1]);
          assert.equal(retained.rows[0].purged_at, null);
          imageStorage.failingDeletes.delete(purgeKeys[1]);
          await pool.query(
            `UPDATE catalog_image_cleanup_queue
              SET next_attempt_at=created_at
              WHERE storage_key=ANY($1::text[])`,
            [purgeKeys]
          );
          const purged = await context.imageCleanupService.runBatch();
          assert.equal(purged.purgedImages, 1);
          const metadata = await pool.query(
            `SELECT main_storage_key,thumbnail_storage_key,purged_at,
                    purged_by_user_id,alt_text
              FROM product_images WHERE id=$1`,
            [purgeImage.id]
          );
          assert.equal(metadata.rows[0].main_storage_key, null);
          assert.equal(metadata.rows[0].thumbnail_storage_key, null);
          assert.ok(metadata.rows[0].purged_at);
          assert.equal(
            metadata.rows[0].purged_by_user_id,
            null,
            "automated due purge is valid without a human purge actor"
          );
          assert.equal(metadata.rows[0].alt_text, "Synthetic catalog image");
          const purgeAudit = await pool.query(
            `SELECT actor_user_id,action,target_type
               FROM audit_events
              WHERE target_id=$1 AND action='catalog.product.image_purged'`,
            [purgeImage.id]
          );
          assert.equal(purgeAudit.rowCount, 1);
          assert.equal(purgeAudit.rows[0].actor_user_id, null);
          assert.equal(purgeAudit.rows[0].target_type, "product_image");
          await expectTransactionFailure(
            (client) =>
              client.query(
                "UPDATE product_variants SET gallery_image_id=$1 WHERE id=$2",
                [purgeImage.id, purgeProduct.variants[0].id]
              ),
            /active image|gallery/i
          );
          await assert.rejects(
            context.imageService.restoreImage(
              purgeProduct.id,
              purgeImage.id,
              purgeArchive.image.version,
              context.staffId
            ),
            (error) =>
              [
                "PRODUCT_IMAGE_VERSION_CONFLICT",
                "PRODUCT_IMAGE_PURGED",
              ].includes(error.code)
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                "INSERT INTO catalog_image_cleanup_queue(storage_key) VALUES ('C:/private/main.webp')"
              ),
            /attempt_check|check constraint/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query("DELETE FROM product_images WHERE id=$1", [
                purgeImage.id,
              ]),
            /Product image metadata is retained|archived, not deleted/i
          );

          const readable = refreshed.images.find(
            (image) =>
              image.id !== removable.id && image.id !== referencedImage.id
          );
          const response = await fetch(
            `${context.apiUrl}/api/admin/catalog/images/${readable.id}/main`,
            { headers: { Cookie: context.staffSession.cookie } }
          );
          assert.equal(response.status, 200);
          assert.equal(response.headers.get("content-type"), "image/webp");
          assert.equal(
            response.headers.get("cross-origin-resource-policy"),
            "same-site"
          );
          assert.equal(
            response.headers.get("cache-control"),
            "private, max-age=300"
          );
          assert.ok((await response.arrayBuffer()).byteLength > 0);
          context.inventoryProductId = product.id;
          context.inventoryVariantId = variant.id;
          context.reorderedProductVersion = reordered.productVersion;
        }
      );

      await t.test(
        "keeps concurrent image restore and creation within the six-image boundary",
        async () => {
          let product = await createDefaultDraft({
            productService: context.productService,
            actorUserId: context.adminId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            name: "Restore Capacity Product",
            slug: "restore-capacity-product",
            sku: "RESTORE-CAPACITY",
          });
          const images = [];
          for (let displayOrder = 0; displayOrder < 6; displayOrder += 1) {
            images.push(
              await insertImage({
                productId: product.id,
                actorUserId: context.adminId,
                imageStorage,
                displayOrder,
                altText: `Restore capacity ${displayOrder + 1}`,
              })
            );
          }
          product = await context.productService.getProduct(product.id);
          const archived = await context.imageService.archiveImage(
            product.id,
            images[5].id,
            images[5].version,
            context.staffId
          );
          const outcomes = await Promise.allSettled([
            context.imageService.restoreImage(
              product.id,
              archived.image.id,
              archived.image.version,
              context.adminId
            ),
            insertImage({
              productId: product.id,
              actorUserId: context.staffId,
              imageStorage,
              displayOrder: 5,
              altText: "Concurrent replacement capacity image",
            }),
          ]);
          assert.equal(
            outcomes.filter((outcome) => outcome.status === "fulfilled").length,
            1
          );
          assert.equal(
            outcomes.filter((outcome) => outcome.status === "rejected").length,
            1
          );
          assert.ok(
            outcomes
              .filter((outcome) => outcome.status === "rejected")
              .every((outcome) =>
                /six active images|at most six/i.test(outcome.reason.message)
              )
          );
          const activeCount = await pool.query(
            `SELECT count(*)::integer count FROM product_images
              WHERE product_id=$1 AND archived_at IS NULL`,
            [product.id]
          );
          assert.equal(activeCount.rows[0].count, 6);
        }
      );

      await t.test(
        "ranks and caps Similar Products and orders and caps Complete the Look at twelve",
        async () => {
          const root = await context.categoryService.createCategory(
            { name: "Recommendation Root", displayOrder: 110 },
            context.adminId
          );
          const exactCategory = await context.categoryService.createCategory(
            {
              name: "Recommendation Exact",
              parentId: root.id,
              displayOrder: 0,
            },
            context.adminId
          );
          const siblingCategory = await context.categoryService.createCategory(
            {
              name: "Recommendation Sibling",
              parentId: root.id,
              displayOrder: 1,
            },
            context.staffId
          );
          const outsideCategory = (
            await context.categoryService.listCategories()
          ).find(
            (category) =>
              category.name === "Skincare" && category.parentId === null
          );
          const originBrand = await context.brandService.createBrand(
            { name: "Recommendation Origin Brand" },
            context.adminId
          );
          const otherBrand = await context.brandService.createBrand(
            { name: "Recommendation Other Brand" },
            context.staffId
          );
          const origin = await createActiveProduct({
            productService: context.productService,
            actorUserId: context.adminId,
            brandId: originBrand.id,
            categoryId: exactCategory.id,
            imageStorage,
            name: "Recommendation Origin",
            slug: "recommendation-origin",
            sku: "RECOMMEND-ORIGIN",
            isFeatured: true,
          });
          const specs = [
            [
              "Exact Same Brand",
              "recommend-exact-same",
              "RECOMMEND-01",
              originBrand.id,
              exactCategory.id,
            ],
            [
              "Exact Other Brand",
              "recommend-exact-other",
              "RECOMMEND-02",
              otherBrand.id,
              exactCategory.id,
            ],
            [
              "Sibling Same Brand",
              "recommend-sibling-same",
              "RECOMMEND-03",
              originBrand.id,
              siblingCategory.id,
            ],
            [
              "Sibling Other Brand",
              "recommend-sibling-other",
              "RECOMMEND-04",
              otherBrand.id,
              siblingCategory.id,
            ],
            [
              "Outside Same Brand",
              "recommend-outside-same",
              "RECOMMEND-05",
              originBrand.id,
              outsideCategory.id,
            ],
            [
              "Outside Other A",
              "recommend-outside-a",
              "RECOMMEND-06",
              otherBrand.id,
              outsideCategory.id,
            ],
            [
              "Outside Other B",
              "recommend-outside-b",
              "RECOMMEND-07",
              otherBrand.id,
              outsideCategory.id,
            ],
            [
              "Outside Other C",
              "recommend-outside-c",
              "RECOMMEND-08",
              otherBrand.id,
              outsideCategory.id,
            ],
            [
              "Outside Other D",
              "recommend-outside-d",
              "RECOMMEND-09",
              otherBrand.id,
              outsideCategory.id,
            ],
            [
              "Outside Other E",
              "recommend-outside-e",
              "RECOMMEND-10",
              otherBrand.id,
              outsideCategory.id,
            ],
            [
              "Outside Other F",
              "recommend-outside-f",
              "RECOMMEND-11",
              otherBrand.id,
              outsideCategory.id,
            ],
            [
              "Draft Eligible",
              "recommend-draft-eligible",
              "RECOMMEND-12",
              otherBrand.id,
              outsideCategory.id,
            ],
            [
              "Thirteenth Candidate",
              "recommend-thirteenth",
              "RECOMMEND-13",
              otherBrand.id,
              outsideCategory.id,
            ],
          ];
          const candidates = [];
          for (const [index, spec] of specs.entries()) {
            const [name, slug, sku, brandId, categoryId] = spec;
            candidates.push(
              await (index === 11 ? createDefaultDraft : createActiveProduct)({
                productService: context.productService,
                actorUserId: context.staffId,
                brandId,
                categoryId,
                imageStorage,
                name,
                slug,
                sku,
              })
            );
          }
          const similar =
            await context.recommendationService.getSimilarProducts(origin.id);
          assert.equal(similar.length, 6);
          assert.deepEqual(
            similar.slice(0, 4).map((item) => item.id),
            candidates.slice(0, 4).map((item) => item.id)
          );
          assert.ok(
            similar.some((item) => item.id === candidates[0].id),
            "zero-stock candidates remain eligible"
          );
          let current = await context.productService.getProduct(origin.id);
          const completeLook = await context.productService.replaceCompleteLook(
            origin.id,
            {
              version: current.version,
              relatedProductIds: candidates.slice(0, 12).map((item) => item.id),
            },
            context.adminId
          );
          current = await context.productService.getProduct(origin.id);
          assert.equal(current.version, completeLook.version);
          assert.deepEqual(
            current.completeLook.map((item) => item.id),
            candidates.slice(0, 12).map((item) => item.id)
          );
          assert.equal(current.completeLook[11].status, "draft");
          const storedOrder = await pool.query(
            `SELECT related_product_id,display_order
               FROM product_complete_look
              WHERE product_id=$1
              ORDER BY display_order`,
            [origin.id]
          );
          assert.deepEqual(
            storedOrder.rows.map((row) => ({
              id: row.related_product_id,
              displayOrder: row.display_order,
            })),
            candidates.slice(0, 12).map((item, displayOrder) => ({
              id: item.id,
              displayOrder,
            }))
          );
          assert.equal(
            (
              await pool.query(
                `SELECT count(*)::integer count
                   FROM product_complete_look
                  WHERE product_id=$1 AND related_product_id=$2`,
                [candidates[0].id, origin.id]
              )
            ).rows[0].count,
            0,
            "Complete the Look relationships remain directional"
          );
          const beforeMixedCaseDuplicate = {
            version: current.version,
            ids: current.completeLook.map((item) => item.id),
          };
          await assert.rejects(
            context.productService.replaceCompleteLook(
              origin.id,
              {
                version: current.version,
                relatedProductIds: [
                  candidates[0].id,
                  candidates[0].id.toUpperCase(),
                ],
              },
              context.staffId
            ),
            (error) => error.code === "CATALOG_VALIDATION_ERROR"
          );
          current = await context.productService.getProduct(origin.id);
          assert.equal(current.version, beforeMixedCaseDuplicate.version);
          assert.deepEqual(
            current.completeLook.map((item) => item.id),
            beforeMixedCaseDuplicate.ids,
            "mixed-case duplicate Complete the Look IDs fail before mutation"
          );
          await assert.rejects(
            context.productService.replaceCompleteLook(
              origin.id,
              {
                version: current.version,
                relatedProductIds: candidates.map((item) => item.id),
              },
              context.staffId
            ),
            (error) => error.code === "COMPLETE_LOOK_LIMIT"
          );
          await assert.rejects(
            context.productService.replaceCompleteLook(
              origin.id,
              { version: current.version, relatedProductIds: [origin.id] },
              context.staffId
            ),
            (error) => error.code === "COMPLETE_LOOK_SELF"
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `INSERT INTO product_complete_look
                  (product_id,related_product_id,display_order,created_by_user_id)
                 VALUES ($1,$2,12,$3)`,
                [origin.id, candidates[12].id, context.adminId]
              ),
            /order_check|twelve|check constraint/i
          );
          current = await context.productService.getProduct(origin.id);
          await context.productService.replaceCompleteLook(
            origin.id,
            {
              version: current.version,
              relatedProductIds: candidates.slice(0, 10).map((item) => item.id),
            },
            context.adminId
          );
          const completeLookProtection = await pool.query(
            `SELECT pg_get_functiondef(
               to_regprocedure('protect_complete_look()')
             ) definition`
          );
          assert.match(
            completeLookProtection.rows[0].definition,
            /pg_advisory_xact_lock/
          );
          assert.match(completeLookProtection.rows[0].definition, />= 12/);
          async function insertConcurrentCompleteLook(relatedId, displayOrder) {
            const client = await pool.connect();
            try {
              await client.query("BEGIN");
              await client.query(
                `INSERT INTO product_complete_look
                  (product_id,related_product_id,display_order,created_by_user_id)
                 VALUES ($1,$2,$3,$4)`,
                [origin.id, relatedId, displayOrder, context.adminId]
              );
              await client.query("COMMIT");
            } catch (error) {
              await client.query("ROLLBACK").catch(() => {});
              throw error;
            } finally {
              client.release();
            }
          }
          const concurrentCompleteLookOutcomes = await Promise.allSettled([
            insertConcurrentCompleteLook(candidates[10].id, 10),
            insertConcurrentCompleteLook(candidates[11].id, 11),
            insertConcurrentCompleteLook(candidates[12].id, 12),
          ]);
          assert.equal(
            concurrentCompleteLookOutcomes.filter(
              (outcome) => outcome.status === "fulfilled"
            ).length,
            2
          );
          assert.equal(
            concurrentCompleteLookOutcomes.filter(
              (outcome) => outcome.status === "rejected"
            ).length,
            1
          );
          assert.equal(
            (
              await pool.query(
                `SELECT count(*)::integer count
                   FROM product_complete_look
                  WHERE product_id=$1`,
                [origin.id]
              )
            ).rows[0].count,
            12,
            "concurrent relationship inserts stop at the twelve-target limit"
          );
          current = await context.productService.getProduct(origin.id);
          const archivedTarget = await context.productService.transitionProduct(
            candidates[0].id,
            "archive",
            candidates[0].version,
            context.adminId
          );
          await assert.rejects(
            context.productService.replaceCompleteLook(
              origin.id,
              {
                version: current.version,
                relatedProductIds: [archivedTarget.id],
              },
              context.staffId
            ),
            (error) => error.code === "INVALID_COMPLETE_LOOK"
          );
          const retainedArchivedSelection =
            await context.productService.getProduct(origin.id);
          assert.equal(
            retainedArchivedSelection.completeLook.find(
              (item) => item.id === archivedTarget.id
            )?.status,
            "archived",
            "an existing relationship remains visible after its target is Archived"
          );
          context.recommendationOrigin = retainedArchivedSelection;
          context.recommendationCandidates = candidates;
          context.recommendationCategoryId = exactCategory.id;
        }
      );

      await t.test(
        "supports product filters, pagination, summaries, archived defaults, and optimistic conflicts",
        async () => {
          const origin = await context.productService.getProduct(
            context.recommendationOrigin.id
          );
          for (const search of [
            "Recommendation Origin",
            origin.slug,
            origin.id,
            "RECOMMEND-ORIGIN",
          ]) {
            const result = await context.productService.listProducts({
              search,
            });
            assert.ok(
              result.products.some((product) => product.id === origin.id)
            );
          }
          const filtered = await context.productService.listProducts({
            status: "active",
            categoryId: context.recommendationCategoryId,
            brandId: origin.brandId,
            featured: "true",
            stockState: "sold_out",
            page: 1,
            pageSize: 2,
          });
          assert.deepEqual(
            filtered.products.map((product) => product.id),
            [origin.id]
          );
          const summary = filtered.products[0];
          assert.equal(summary.variantCount, 1);
          assert.equal(summary.imageCount, 1);
          assert.equal(summary.minimumPriceCents, 2000);
          assert.equal(summary.maximumPriceCents, 2000);
          assert.deepEqual(
            [
              summary.onHandQuantity,
              summary.reservedQuantity,
              summary.availableQuantity,
            ],
            [0, 0, 0]
          );
          const paged = await context.productService.listProducts({
            status: "all",
            page: 1,
            pageSize: 2,
          });
          assert.equal(paged.products.length, 2);
          assert.ok(paged.pagination.total > 2);
          assert.equal(
            paged.pagination.totalPages,
            Math.ceil(paged.pagination.total / 2)
          );
          const defaultList = await context.productService.listProducts();
          assert.ok(
            defaultList.products.every(
              (product) => product.status !== "archived"
            )
          );
          const archivedList = await context.productService.listProducts({
            status: "archived",
          });
          assert.ok(archivedList.products.length > 0);
          assert.ok(
            archivedList.products.every(
              (product) => product.status === "archived"
            )
          );
          await assert.rejects(
            context.productService.updateProduct(
              origin.id,
              productUpdate(origin, {
                name: "Stale update",
                version: origin.version - 1,
              }),
              context.staffId
            ),
            (error) => error.code === "PRODUCT_VERSION_CONFLICT"
          );
          await expectTransactionFailure(
            (client) =>
              client.query("DELETE FROM catalog_products WHERE id=$1", [
                origin.id,
              ]),
            /must be archived|archived, not deleted/i
          );
        }
      );

      await t.test(
        "serializes taxonomy, inventory-versus-variant, and image-versus-recommendation cross-operation concurrency",
        async () => {
          const categoryParent = await context.categoryService.createCategory(
            { name: "Concurrent Category Parent", displayOrder: 120 },
            context.adminId
          );
          const categoryA = await context.categoryService.createCategory(
            {
              name: "Concurrent Category A",
              parentId: categoryParent.id,
              displayOrder: 0,
            },
            context.adminId
          );
          const categoryB = await context.categoryService.createCategory(
            {
              name: "Concurrent Category B",
              parentId: categoryParent.id,
              displayOrder: 1,
            },
            context.staffId
          );
          const reorderUpdateOutcomes = await Promise.allSettled([
            context.categoryService.reorderCategories(
              {
                parentId: categoryParent.id,
                categories: [
                  { id: categoryB.id, version: categoryB.version },
                  { id: categoryA.id, version: categoryA.version },
                ],
              },
              context.staffId
            ),
            context.categoryService.updateCategory(
              categoryA.id,
              {
                name: "Concurrent Category A Updated",
                parentId: categoryParent.id,
                displayOrder: categoryA.displayOrder,
                version: categoryA.version,
              },
              context.adminId
            ),
          ]);
          assert.equal(
            reorderUpdateOutcomes.filter(
              (outcome) => outcome.status === "fulfilled"
            ).length,
            1
          );
          const reorderUpdateFailure = reorderUpdateOutcomes.find(
            (outcome) => outcome.status === "rejected"
          ).reason;
          assert.ok(
            [
              "CATEGORY_VERSION_CONFLICT",
              "CATEGORY_CONCURRENCY_CONFLICT",
            ].includes(reorderUpdateFailure.code)
          );

          const refreshedChildren = (
            await context.categoryService.listCategories()
          ).filter((category) => category.parentId === categoryParent.id);
          const refreshedA = refreshedChildren.find(
            (category) => category.id === categoryA.id
          );
          const reorderArchiveOutcomes = await Promise.allSettled([
            context.categoryService.reorderCategories(
              {
                parentId: categoryParent.id,
                categories: [...refreshedChildren]
                  .reverse()
                  .map((category) => ({
                    id: category.id,
                    version: category.version,
                  })),
              },
              context.adminId
            ),
            context.categoryService.setCategoryActive(
              refreshedA.id,
              false,
              { version: refreshedA.version },
              context.staffId
            ),
          ]);
          assert.equal(
            reorderArchiveOutcomes.filter(
              (outcome) => outcome.status === "fulfilled"
            ).length,
            1
          );
          const reorderArchiveFailure = reorderArchiveOutcomes.find(
            (outcome) => outcome.status === "rejected"
          ).reason;
          assert.ok(
            [
              "CATEGORY_VERSION_CONFLICT",
              "CATEGORY_CONCURRENCY_CONFLICT",
            ].includes(reorderArchiveFailure.code)
          );

          const activationCategory =
            await context.categoryService.createCategory(
              { name: "Concurrent Activation Category", displayOrder: 121 },
              context.adminId
            );
          let activationProduct = await createActiveProduct({
            productService: context.productService,
            actorUserId: context.adminId,
            brandId: context.apiBrand.id,
            categoryId: activationCategory.id,
            imageStorage,
            name: "Concurrent Taxonomy Activation",
            slug: "concurrent-taxonomy-activation",
            sku: "CONCURRENT-TAXONOMY-ACTIVATION",
          });
          activationProduct = await context.productService.transitionProduct(
            activationProduct.id,
            "archive",
            activationProduct.version,
            context.adminId
          );
          activationProduct = await context.productService.transitionProduct(
            activationProduct.id,
            "restore",
            activationProduct.version,
            context.staffId
          );
          const activationArchiveOutcomes = await Promise.allSettled([
            context.productService.transitionProduct(
              activationProduct.id,
              "activate",
              activationProduct.version,
              context.adminId
            ),
            context.categoryService.setCategoryActive(
              activationCategory.id,
              false,
              { version: activationCategory.version },
              context.staffId
            ),
          ]);
          assert.equal(
            activationArchiveOutcomes.filter(
              (outcome) => outcome.status === "fulfilled"
            ).length,
            1
          );
          const activationProductAfter =
            await context.productService.getProduct(activationProduct.id);
          const activationCategoryAfter = (
            await context.categoryService.listCategories()
          ).find((category) => category.id === activationCategory.id);
          assert.equal(
            activationProductAfter.status === "active" &&
              activationProductAfter.categoryId === activationCategory.id &&
              !activationCategoryAfter.isActive,
            false
          );

          const referenceBrand = await context.brandService.createBrand(
            {
              name: "Concurrent Reference Brand",
            },
            context.adminId
          );
          const referenceProduct = await createActiveProduct({
            productService: context.productService,
            actorUserId: context.staffId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            imageStorage,
            name: "Concurrent Taxonomy Reference",
            slug: "concurrent-taxonomy-reference",
            sku: "CONCURRENT-TAXONOMY-REFERENCE",
          });
          const referenceArchiveOutcomes = await Promise.allSettled([
            context.productService.updateProduct(
              referenceProduct.id,
              productUpdate(referenceProduct, { brandId: referenceBrand.id }),
              context.staffId
            ),
            context.brandService.setBrandActive(
              referenceBrand.id,
              false,
              { version: referenceBrand.version },
              context.adminId
            ),
          ]);
          assert.equal(
            referenceArchiveOutcomes.filter(
              (outcome) => outcome.status === "fulfilled"
            ).length,
            1
          );
          const referenceProductAfter = await context.productService.getProduct(
            referenceProduct.id
          );
          const referenceBrandAfter = (
            await context.brandService.listBrands({
              search: "Concurrent Reference Brand",
            })
          ).find((brand) => brand.id === referenceBrand.id);
          assert.equal(
            referenceProductAfter.status === "active" &&
              referenceProductAfter.brandId === referenceBrand.id &&
              !referenceBrandAfter.isActive,
            false
          );

          let inventoryProduct = await createDefaultDraft({
            productService: context.productService,
            actorUserId: context.adminId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            name: "Concurrent Inventory Variant",
            slug: "concurrent-inventory-variant",
            sku: "CONCURRENT-INVENTORY",
          });
          const inventoryVariant = inventoryProduct.variants[0];
          const inventoryVariantOutcomes = await Promise.allSettled([
            context.inventoryService.adjustInventory(
              inventoryVariant.id,
              {
                requestId: createId(),
                quantityChange: 2,
                reason: "new_stock_received",
              },
              context.staffId
            ),
            context.productService.updateVariant(
              inventoryProduct.id,
              inventoryVariant.id,
              {
                version: inventoryVariant.version,
                productVersion: inventoryProduct.version,
                sku: inventoryVariant.sku,
                regularPriceCents: 2600,
                salePriceCents: 2000,
                lowStockThreshold: inventoryVariant.lowStockThreshold,
                isDefault: true,
                optionValueIds: [],
              },
              context.adminId
            ),
          ]);
          assert.ok(
            inventoryVariantOutcomes.every(
              (outcome) => outcome.status === "fulfilled"
            ),
            "consistent product/variant lock ordering avoids deadlock and serialization leakage"
          );
          inventoryProduct = await context.productService.getProduct(
            inventoryProduct.id
          );
          assert.equal(inventoryProduct.variants[0].regularPriceCents, 2600);
          assert.equal(inventoryProduct.variants[0].onHandQuantity, 2);

          const imageProduct = await createDefaultDraft({
            productService: context.productService,
            actorUserId: context.staffId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            name: "Concurrent Image Recommendation",
            slug: "concurrent-image-recommendation",
            sku: "CONCURRENT-IMAGE",
          });
          await insertImage({
            productId: imageProduct.id,
            actorUserId: context.staffId,
            imageStorage,
            displayOrder: 0,
          });
          await insertImage({
            productId: imageProduct.id,
            actorUserId: context.staffId,
            imageStorage,
            displayOrder: 1,
          });
          const withImages = await context.productService.getProduct(
            imageProduct.id
          );
          const imageRecommendationOutcomes = await Promise.allSettled([
            context.imageService.reorderImages(
              withImages.id,
              withImages.images.map((image) => image.id).reverse(),
              withImages.version,
              context.adminId
            ),
            context.productService.replaceCompleteLook(
              withImages.id,
              {
                version: withImages.version,
                relatedProductIds: [context.recommendationOrigin.id],
              },
              context.staffId
            ),
          ]);
          assert.equal(
            imageRecommendationOutcomes.filter(
              (outcome) => outcome.status === "fulfilled"
            ).length,
            1
          );
          assert.equal(
            imageRecommendationOutcomes.find(
              (outcome) => outcome.status === "rejected"
            ).reason.code,
            "PRODUCT_VERSION_CONFLICT"
          );
        }
      );

      await t.test(
        "serializes inventory, enforces UUID idempotency, snapshots, source references, status, SKU history, filters, and cursor history",
        async () => {
          assert.ok(
            context.inventoryProductId,
            "Expected the shared inventory product fixture"
          );
          assert.ok(
            context.inventoryVariantId,
            "Expected the shared inventory variant fixture"
          );
          let product = await context.productService.getProduct(
            context.inventoryProductId
          );
          let variant = product.variants.find(
            (item) => item.id === context.inventoryVariantId
          );
          const requestOne = createId();
          const requestTwo = createId();
          const concurrent = await Promise.all([
            context.inventoryService.adjustInventory(
              variant.id,
              {
                requestId: requestOne,
                quantityChange: 5,
                reason: "new_stock_received",
              },
              context.adminId
            ),
            context.inventoryService.adjustInventory(
              variant.id,
              {
                requestId: requestTwo,
                quantityChange: 3,
                reason: "inventory_correction",
                note: "Synthetic concurrent correction",
              },
              context.staffId
            ),
          ]);
          assert.ok(concurrent.every((result) => result.replayed === false));
          let level = await pool.query(
            "SELECT * FROM inventory_levels WHERE variant_id=$1",
            [variant.id]
          );
          assert.deepEqual(
            [
              level.rows[0].on_hand_quantity,
              level.rows[0].reserved_quantity,
              level.rows[0].available_quantity,
            ],
            [8, 0, 8]
          );
          assert.ok(level.rows[0].updated_by_user_id);
          const replay = await context.inventoryService.adjustInventory(
            variant.id,
            {
              requestId: requestOne.toUpperCase(),
              quantityChange: 5,
              reason: "new_stock_received",
            },
            context.adminId
          );
          assert.equal(replay.replayed, true);
          await assert.rejects(
            context.inventoryService.adjustInventory(
              variant.id,
              {
                requestId: requestOne,
                quantityChange: 6,
                reason: "new_stock_received",
              },
              context.adminId
            ),
            (error) => error.code === "INVENTORY_IDEMPOTENCY_CONFLICT"
          );
          const sameRequest = createId();
          const sameRequestOutcomes = await Promise.all([
            context.inventoryService.adjustInventory(
              variant.id,
              {
                requestId: sameRequest,
                quantityChange: 1,
                reason: "inventory_correction",
              },
              context.staffId
            ),
            context.inventoryService.adjustInventory(
              variant.id,
              {
                requestId: sameRequest,
                quantityChange: 1,
                reason: "inventory_correction",
              },
              context.staffId
            ),
          ]);
          assert.deepEqual(
            sameRequestOutcomes.map((result) => result.replayed).sort(),
            [false, true]
          );
          assert.equal(
            Number(
              (
                await pool.query(
                  "SELECT count(*) FROM inventory_history WHERE request_id=$1",
                  [sameRequest]
                )
              ).rows[0].count
            ),
            1
          );
          const movements = await pool.query(
            `SELECT * FROM inventory_history
              WHERE request_id=ANY($1::uuid[]) ORDER BY on_hand_before`,
            [[requestOne, requestTwo, sameRequest]]
          );
          assert.equal(movements.rowCount, 3);
          assert.equal(movements.rows[0].on_hand_before, 0);
          assert.equal(movements.rows.at(-1).on_hand_after, 9);
          for (const movement of movements.rows) {
            assert.equal(
              movement.on_hand_before + movement.on_hand_change,
              movement.on_hand_after
            );
            assert.equal(
              movement.available_before,
              movement.on_hand_before - movement.reserved_before
            );
            assert.equal(
              movement.available_after,
              movement.on_hand_after - movement.reserved_after
            );
            assert.equal(movement.source, "manual_adjustment");
            assert.equal(
              movement.source_reference_type,
              "inventory_adjustment"
            );
            assert.equal(movement.source_reference_id, movement.request_id);
            assert.ok(
              [context.adminId, context.staffId].includes(
                movement.actor_user_id
              )
            );
          }
          await assert.rejects(
            context.inventoryService.adjustInventory(
              variant.id,
              {
                requestId: createId(),
                quantityChange: 1,
                reason: "other",
              },
              context.staffId
            ),
            (error) => error.code === "CATALOG_VALIDATION_ERROR"
          );

          const reservationHistoryId = createId();
          const reservationRequestId = createId();
          const reservationClient = await pool.connect();
          try {
            await reservationClient.query("BEGIN");
            await reservationClient.query(
              `INSERT INTO inventory_history
                (id,request_id,variant_id,on_hand_before,on_hand_change,on_hand_after,
                 reserved_before,reserved_change,reserved_after,available_before,
                 available_after,source,source_reference_type,source_reference_id)
               VALUES ($1,$2,$3,9,0,9,0,2,2,9,7,'reservation','order',$4)`,
              [
                reservationHistoryId,
                reservationRequestId,
                variant.id,
                createId(),
              ]
            );
            await reservationClient.query(
              `UPDATE inventory_levels
                  SET reserved_quantity=2,last_history_id=$2,version=version+1,
                      updated_at=now(),updated_by_user_id=$3
                WHERE variant_id=$1`,
              [variant.id, reservationHistoryId, context.adminId]
            );
            await reservationClient.query("COMMIT");
          } catch (error) {
            await reservationClient.query("ROLLBACK");
            throw error;
          } finally {
            reservationClient.release();
          }
          await assert.rejects(
            context.inventoryService.adjustInventory(
              variant.id,
              {
                requestId: createId(),
                quantityChange: -8,
                reason: "inventory_correction",
              },
              context.staffId
            ),
            (error) => error.code === "INSUFFICIENT_UNRESERVED_STOCK"
          );
          const thirdRequest = createId();
          await context.inventoryService.adjustInventory(
            variant.id,
            {
              requestId: thirdRequest,
              quantityChange: -3,
              reason: "damaged_item",
              note: "Synthetic damaged stock",
            },
            context.staffId
          );
          level = await pool.query(
            "SELECT * FROM inventory_levels WHERE variant_id=$1",
            [variant.id]
          );
          assert.deepEqual(
            [
              level.rows[0].on_hand_quantity,
              level.rows[0].reserved_quantity,
              level.rows[0].available_quantity,
            ],
            [6, 2, 4]
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                "UPDATE inventory_levels SET reserved_quantity=on_hand_quantity+1 WHERE variant_id=$1",
                [variant.id]
              ),
            /matching history|quantities_check|check constraint/i
          );

          product = await context.productService.getProduct(product.id);
          variant = product.variants.find((item) => item.id === variant.id);
          const historicalSku = variant.sku;
          const skuUpdate = await context.productService.updateVariant(
            product.id,
            variant.id,
            {
              version: variant.version,
              productVersion: product.version,
              sku: "CHANGED-AFTER-HISTORY",
              regularPriceCents: variant.regularPriceCents,
              salePriceCents: variant.salePriceCents,
              lowStockThreshold: variant.lowStockThreshold,
              isDefault: variant.isDefault,
              galleryImageId: variant.galleryImageId,
              optionValueIds: variant.optionValueIds,
            },
            context.adminId
          );
          product.version = skuUpdate.productVersion;
          variant = skuUpdate.variant;
          const retainedSkuSnapshots = await pool.query(
            `SELECT DISTINCT sku_snapshot FROM inventory_history
              WHERE variant_id_snapshot=$1`,
            [variant.id]
          );
          assert.deepEqual(
            retainedSkuSnapshots.rows.map((row) => row.sku_snapshot),
            [historicalSku]
          );

          for (const source of [
            "reservation",
            "reservation_release",
            "dispatch",
            "failed_delivery_return",
            "refund_return",
          ]) {
            await pool.query(
              `INSERT INTO inventory_history
                (id,request_id,variant_id,on_hand_before,on_hand_change,
                 on_hand_after,reserved_before,reserved_change,reserved_after,
                 available_before,available_after,source,reason,
                 source_reference_type,source_reference_id)
               VALUES ($1,$2,$3,10,-1,9,0,0,0,10,9,$4,NULL,'order',$5)`,
              [createId(), createId(), variant.id, source, createId()]
            );
          }
          const acceptedSources = await pool.query(
            `SELECT DISTINCT source FROM inventory_history
              WHERE variant_id=$1 ORDER BY source`,
            [variant.id]
          );
          assert.deepEqual(
            acceptedSources.rows.map((row) => row.source),
            [
              "dispatch",
              "failed_delivery_return",
              "manual_adjustment",
              "refund_return",
              "reservation",
              "reservation_release",
            ]
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `INSERT INTO inventory_history
                  (id,request_id,variant_id,on_hand_before,on_hand_change,
                   on_hand_after,reserved_before,reserved_change,reserved_after,
                   available_before,available_after,source,source_reference_type)
                 VALUES ($1,$2,$3,6,1,7,1,0,1,5,6,'reservation','order')`,
                [createId(), createId(), variant.id]
              ),
            /reference_check|check constraint/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `INSERT INTO inventory_history
                  (id,request_id,variant_id,on_hand_before,on_hand_change,
                   on_hand_after,reserved_before,reserved_change,reserved_after,
                   available_before,available_after,source)
                 VALUES ($1,$2,$3,6,1,7,1,0,1,5,6,'unknown_source')`,
                [createId(), createId(), variant.id]
              ),
            /source_check|check constraint/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                `INSERT INTO inventory_history
                  (id,request_id,variant_id,on_hand_before,on_hand_change,
                   on_hand_after,reserved_before,reserved_change,reserved_after,
                   available_before,available_after,source,reason)
                 VALUES ($1,$2,$3,6,1,7,1,0,1,5,6,
                         'manual_adjustment','new_stock_received')`,
                [createId(), createId(), variant.id]
              ),
            /actor_check|check constraint/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query(
                "UPDATE inventory_history SET note='mutated' WHERE id=$1",
                [movements.rows[0].id]
              ),
            /immutable/i
          );
          await expectTransactionFailure(
            (client) =>
              client.query("DELETE FROM inventory_history WHERE id=$1", [
                movements.rows[0].id,
              ]),
            /immutable/i
          );

          const firstPage = await context.inventoryService.listHistory(
            variant.id,
            {
              pageSize: 2,
            }
          );
          assert.equal(firstPage.history.length, 2);
          assert.ok(firstPage.nextCursor);
          const secondPage = await context.inventoryService.listHistory(
            variant.id,
            {
              pageSize: 2,
              cursor: firstPage.nextCursor,
            }
          );
          assert.ok(secondPage.history.length >= 1);
          assert.equal(
            new Set([
              ...firstPage.history.map((entry) => entry.id),
              ...secondPage.history.map((entry) => entry.id),
            ]).size,
            firstPage.history.length + secondPage.history.length
          );
          await assert.rejects(
            context.inventoryService.listHistory(variant.id, {
              cursor: "not-a-valid-cursor",
            }),
            (error) => error.code === "CATALOG_VALIDATION_ERROR"
          );
          const lowStock = await context.inventoryService.listInventory({
            search: variant.sku,
            stockState: "low_stock",
            page: 1,
            pageSize: 1,
          });
          assert.equal(lowStock.inventory.length, 1);
          assert.equal(lowStock.inventory[0].availableQuantity, 4);
          assert.equal(lowStock.inventory[0].isLowStock, true);
          assert.equal(lowStock.pagination.total, 1);
          assert.ok(
            (
              await context.productService.listProducts({
                search: variant.sku,
                stockState: "low_stock",
              })
            ).products.some((item) => item.id === product.id)
          );

          const inactiveProduct = await createDefaultDraft({
            productService: context.productService,
            actorUserId: context.staffId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            name: "Inactive Inventory Product",
            slug: "inactive-inventory-product",
            sku: "INACTIVE-INVENTORY",
          });
          const inactiveVariant = inactiveProduct.variants[0];
          await context.productService.setVariantActive(
            inactiveProduct.id,
            inactiveVariant.id,
            false,
            {
              version: inactiveVariant.version,
              productVersion: inactiveProduct.version,
            },
            context.staffId
          );
          await assert.rejects(
            context.inventoryService.adjustInventory(
              inactiveVariant.id,
              {
                requestId: createId(),
                quantityChange: 1,
                reason: "new_stock_received",
              },
              context.staffId
            ),
            (error) => error.code === "VARIANT_ARCHIVED"
          );
          assert.equal(
            (
              await context.inventoryService.listInventory({
                search: inactiveVariant.id,
              })
            ).inventory.length,
            0
          );
          const archivedVariant = (
            await context.productService.getProduct(context.archivedProduct.id)
          ).variants[0];
          await assert.rejects(
            context.inventoryService.adjustInventory(
              archivedVariant.id,
              {
                requestId: createId(),
                quantityChange: 1,
                reason: "new_stock_received",
              },
              context.adminId
            ),
            (error) => error.code === "PRODUCT_ARCHIVED"
          );
          assert.equal(
            (
              await context.inventoryService.listInventory({
                search: archivedVariant.id,
              })
            ).inventory.length,
            0
          );

          for (const session of [context.adminSession, context.staffSession]) {
            const response = await fetch(
              `${context.apiUrl}/api/admin/inventory/${variant.id}/adjustments`,
              {
                method: "POST",
                headers: mutationHeaders(session),
                body: JSON.stringify({
                  requestId: createId(),
                  quantityChange: 1,
                  reason: "inventory_correction",
                }),
              }
            );
            assert.equal(response.status, 200);
          }
          assert.equal(
            (
              await context.inventoryService.listInventory({
                search: variant.sku,
                stockState: "in_stock",
              })
            ).inventory[0].availableQuantity,
            6
          );
          assert.ok(
            (
              await context.productService.listProducts({
                search: variant.sku,
                stockState: "in_stock",
              })
            ).products.some((item) => item.id === product.id)
          );
          const inventoryApi = await fetch(
            `${context.apiUrl}/api/admin/inventory?search=${encodeURIComponent(variant.sku)}&page=1&pageSize=1`,
            { headers: { Cookie: context.staffSession.cookie } }
          );
          assert.equal(inventoryApi.status, 200);
          const inventoryBody = await inventoryApi.json();
          assert.ok(Array.isArray(inventoryBody.inventory));
          assert.ok(inventoryBody.pagination);
          assert.equal(inventoryBody.inventory.length, 1);
          const apiInventoryRow = inventoryBody.inventory[0];
          const apiSourceVersions = (
            await pool.query(
              `SELECT level.version inventory_version,
                      variant.version variant_version,
                      product.version product_version
                 FROM inventory_levels level
                 JOIN product_variants variant ON variant.id=level.variant_id
                 JOIN catalog_products product ON product.id=variant.product_id
                WHERE level.variant_id=$1`,
              [variant.id]
            )
          ).rows[0];
          assert.equal(
            apiInventoryRow.inventoryVersion,
            apiSourceVersions.inventory_version
          );
          assert.equal(
            apiInventoryRow.variantVersion,
            apiSourceVersions.variant_version
          );
          assert.equal(
            apiInventoryRow.productVersion,
            apiSourceVersions.product_version
          );
          assert.equal(Object.hasOwn(apiInventoryRow, "version"), false);
        }
      );

      await t.test(
        "enforces every manual adjustment reason direction without restricting non-manual sources",
        async () => {
          const product = await createDefaultDraft({
            productService: context.productService,
            actorUserId: context.adminId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            name: "Adjustment Direction Product",
            slug: "adjustment-direction-product",
            sku: "ADJUSTMENT-DIRECTION",
          });
          const variant = product.variants[0];
          const validServiceCases = [
            ["new_stock_received", 20, null],
            ["damaged_item", -1, null],
            ["lost_item", -1, null],
            ["inventory_correction", 1, null],
            ["inventory_correction", -1, null],
            ["other", 1, "Synthetic counted addition"],
            ["other", -1, "Synthetic counted removal"],
          ];
          const persistedRequests = [];
          for (const [reason, quantityChange, note] of validServiceCases) {
            const requestId = createId();
            persistedRequests.push({ requestId, reason, quantityChange, note });
            const result = await context.inventoryService.adjustInventory(
              variant.id,
              { requestId, reason, quantityChange, note },
              context.staffId
            );
            assert.equal(result.replayed, false);
          }
          const persisted = await pool.query(
            `SELECT request_id,reason,note,on_hand_change,reserved_change
               FROM inventory_history WHERE request_id=ANY($1::uuid[])`,
            [persistedRequests.map(({ requestId }) => requestId)]
          );
          assert.equal(persisted.rowCount, validServiceCases.length);
          const persistedByRequest = new Map(
            persisted.rows.map((row) => [row.request_id, row])
          );
          for (const expected of persistedRequests) {
            const row = persistedByRequest.get(expected.requestId);
            assert.equal(row.reason, expected.reason);
            assert.equal(row.note, expected.note);
            assert.equal(row.on_hand_change, expected.quantityChange);
            assert.equal(row.reserved_change, 0);
          }

          const beforeInvalid = (
            await pool.query(
              `SELECT level.on_hand_quantity,level.reserved_quantity,
                      level.available_quantity,level.version,level.last_history_id,
                      (SELECT count(*)::integer FROM inventory_history
                        WHERE variant_id=$1) history_count,
                      (SELECT count(*)::integer FROM audit_events
                        WHERE action='inventory.adjusted' AND target_id=$1::text) audit_count
                 FROM inventory_levels level WHERE level.variant_id=$1`,
              [variant.id]
            )
          ).rows[0];
          const invalidServiceCases = [
            ["new_stock_received", -1, null],
            ["damaged_item", 1, null],
            ["lost_item", 1, null],
            ["new_stock_received", 0, null],
            ["damaged_item", 0, null],
            ["lost_item", 0, null],
            ["inventory_correction", 0, null],
            ["other", 0, "Synthetic zero movement"],
            ["other", 1, null],
            ["other", -1, "   "],
            ["unknown_reason", 1, null],
          ];
          for (const [reason, quantityChange, note] of invalidServiceCases) {
            await assert.rejects(
              context.inventoryService.adjustInventory(
                variant.id,
                { requestId: createId(), reason, quantityChange, note },
                context.adminId
              ),
              (error) =>
                error.status === 422 &&
                error.code === "CATALOG_VALIDATION_ERROR"
            );
          }
          const afterInvalid = (
            await pool.query(
              `SELECT level.on_hand_quantity,level.reserved_quantity,
                      level.available_quantity,level.version,level.last_history_id,
                      (SELECT count(*)::integer FROM inventory_history
                        WHERE variant_id=$1) history_count,
                      (SELECT count(*)::integer FROM audit_events
                        WHERE action='inventory.adjusted' AND target_id=$1::text) audit_count
                 FROM inventory_levels level WHERE level.variant_id=$1`,
              [variant.id]
            )
          ).rows[0];
          assert.deepEqual(afterInvalid, beforeInvalid);

          const insertDirectHistory = (
            client,
            { reason, onHandChange, reservedChange = 0, note = null }
          ) => {
            const onHandBefore = 10;
            const reservedBefore = 0;
            const onHandAfter = onHandBefore + onHandChange;
            const reservedAfter = reservedBefore + reservedChange;
            const requestId = createId();
            return client.query(
              `INSERT INTO inventory_history
                (id,request_id,variant_id,on_hand_before,on_hand_change,on_hand_after,
                 reserved_before,reserved_change,reserved_after,available_before,
                 available_after,source,reason,note,source_reference_type,
                 source_reference_id,actor_user_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
                       'manual_adjustment',$12,$13,'inventory_adjustment',
                       $2::uuid::text,$14)`,
              [
                createId(),
                requestId,
                variant.id,
                onHandBefore,
                onHandChange,
                onHandAfter,
                reservedBefore,
                reservedChange,
                reservedAfter,
                onHandBefore - reservedBefore,
                onHandAfter - reservedAfter,
                reason,
                note,
                context.adminId,
              ]
            );
          };
          for (const [reason, onHandChange, note] of [
            ["new_stock_received", 1, null],
            ["damaged_item", -1, null],
            ["lost_item", -1, null],
            ["inventory_correction", 1, null],
            ["inventory_correction", -1, null],
            ["other", 1, "Synthetic direct addition"],
            ["other", -1, "Synthetic direct removal"],
          ]) {
            await insertDirectHistory(pool, { reason, onHandChange, note });
          }
          const beforeDirectFailures = Number(
            (
              await pool.query(
                "SELECT count(*) FROM inventory_history WHERE variant_id=$1",
                [variant.id]
              )
            ).rows[0].count
          );
          const invalidDirectCases = [
            { reason: "new_stock_received", onHandChange: -1 },
            { reason: "damaged_item", onHandChange: 1 },
            { reason: "lost_item", onHandChange: 1 },
            {
              reason: "new_stock_received",
              onHandChange: 0,
              reservedChange: 1,
            },
            {
              reason: "damaged_item",
              onHandChange: 0,
              reservedChange: 1,
            },
            {
              reason: "lost_item",
              onHandChange: 0,
              reservedChange: 1,
            },
            {
              reason: "inventory_correction",
              onHandChange: 0,
              reservedChange: 1,
            },
            {
              reason: "other",
              onHandChange: 0,
              reservedChange: 1,
              note: "Synthetic reserved-only movement",
            },
          ];
          for (const invalid of invalidDirectCases) {
            await expectTransactionFailure(
              (client) => insertDirectHistory(client, invalid),
              /inventory_history_manual_direction_check|check constraint/i
            );
          }
          assert.equal(
            Number(
              (
                await pool.query(
                  "SELECT count(*) FROM inventory_history WHERE variant_id=$1",
                  [variant.id]
                )
              ).rows[0].count
            ),
            beforeDirectFailures
          );

          await pool.query(
            `INSERT INTO inventory_history
              (id,request_id,variant_id,on_hand_before,on_hand_change,on_hand_after,
               reserved_before,reserved_change,reserved_after,available_before,
               available_after,source,reason,source_reference_type,
               source_reference_id)
             VALUES ($1,$2,$3,10,0,10,0,1,1,10,9,
                     'reservation',NULL,'order',$4)`,
            [createId(), createId(), variant.id, createId()]
          );
        }
      );

      await t.test(
        "updates editable thresholds without quantity history and enforces inventory linkage",
        async () => {
          assert.ok(
            context.inventoryProductId,
            "Expected the shared inventory product fixture"
          );
          assert.ok(
            context.inventoryVariantId,
            "Expected the shared inventory variant fixture"
          );
          let product = await context.productService.getProduct(
            context.inventoryProductId
          );
          let variant = product.variants.find(
            (item) => item.id === context.inventoryVariantId
          );
          const beforeLevel = (
            await pool.query(
              "SELECT * FROM inventory_levels WHERE variant_id=$1",
              [variant.id]
            )
          ).rows[0];
          const beforeHistoryCount = Number(
            (
              await pool.query(
                "SELECT count(*) FROM inventory_history WHERE variant_id=$1",
                [variant.id]
              )
            ).rows[0].count
          );

          for (const [session, threshold] of [
            [context.adminSession, 0],
            [context.staffSession, 5],
            [context.adminSession, 2_147_483_647],
            [context.staffSession, null],
          ]) {
            product = await context.productService.getProduct(product.id);
            variant = product.variants.find((item) => item.id === variant.id);
            const response = await fetch(
              `${context.apiUrl}/api/admin/inventory/${variant.id}/low-stock-threshold`,
              {
                method: "PUT",
                headers: mutationHeaders(session),
                body: JSON.stringify({
                  lowStockThreshold: threshold,
                  version: variant.version,
                  productVersion: product.version,
                }),
              }
            );
            assert.equal(response.status, 200);
            const body = await response.json();
            assert.equal(body.changed, true);
            assert.equal(body.lowStockThreshold, threshold);
            assert.equal(body.effectiveLowStockThreshold, threshold ?? 5);
            assert.equal(body.onHandQuantity, beforeLevel.on_hand_quantity);
            assert.equal(body.reservedQuantity, beforeLevel.reserved_quantity);
            assert.equal(
              body.availableQuantity,
              beforeLevel.available_quantity
            );
            const listed = await context.inventoryService.listInventory({
              search: variant.sku,
              page: 1,
              pageSize: 1,
            });
            assert.equal(listed.inventory.length, 1);
            const listRow = listed.inventory[0];
            const sourceVersions = (
              await pool.query(
                `SELECT level.version inventory_version,
                        variant.version variant_version,
                        product.version product_version,
                        variant.low_stock_threshold
                   FROM inventory_levels level
                   JOIN product_variants variant ON variant.id=level.variant_id
                   JOIN catalog_products product ON product.id=variant.product_id
                  WHERE level.variant_id=$1`,
                [variant.id]
              )
            ).rows[0];
            assert.equal(
              listRow.inventoryVersion,
              sourceVersions.inventory_version
            );
            assert.equal(
              listRow.variantVersion,
              sourceVersions.variant_version
            );
            assert.equal(
              listRow.productVersion,
              sourceVersions.product_version
            );
            assert.equal(
              listRow.lowStockThreshold,
              sourceVersions.low_stock_threshold
            );
            assert.equal(listRow.lowStockThreshold, threshold);
            assert.equal(listRow.effectiveLowStockThreshold, threshold ?? 5);
            assert.equal(Object.hasOwn(listRow, "version"), false);
            assert.deepEqual(
              {
                onHand: listRow.onHandQuantity,
                reserved: listRow.reservedQuantity,
                available: listRow.availableQuantity,
              },
              {
                onHand: beforeLevel.on_hand_quantity,
                reserved: beforeLevel.reserved_quantity,
                available: beforeLevel.available_quantity,
              }
            );
          }

          product = await context.productService.getProduct(product.id);
          variant = product.variants.find((item) => item.id === variant.id);
          const noOp = await context.inventoryService.updateLowStockThreshold(
            variant.id,
            {
              lowStockThreshold: null,
              version: variant.version,
              productVersion: product.version,
            },
            context.adminId
          );
          assert.equal(noOp.changed, false);
          assert.equal(noOp.lowStockThreshold, null);
          assert.equal(noOp.effectiveLowStockThreshold, 5);
          const afterNoOpProduct = await context.productService.getProduct(
            product.id
          );
          assert.equal(afterNoOpProduct.version, product.version);
          assert.equal(
            afterNoOpProduct.variants.find((item) => item.id === variant.id)
              .version,
            variant.version
          );

          const afterLevel = (
            await pool.query(
              "SELECT * FROM inventory_levels WHERE variant_id=$1",
              [variant.id]
            )
          ).rows[0];
          assert.deepEqual(
            {
              onHand: afterLevel.on_hand_quantity,
              reserved: afterLevel.reserved_quantity,
              available: afterLevel.available_quantity,
              version: afterLevel.version,
              lastHistoryId: afterLevel.last_history_id,
            },
            {
              onHand: beforeLevel.on_hand_quantity,
              reserved: beforeLevel.reserved_quantity,
              available: beforeLevel.available_quantity,
              version: beforeLevel.version,
              lastHistoryId: beforeLevel.last_history_id,
            }
          );
          assert.equal(
            Number(
              (
                await pool.query(
                  "SELECT count(*) FROM inventory_history WHERE variant_id=$1",
                  [variant.id]
                )
              ).rows[0].count
            ),
            beforeHistoryCount
          );
          const thresholdAudits = await pool.query(
            `SELECT actor_user_id,metadata FROM audit_events
              WHERE action='inventory.low_stock_threshold_updated'
                AND target_id=$1 ORDER BY occurred_at`,
            [variant.id]
          );
          assert.equal(thresholdAudits.rowCount, 4);
          assert.ok(
            thresholdAudits.rows.some(
              (row) => row.actor_user_id === context.adminId
            )
          );
          assert.ok(
            thresholdAudits.rows.some(
              (row) => row.actor_user_id === context.staffId
            )
          );
          assert.deepEqual(thresholdAudits.rows.at(-1).metadata, {
            previousLowStockThreshold: 2147483647,
            newLowStockThreshold: null,
            previousEffectiveLowStockThreshold: 2147483647,
            newEffectiveLowStockThreshold: 5,
          });

          for (const input of [
            { version: variant.version, productVersion: product.version },
            {
              lowStockThreshold: -1,
              version: variant.version,
              productVersion: product.version,
            },
            {
              lowStockThreshold: 1.5,
              version: variant.version,
              productVersion: product.version,
            },
            {
              lowStockThreshold: "5",
              version: variant.version,
              productVersion: product.version,
            },
            {
              lowStockThreshold: 2_147_483_648,
              version: variant.version,
              productVersion: product.version,
            },
          ]) {
            const response = await fetch(
              `${context.apiUrl}/api/admin/inventory/${variant.id}/low-stock-threshold`,
              {
                method: "PUT",
                headers: mutationHeaders(context.staffSession),
                body: JSON.stringify(input),
              }
            );
            assert.equal(response.status, 422);
          }
          for (const request of [
            {
              headers: {
                "Content-Type": "application/json",
                Origin: CLIENT_URL,
              },
            },
            {
              headers: {
                Cookie: context.staffSession.cookie,
                "Content-Type": "application/json",
                Origin: CLIENT_URL,
              },
            },
            {
              headers: mutationHeaders(
                context.staffSession,
                "https://untrusted.example.test"
              ),
            },
          ]) {
            const response = await fetch(
              `${context.apiUrl}/api/admin/inventory/${variant.id}/low-stock-threshold`,
              {
                method: "PUT",
                ...request,
                body: JSON.stringify({
                  lowStockThreshold: 5,
                  version: variant.version,
                  productVersion: product.version,
                }),
              }
            );
            assert.ok([401, 403].includes(response.status));
          }
          await assert.rejects(
            context.inventoryService.updateLowStockThreshold(
              variant.id,
              {
                lowStockThreshold: 5,
                version: variant.version,
                productVersion: product.version - 1,
              },
              context.staffId
            ),
            (error) => error.code === "PRODUCT_VERSION_CONFLICT"
          );
          await assert.rejects(
            context.inventoryService.updateLowStockThreshold(
              variant.id,
              {
                lowStockThreshold: 5,
                version: variant.version - 1,
                productVersion: product.version,
              },
              context.staffId
            ),
            (error) => error.code === "VARIANT_VERSION_CONFLICT"
          );
          const archivedProduct = await context.productService.getProduct(
            context.archivedProduct.id
          );
          const archivedVariant = archivedProduct.variants[0];
          await assert.rejects(
            context.inventoryService.updateLowStockThreshold(
              archivedVariant.id,
              {
                lowStockThreshold: 5,
                version: archivedVariant.version,
                productVersion: archivedProduct.version,
              },
              context.adminId
            ),
            (error) => error.code === "PRODUCT_ARCHIVED"
          );
          let inactiveProduct = await createDefaultDraft({
            productService: context.productService,
            actorUserId: context.staffId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            name: "Threshold Inactive Variant",
            slug: "threshold-inactive-variant",
            sku: "THRESHOLD-INACTIVE",
          });
          let inactiveVariant = inactiveProduct.variants[0];
          await context.productService.setVariantActive(
            inactiveProduct.id,
            inactiveVariant.id,
            false,
            {
              version: inactiveVariant.version,
              productVersion: inactiveProduct.version,
            },
            context.staffId
          );
          inactiveProduct = await context.productService.getProduct(
            inactiveProduct.id
          );
          inactiveVariant = inactiveProduct.variants[0];
          await assert.rejects(
            context.inventoryService.updateLowStockThreshold(
              inactiveVariant.id,
              {
                lowStockThreshold: 5,
                version: inactiveVariant.version,
                productVersion: inactiveProduct.version,
              },
              context.staffId
            ),
            (error) => error.code === "VARIANT_ARCHIVED"
          );

          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE inventory_levels
                    SET on_hand_quantity=on_hand_quantity+1,
                        version=version+1,updated_at=now(),updated_by_user_id=$2
                  WHERE variant_id=$1`,
                [variant.id, context.adminId]
              ),
            /matching history/i
          );
          await expectTransactionFailure(async (client) => {
            const mismatchedHistoryId = createId();
            await client.query(
              `INSERT INTO inventory_history
                  (id,request_id,variant_id,on_hand_before,on_hand_change,on_hand_after,
                   reserved_before,reserved_change,reserved_after,available_before,
                   available_after,source,reason,source_reference_type,
                   source_reference_id,actor_user_id)
                 VALUES ($1,$2,$3,$4,1,$4+1,$5,0,$5,$4-$5,$4+1-$5,
                         'manual_adjustment','inventory_correction',
                         'inventory_adjustment',$2::uuid::text,$6)`,
              [
                mismatchedHistoryId,
                createId(),
                variant.id,
                afterLevel.on_hand_quantity + 10,
                afterLevel.reserved_quantity,
                context.adminId,
              ]
            );
            await client.query(
              `UPDATE inventory_levels
                    SET on_hand_quantity=on_hand_quantity+1,last_history_id=$2,
                        version=version+1,updated_at=now(),updated_by_user_id=$3
                  WHERE variant_id=$1`,
              [variant.id, mismatchedHistoryId, context.adminId]
            );
          }, /snapshots/i);
          const postFailure = await pool.query(
            "SELECT * FROM inventory_levels WHERE variant_id=$1",
            [variant.id]
          );
          assert.equal(
            postFailure.rows[0].on_hand_quantity,
            afterLevel.on_hand_quantity
          );

          const unmatchedVariantId = createId(),
            unmatchedSku =
              `UNMATCHED-${unmatchedVariantId.slice(0, 8)}`.toUpperCase();
          await expectTransactionFailure(async (client) => {
            await client.query(
              `ALTER TABLE product_variants
                   DISABLE TRIGGER product_variant_inventory_trigger`
            );
            await client.query(
              `INSERT INTO product_variants
                  (id,product_id,sku,regular_price_cents,is_default,is_active,
                   combination_key,archived_at,archived_by_user_id,
                   created_by_user_id,updated_by_user_id)
                 VALUES ($1,$2,$3,1000,false,false,$4,now(),$5,$5,$5)`,
              [
                unmatchedVariantId,
                product.id,
                unmatchedSku,
                unmatchedVariantId,
                context.adminId,
              ]
            );
            await client.query(
              "SET CONSTRAINTS product_variants_integrity IMMEDIATE"
            );
            await client.query(
              `ALTER TABLE product_variants
                   ENABLE TRIGGER product_variant_inventory_trigger`
            );
            const unmatchedVariant = (
              await client.query(
                `SELECT id,product_id,sku,regular_price_cents,sale_price_cents,
                        is_default,is_active,combination_key,version,archived_at,
                        archived_by_user_id,created_by_user_id,updated_by_user_id
                   FROM product_variants WHERE id=$1`,
                [unmatchedVariantId]
              )
            ).rows[0];
            assert.ok(
              unmatchedVariant,
              "Expected the valid unmatched inventory variant fixture"
            );
            assert.equal(unmatchedVariant.product_id, product.id);
            assert.equal(unmatchedVariant.sku, unmatchedSku);
            assert.equal(unmatchedVariant.regular_price_cents, 1000);
            assert.equal(unmatchedVariant.sale_price_cents, null);
            assert.equal(unmatchedVariant.is_default, false);
            assert.equal(unmatchedVariant.is_active, false);
            assert.equal(unmatchedVariant.combination_key, unmatchedVariantId);
            assert.equal(unmatchedVariant.version, 1);
            assert.ok(unmatchedVariant.archived_at);
            assert.equal(unmatchedVariant.archived_by_user_id, context.adminId);
            assert.equal(unmatchedVariant.created_by_user_id, context.adminId);
            assert.equal(unmatchedVariant.updated_by_user_id, context.adminId);
            const triggerState = await client.query(
              `SELECT tgenabled FROM pg_trigger
                WHERE tgrelid='product_variants'::regclass
                  AND tgname='product_variant_inventory_trigger'
                  AND NOT tgisinternal`
            );
            assert.equal(
              triggerState.rowCount,
              1,
              "Expected the product variant Inventory trigger"
            );
            assert.equal(
              triggerState.rows[0].tgenabled,
              "O",
              "Expected the product variant Inventory trigger to be enabled"
            );
            await client.query(
              `INSERT INTO inventory_levels
                  (variant_id,on_hand_quantity,reserved_quantity,updated_by_user_id)
                 VALUES ($1,1,0,$2)`,
              [unmatchedVariantId, context.adminId]
            );
          }, /matching history|initial_history_check/i);
          const verificationClient = await pool.connect();
          try {
            await verificationClient.query("BEGIN");
            const triggerState = await verificationClient.query(
                `SELECT tgenabled FROM pg_trigger
                  WHERE tgrelid='product_variants'::regclass
                    AND tgname='product_variant_inventory_trigger'
                    AND NOT tgisinternal`
              ),
              fixtureState = await verificationClient.query(
                "SELECT id FROM product_variants WHERE id=$1",
                [unmatchedVariantId]
              );
            assert.equal(triggerState.rowCount, 1);
            assert.equal(triggerState.rows[0].tgenabled, "O");
            assert.equal(fixtureState.rowCount, 0);
            await verificationClient.query("COMMIT");
          } catch (error) {
            await verificationClient.query("ROLLBACK").catch(() => {});
            throw error;
          } finally {
            verificationClient.release();
          }
        }
      );

      await t.test(
        "keeps threshold/editor/adjustment concurrency safe and rolls back every persistence failure",
        async () => {
          let concurrentProduct = await createDefaultDraft({
            productService: context.productService,
            actorUserId: context.adminId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            name: "Threshold Concurrency Product",
            slug: "threshold-concurrency-product",
            sku: "THRESHOLD-CONCURRENCY",
          });
          let concurrentVariant = concurrentProduct.variants[0];
          const editorThresholdOutcomes = await Promise.allSettled([
            context.inventoryService.updateLowStockThreshold(
              concurrentVariant.id,
              {
                lowStockThreshold: 3,
                version: concurrentVariant.version,
                productVersion: concurrentProduct.version,
              },
              context.staffId
            ),
            context.productService.updateVariant(
              concurrentProduct.id,
              concurrentVariant.id,
              {
                version: concurrentVariant.version,
                productVersion: concurrentProduct.version,
                sku: concurrentVariant.sku,
                regularPriceCents: 2600,
                salePriceCents: 2000,
                lowStockThreshold: concurrentVariant.lowStockThreshold,
                isDefault: true,
                optionValueIds: [],
              },
              context.adminId
            ),
          ]);
          assert.equal(
            editorThresholdOutcomes.filter(
              (outcome) => outcome.status === "fulfilled"
            ).length,
            1
          );
          assert.ok(
            ["PRODUCT_VERSION_CONFLICT", "VARIANT_VERSION_CONFLICT"].includes(
              editorThresholdOutcomes.find(
                (outcome) => outcome.status === "rejected"
              ).reason.code
            )
          );

          concurrentProduct = await context.productService.getProduct(
            concurrentProduct.id
          );
          concurrentVariant = concurrentProduct.variants[0];
          const thresholdAdjustmentOutcomes = await Promise.allSettled([
            context.inventoryService.updateLowStockThreshold(
              concurrentVariant.id,
              {
                lowStockThreshold: 4,
                version: concurrentVariant.version,
                productVersion: concurrentProduct.version,
              },
              context.adminId
            ),
            context.inventoryService.adjustInventory(
              concurrentVariant.id,
              {
                requestId: createId(),
                quantityChange: 2,
                reason: "new_stock_received",
              },
              context.staffId
            ),
          ]);
          assert.ok(
            thresholdAdjustmentOutcomes.every(
              (outcome) => outcome.status === "fulfilled"
            )
          );
          const concurrentLevel = (
            await pool.query(
              "SELECT * FROM inventory_levels WHERE variant_id=$1",
              [concurrentVariant.id]
            )
          ).rows[0];
          assert.equal(concurrentLevel.on_hand_quantity, 2);
          assert.ok(concurrentLevel.last_history_id);

          const crossProduct = await createDefaultDraft({
            productService: context.productService,
            actorUserId: context.staffId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            name: "Cross Variant History Product",
            slug: "cross-variant-history-product",
            sku: "CROSS-VARIANT-HISTORY",
          });
          const crossVariant = crossProduct.variants[0];
          await expectTransactionFailure(
            (client) =>
              client.query(
                `UPDATE inventory_levels
                    SET on_hand_quantity=2,last_history_id=$2,version=version+1,
                        updated_at=now(),updated_by_user_id=$3
                  WHERE variant_id=$1`,
                [
                  crossVariant.id,
                  concurrentLevel.last_history_id,
                  context.adminId,
                ]
              ),
            /inventory quantity update does not match its history snapshots/i
          );

          const failureProduct = await createDefaultDraft({
            productService: context.productService,
            actorUserId: context.adminId,
            brandId: context.apiBrand.id,
            categoryId: context.apiCategory.id,
            name: "Inventory Rollback Product",
            slug: "inventory-rollback-product",
            sku: "INVENTORY-ROLLBACK",
          });
          const failureVariant = failureProduct.variants[0];
          const assertCleanFailureVariant = async () => {
            const state = await pool.query(
              `SELECT level.on_hand_quantity,level.reserved_quantity,
                      level.last_history_id,
                      (SELECT count(*)::integer FROM inventory_history
                        WHERE variant_id=$1) history_count,
                      (SELECT count(*)::integer FROM audit_events
                        WHERE action='inventory.adjusted' AND target_id=$1::text) audit_count
                 FROM inventory_levels level WHERE level.variant_id=$1`,
              [failureVariant.id]
            );
            assert.deepEqual(state.rows[0], {
              on_hand_quantity: 0,
              reserved_quantity: 0,
              last_history_id: null,
              history_count: 0,
              audit_count: 0,
            });
          };
          for (const triggerCase of [
            {
              table: "inventory_history",
              event: "BEFORE INSERT",
              trigger: "aaa_synthetic_history_failure",
              functionName: "synthetic_inventory_history_failure",
            },
            {
              table: "inventory_levels",
              event: "BEFORE UPDATE",
              trigger: "aaa_synthetic_level_failure",
              functionName: "synthetic_inventory_level_failure",
            },
            {
              table: "audit_events",
              event: "BEFORE INSERT",
              trigger: "aaa_synthetic_audit_failure",
              functionName: "synthetic_inventory_audit_failure",
            },
          ]) {
            await withRejectingTrigger(triggerCase, async () => {
              await assert.rejects(
                context.inventoryService.adjustInventory(
                  failureVariant.id,
                  {
                    requestId: createId(),
                    quantityChange: 1,
                    reason: "inventory_correction",
                  },
                  context.staffId
                ),
                /Synthetic inventory persistence failure/
              );
            });
            await assertCleanFailureVariant();
          }
        }
      );

      await t.test(
        "classifies Low Stock and Sold Out across multiple active variants",
        async () => {
          let product = await context.productService.createProduct(
            {
              name: "Aggregate Inventory Product",
              slug: "aggregate-inventory-product",
              brandId: context.apiBrand.id,
              categoryId: context.apiCategory.id,
              description: "Synthetic aggregate inventory coverage.",
              basePriceCents: 2500,
            },
            context.adminId
          );
          const optionTypeId = createId();
          const firstValueId = createId();
          const secondValueId = createId();
          const firstVariantId = createId();
          const secondVariantId = createId();
          await context.productService.replaceConfiguration(
            product.id,
            {
              version: product.version,
              optionTypes: [
                {
                  id: optionTypeId,
                  name: "Size",
                  isActive: true,
                  values: [
                    { id: firstValueId, value: "Small", isActive: true },
                    { id: secondValueId, value: "Large", isActive: true },
                  ],
                },
              ],
              variants: [
                {
                  id: firstVariantId,
                  sku: "AGGREGATE-SMALL",
                  regularPriceCents: 2500,
                  lowStockThreshold: 5,
                  isActive: true,
                  optionValueIds: [firstValueId],
                },
                {
                  id: secondVariantId,
                  sku: "AGGREGATE-LARGE",
                  regularPriceCents: 2500,
                  lowStockThreshold: 5,
                  isActive: true,
                  optionValueIds: [secondValueId],
                },
              ],
            },
            context.adminId
          );
          product = await context.productService.getProduct(product.id);
          await context.inventoryService.adjustInventory(
            firstVariantId,
            {
              requestId: createId(),
              quantityChange: 4,
              reason: "new_stock_received",
            },
            context.staffId
          );
          let summaries = await context.productService.listProducts({
            search: product.slug,
            stockState: "low_stock",
          });
          assert.equal(summaries.products[0].stockState, "low_stock");
          await context.inventoryService.adjustInventory(
            firstVariantId,
            {
              requestId: createId(),
              quantityChange: -4,
              reason: "inventory_correction",
            },
            context.adminId
          );
          summaries = await context.productService.listProducts({
            search: product.slug,
            stockState: "sold_out",
          });
          assert.equal(summaries.products[0].stockState, "sold_out");
          assert.equal(summaries.products[0].availableQuantity, 0);
        }
      );

      await t.test(
        "records immutable Admin and Staff audit evidence",
        async () => {
          const evidence = await pool.query(
            `SELECT actor_user_id,action,target_type,metadata FROM audit_events
            WHERE action LIKE 'catalog.%' OR action='inventory.adjusted'`
          );
          assert.ok(evidence.rowCount > 0);
          for (const actorId of [context.adminId, context.staffId]) {
            assert.ok(
              evidence.rows.some(
                (row) =>
                  row.actor_user_id === actorId &&
                  row.action.startsWith("catalog.")
              )
            );
          }
          const adjustment = evidence.rows.find(
            (row) => row.action === "inventory.adjusted"
          );
          assert.equal(adjustment.target_type, "product_variant");
          assert.ok(adjustment.metadata.requestId);
          await expectTransactionFailure(
            (client) =>
              client.query(
                "UPDATE audit_events SET action='mutated' WHERE action='inventory.adjusted'"
              ),
            /immutable/i
          );
        }
      );
    } finally {
      if (server) await close(server);
      if (disposableTargetVerified) {
        await verifyTarget();
        const migrationCounts = await getMigrationCounts();
        await pool.query("TRUNCATE catalog_products CASCADE");
        await pool.query("TRUNCATE inventory_history CASCADE");
        await migrate("down", migrationCounts.total);
        await migrate("up");
        await verifyTarget();
        const clean = await pool.query(`
          SELECT
            (SELECT count(*) FROM admin_users)::integer users,
            (SELECT count(*) FROM admin_sessions)::integer sessions,
            (SELECT count(*) FROM admin_session_csrf_tokens)::integer csrf_tokens,
            (SELECT count(*) FROM admin_password_tokens)::integer password_tokens,
            (SELECT count(*) FROM auth_rate_limits)::integer rate_limits,
            (SELECT count(*) FROM store_details)::integer store_details,
            (SELECT count(*) FROM catalog_brands)::integer brands,
            (SELECT count(*) FROM catalog_products)::integer products,
            (SELECT count(*) FROM product_slug_history)::integer slug_history,
            (SELECT count(*) FROM product_quick_facts)::integer quick_facts,
            (SELECT count(*) FROM product_option_types)::integer option_types,
            (SELECT count(*) FROM product_option_values)::integer option_values,
            (SELECT count(*) FROM product_variants)::integer variants,
            (SELECT count(*) FROM variant_option_values)::integer assignments,
            (SELECT count(*) FROM product_images)::integer images,
            (SELECT count(*) FROM product_complete_look)::integer complete_look,
            (SELECT count(*) FROM catalog_image_cleanup_queue)::integer cleanup_queue,
            (SELECT count(*) FROM inventory_levels)::integer inventory_levels,
            (SELECT count(*) FROM inventory_history)::integer inventory_history,
            (SELECT count(*) FROM audit_events)::integer audit_events,
            (SELECT count(*) FROM catalog_categories)::integer categories
        `);
        assert.deepEqual(clean.rows[0], {
          users: 0,
          sessions: 0,
          csrf_tokens: 0,
          password_tokens: 0,
          rate_limits: 0,
          store_details: 0,
          brands: 0,
          products: 0,
          slug_history: 0,
          quick_facts: 0,
          option_types: 0,
          option_values: 0,
          variants: 0,
          assignments: 0,
          images: 0,
          complete_look: 0,
          cleanup_queue: 0,
          inventory_levels: 0,
          inventory_history: 0,
          audit_events: 0,
          categories: 5,
        });
        assert.equal(
          Number(
            (await pool.query("SELECT count(*) FROM pgmigrations")).rows[0]
              .count
          ),
          migrationCounts.total
        );
      }
      imageStorage.files.clear();
      imageStorage.failingPuts.clear();
      imageStorage.failingDeletes.clear();
      imageStorage.failingExists.clear();
      await pool.end();
    }
  }
);
