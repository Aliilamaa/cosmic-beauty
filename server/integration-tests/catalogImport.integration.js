import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { config as loadEnvironment } from "dotenv";
import pg from "pg";
import { runner } from "node-pg-migrate";
import sharp from "sharp";
import { createCatalogImportService } from "../services/catalogImportService.js";
import { createCatalogImageCleanupService } from "../services/catalogImageCleanupService.js";
import { createCatalogProductService } from "../services/catalogProductService.js";
import { createId } from "../utils/authTokens.js";

loadEnvironment({
  path: fileURLToPath(new URL("../.env.test", import.meta.url)),
  quiet: true,
});
const REQUIRED_DATABASE = "cosmic_beauty_test",
  REQUIRED_ROLE = "cosmic_beauty_app";
if (
  process.env.NODE_ENV !== "test" ||
  process.env.TEST_DB_NAME !== REQUIRED_DATABASE ||
  process.env.TEST_DB_USER !== REQUIRED_ROLE ||
  process.env.CONFIRM_DISPOSABLE_DATABASE !== REQUIRED_DATABASE
)
  throw new Error("Disposable database safety identity is missing or invalid");
const databaseUrl = {
  host: process.env.TEST_DB_HOST,
  port: Number(process.env.TEST_DB_PORT),
  database: process.env.TEST_DB_NAME,
  user: process.env.TEST_DB_USER,
  password: process.env.TEST_DB_PASSWORD,
};
const pool = new pg.Pool(databaseUrl);
const migrationsDirectory = fileURLToPath(
  new URL("../db/migrations", import.meta.url)
);
function memoryStorage() {
  const files = new Map();
  return {
    files,
    async initialize() {},
    async put(key, value) {
      files.set(key, Buffer.from(value));
    },
    async read(key) {
      return files.get(key);
    },
    async delete(key) {
      files.delete(key);
    },
    async exists(key) {
      return files.has(key);
    },
  };
}

// Head-agnostic: the head is whatever is on disk, so a new migration never
// requires editing this suite.
async function migrationCount() {
  return (await readdir(migrationsDirectory, { withFileTypes: true })).filter(
    (entry) => entry.isFile() && /^\d+_[a-z0-9_]+[.]js$/i.test(entry.name)
  ).length;
}

test("guarded importer creates a Draft through catalog/image/inventory services and leaves no fixture", async () => {
  const head = await migrationCount();
  await runner({
    databaseUrl,
    dir: migrationsDirectory,
    migrationsTable: "pgmigrations",
    direction: "up",
    checkOrder: true,
    verbose: false,
  });
  const identity = await pool.query(
    "SELECT current_database() database,current_user role"
  );
  assert.deepEqual(identity.rows[0], {
    database: REQUIRED_DATABASE,
    role: REQUIRED_ROLE,
  });
  await runner({
    databaseUrl,
    dir: migrationsDirectory,
    migrationsTable: "pgmigrations",
    direction: "down",
    // Down to the first two migrations and straight back up, wherever the
    // head happens to be.
    count: head - 2,
    checkOrder: true,
    verbose: false,
  });
  await runner({
    databaseUrl,
    dir: migrationsDirectory,
    migrationsTable: "pgmigrations",
    direction: "up",
    checkOrder: true,
    verbose: false,
  });
  const productService = createCatalogProductService({ pool });
  const actorId = createId(),
    brandId = createId(),
    marker = createId().slice(0, 8),
    username = `importer-${marker}`,
    sku = `IMPORT-${marker.toUpperCase()}`;
  const root = await mkdtemp(
    path.join(os.tmpdir(), "catalog-import-integration-")
  );
  const storage = memoryStorage();
  try {
    await pool.query(
      "INSERT INTO admin_users(id,name,username,email,role) VALUES($1,$2,$3,$4,'admin')",
      [actorId, "Import Fixture", username, `${username}@example.test`]
    );
    await pool.query(
      "INSERT INTO catalog_brands(id,name,created_by_user_id,updated_by_user_id) VALUES($1,$2,$3,$3)",
      [brandId, `Import Brand ${marker}`, actorId]
    );
    await mkdir(path.join(root, "images"));
    await writeFile(
      path.join(root, "products.csv"),
      `product_key,sku,product_name,brand,category_path,base_price_usd,sale_price_usd,stock,low_stock_threshold,description,ingredients,how_to_use,warnings,featured,set_type\nitem,${sku},Imported Item,Import Brand ${marker},Skincare,12.00,10.00,0,1,Imported fixture,,,,false,none\n`
    );
    await writeFile(
      path.join(root, "variations.csv"),
      "product_key,variation_sku,options_json,pricing_mode,regular_price_usd,sale_price_usd,stock,low_stock_threshold\n"
    );
    await writeFile(
      path.join(root, "set-components.csv"),
      "set_sku,component_sku,quantity\n"
    );
    await sharp({
      create: { width: 20, height: 20, channels: 3, background: "#8866aa" },
    })
      .jpeg()
      .toFile(path.join(root, "images", `${sku}-1.jpg`));
    const summary = await createCatalogImportService({
      pool,
      imageStorage: storage,
    }).importCatalog({ inputDirectory: root, actorUsername: username });
    assert.deepEqual(summary, {
      products: 1,
      variations: 0,
      images: 1,
      customSets: 0,
    });
    const imported = await pool.query(
      "SELECT product.id,product.status,product.slug,level.on_hand_quantity FROM catalog_products product JOIN simple_inventory_levels level ON level.product_id=product.id WHERE product.simple_sku=$1",
      [sku]
    );
    assert.equal(imported.rows[0].status, "draft");
    assert.equal(imported.rows[0].on_hand_quantity, 0);
    assert.match(imported.rows[0].slug, /^imported-item/);
    const current = await productService.getProduct(imported.rows[0].id);
    await productService.deleteProduct(
      current.id,
      { version: current.version },
      actorId
    );
    const cleanup = await createCatalogImageCleanupService({
      pool,
      imageStorage: storage,
    }).runBatch(20);
    assert.equal(cleanup.failures, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
    await runner({
      databaseUrl,
      dir: migrationsDirectory,
      migrationsTable: "pgmigrations",
      direction: "down",
      count: head,
      checkOrder: true,
      verbose: false,
    });
    await runner({
      databaseUrl,
      dir: migrationsDirectory,
      migrationsTable: "pgmigrations",
      direction: "up",
      checkOrder: true,
      verbose: false,
    });
    const finalState = await pool.query(`SELECT
      (SELECT count(*)::integer FROM pgmigrations) migrations,
      (SELECT count(*)::integer FROM catalog_categories) categories,
      (SELECT count(*)::integer FROM catalog_products) products,
      (SELECT count(*)::integer FROM admin_users) users,
      (SELECT count(*)::integer FROM inventory_history) history,
      (SELECT count(*)::integer FROM catalog_image_cleanup_queue) queued_images`);
    assert.deepEqual(finalState.rows[0], {
      migrations: head,
      categories: 5,
      products: 0,
      users: 0,
      history: 0,
      queued_images: 0,
    });
    await pool.end();
  }
});
