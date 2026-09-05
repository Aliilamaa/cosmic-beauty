import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPool } from "../config/db.js";
import { loadCatalogImportConfig } from "../config/env.js";
import { createLocalImageStorageAdapter } from "../services/localImageStorageAdapter.js";
import { parseCatalogCsv } from "../utils/catalogCsv.js";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const INPUT = path.join(
  ROOT,
  "catalog-import",
  "generated",
  "client-evidence-large-candidate"
);
const config = loadCatalogImportConfig();
if (
  config.nodeEnvironment !== "development" ||
  config.database.database !== "cosmic_beauty" ||
  config.database.user !== "cosmic_beauty_app"
)
  throw new Error(
    "Refusing verification outside approved development database"
  );
const expected = parseCatalogCsv(
  await readFile(path.join(INPUT, "products.csv"), "utf8")
).rows.map((row) => ({
  sku: row.values.sku,
  name: row.values.product_name,
  price: Math.round(Number(row.values.base_price_usd) * 100),
  stock: Number(row.values.stock),
  setType: row.values.set_type,
  brand: row.values.brand,
  category: row.values.category_path,
}));
const pool = createPool(config.database);
const imageStorage = createLocalImageStorageAdapter({
  rootDirectory: config.catalog.imageStorageDirectory,
});
try {
  const counts = (
    await pool.query(
      `SELECT (SELECT count(*)::integer FROM catalog_products) products,(SELECT count(*)::integer FROM product_variants) variations,(SELECT count(*)::integer FROM simple_inventory_levels) simple_inventory_levels,(SELECT count(*)::integer FROM inventory_levels) variant_inventory_levels,(SELECT count(*)::integer FROM product_images) images,(SELECT count(*)::integer FROM orders) orders,(SELECT count(*)::integer FROM transactions) transactions`
    )
  ).rows[0];
  const products = (
    await pool.query(
      `SELECT sku.sku,product.id,product.name,product.base_price_cents,product.status,product.sellable_mode,product.set_type,brand.name brand,level.on_hand_quantity stock,array_to_string(array_agg(ancestor.name ORDER BY lineage.depth DESC),' / ') category
    FROM catalog_skus sku JOIN catalog_products product ON product.id=sku.product_id JOIN catalog_brands brand ON brand.id=product.brand_id JOIN simple_inventory_levels level ON level.product_id=product.id
    JOIN LATERAL (WITH RECURSIVE path AS (SELECT category.id,category.name,category.parent_id,0 depth FROM catalog_categories category WHERE category.id=product.category_id UNION ALL SELECT parent.id,parent.name,parent.parent_id,path.depth+1 FROM catalog_categories parent JOIN path ON path.parent_id=parent.id) SELECT * FROM path) lineage ON true
    JOIN catalog_categories ancestor ON ancestor.id=lineage.id WHERE sku.sku=ANY($1::varchar[]) GROUP BY sku.sku,product.id,brand.name,level.on_hand_quantity ORDER BY sku.sku`,
      [expected.map((item) => item.sku)]
    )
  ).rows;
  const images = (
    await pool.query(
      `SELECT sku.sku,image.main_storage_key,image.thumbnail_storage_key,image.main_byte_size,image.thumbnail_byte_size FROM catalog_skus sku JOIN product_images image ON image.product_id=sku.product_id WHERE sku.sku=ANY($1::varchar[]) ORDER BY sku.sku`,
      [expected.map((item) => item.sku)]
    )
  ).rows;
  const discrepancies = [];
  for (const item of expected) {
    const actual = products.find((row) => row.sku === item.sku);
    if (!actual) {
      discrepancies.push(`${item.sku}: missing`);
      continue;
    }
    for (const [label, value, wanted] of [
      ["name", actual.name, item.name],
      ["price", actual.base_price_cents, item.price],
      ["stock", Number(actual.stock), item.stock],
      ["status", actual.status, "draft"],
      ["mode", actual.sellable_mode, "simple"],
      ["set type", actual.set_type, item.setType],
      ["brand", actual.brand, item.brand],
      ["category", actual.category, item.category],
    ])
      if (value !== wanted) discrepancies.push(`${item.sku}: ${label}`);
  }
  const storageFailures = [];
  for (const image of images)
    for (const key of [image.main_storage_key, image.thumbnail_storage_key])
      if (!key || !(await imageStorage.exists(key)))
        storageFailures.push(`${image.sku}:${key ?? "missing-key"}`);
  const duplicateSkus = (
    await pool.query(
      "SELECT sku,count(*)::integer count FROM catalog_skus GROUP BY sku HAVING count(*)>1"
    )
  ).rows;
  const lock = await pool.connect();
  let advisoryLockReleased = false;
  try {
    advisoryLockReleased = (
      await lock.query("SELECT pg_try_advisory_lock($1) acquired", [2026082901])
    ).rows[0].acquired;
    if (advisoryLockReleased)
      await lock.query("SELECT pg_advisory_unlock($1)", [2026082901]);
  } finally {
    lock.release();
  }
  const result = {
    database: config.database.database,
    role: config.database.user,
    counts,
    importedProducts: products.length,
    readySets: products.filter((row) => row.set_type === "ready").length,
    simpleProducts: products.filter((row) => row.set_type === "none").length,
    importedStockUnits: products.reduce(
      (sum, row) => sum + Number(row.stock),
      0
    ),
    importedDrafts: products.filter((row) => row.status === "draft").length,
    importedActive: products.filter((row) => row.status === "active").length,
    imageRecords: images.length,
    storageFilesVerified: images.length * 2 - storageFailures.length,
    storageFailures,
    duplicateSkus,
    discrepancies,
    journalPresent: false,
    advisoryLockReleased,
  };
  console.log(JSON.stringify(result, null, 2));
  if (
    products.length !== 23 ||
    images.length !== 23 ||
    result.importedDrafts !== 23 ||
    result.importedActive ||
    discrepancies.length ||
    storageFailures.length ||
    duplicateSkus.length ||
    !advisoryLockReleased
  )
    process.exitCode = 1;
} finally {
  await pool.end();
}
