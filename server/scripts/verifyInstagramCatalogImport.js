import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPool } from "../config/db.js";
import { loadDatabaseConfig } from "../config/env.js";
import { parseCatalogCsv } from "../utils/catalogCsv.js";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const INPUT = path.join(
  ROOT,
  "catalog-import",
  "generated",
  "instagram-recovery-candidate"
);
const config = loadDatabaseConfig();
if (
  config.nodeEnvironment !== "development" ||
  config.database.database !== "cosmic_beauty" ||
  config.database.user !== "cosmic_beauty_app"
)
  throw new Error(
    "Refusing verification outside approved development database"
  );
const productsCsv = parseCatalogCsv(
  await readFile(path.join(INPUT, "products.csv"), "utf8")
);
const expected = productsCsv.rows.map((row) => ({
  sku: row.values.sku,
  name: row.values.product_name,
  price: row.values.base_price_usd,
  stock: Number(row.values.stock),
  setType: row.values.set_type,
  brand: row.values.brand,
  category: row.values.category_path,
}));
const pool = createPool(config.database);
try {
  const counts = (
    await pool.query(`SELECT
      (SELECT count(*)::integer FROM catalog_products) products,
      (SELECT count(*)::integer FROM product_variants) variations,
      (SELECT count(*)::integer FROM simple_inventory_levels) simple_inventory_levels,
      (SELECT count(*)::integer FROM inventory_levels) variant_inventory_levels,
      (SELECT count(*)::integer FROM product_images) images,
      (SELECT count(*)::integer FROM orders) orders,
      (SELECT count(*)::integer FROM transactions) transactions`)
  ).rows[0];
  const imported = (
    await pool.query(
      `SELECT sku.sku,product.name,product.base_price_cents,product.status,
              product.sellable_mode,product.set_type,brand.name brand,
              level.on_hand_quantity stock,
              array_to_string(array_agg(ancestor.name ORDER BY path.depth DESC),' / ') category
         FROM catalog_skus sku
         JOIN catalog_products product ON product.id=sku.product_id
         JOIN catalog_brands brand ON brand.id=product.brand_id
         JOIN simple_inventory_levels level ON level.product_id=product.id
         JOIN LATERAL (
           WITH RECURSIVE lineage AS (
             SELECT category.id,category.name,category.parent_id,0 depth
               FROM catalog_categories category WHERE category.id=product.category_id
             UNION ALL
             SELECT parent.id,parent.name,parent.parent_id,lineage.depth+1
               FROM catalog_categories parent JOIN lineage ON lineage.parent_id=parent.id
           ) SELECT * FROM lineage
         ) path ON true
         JOIN catalog_categories ancestor ON ancestor.id=path.id
        WHERE sku.sku=ANY($1::varchar[])
        GROUP BY sku.sku,product.id,brand.name,level.on_hand_quantity
        ORDER BY sku.sku`,
      [expected.map((item) => item.sku)]
    )
  ).rows;
  const duplicateSkus = (
    await pool.query(
      "SELECT sku,count(*)::integer count FROM catalog_skus GROUP BY sku HAVING count(*)>1 ORDER BY sku"
    )
  ).rows;
  const lock = await pool.connect();
  let advisoryLockReleased;
  try {
    advisoryLockReleased = (
      await lock.query("SELECT pg_try_advisory_lock($1) acquired", [2026082901])
    ).rows[0].acquired;
    if (advisoryLockReleased)
      await lock.query("SELECT pg_advisory_unlock($1)", [2026082901]);
  } finally {
    lock.release();
  }
  const discrepancies = [];
  for (const item of expected) {
    const actual = imported.find((row) => row.sku === item.sku);
    if (!actual) discrepancies.push(`${item.sku}: missing`);
    else {
      if (actual.name !== item.name) discrepancies.push(`${item.sku}: name`);
      if (actual.base_price_cents !== Math.round(Number(item.price) * 100))
        discrepancies.push(`${item.sku}: price`);
      if (Number(actual.stock) !== item.stock)
        discrepancies.push(`${item.sku}: stock`);
      if (actual.status !== "draft") discrepancies.push(`${item.sku}: status`);
      if (actual.sellable_mode !== "simple")
        discrepancies.push(`${item.sku}: sellable mode`);
      if (actual.set_type !== item.setType)
        discrepancies.push(`${item.sku}: set type`);
      if (actual.brand !== item.brand) discrepancies.push(`${item.sku}: brand`);
      if (actual.category !== item.category)
        discrepancies.push(`${item.sku}: category`);
    }
  }
  const result = {
    database: config.database.database,
    role: config.database.user,
    counts,
    importedProducts: imported.length,
    readySets: imported.filter((row) => row.set_type === "ready").length,
    simpleProducts: imported.filter((row) => row.set_type === "none").length,
    importedStockUnits: imported.reduce(
      (total, row) => total + Number(row.stock),
      0
    ),
    importedDrafts: imported.filter((row) => row.status === "draft").length,
    importedActive: imported.filter((row) => row.status === "active").length,
    duplicateSkus,
    discrepancies,
    advisoryLockReleased,
  };
  console.log(JSON.stringify(result, null, 2));
  if (
    imported.length !== 10 ||
    result.importedDrafts !== 10 ||
    result.importedActive ||
    duplicateSkus.length ||
    discrepancies.length ||
    !advisoryLockReleased
  )
    process.exitCode = 1;
} finally {
  await pool.end();
}
