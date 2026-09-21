import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadCatalogImportConfig } from "../config/env.js";
import { parseCatalogCsv } from "../utils/catalogCsv.js";
import { verifyCatalogImportBundle } from "../utils/catalogImportBundle.js";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
/* catalog-import/ is a gitignored local fixture -- absent on a clean
   checkout and in CI by design. Only the last test below (config-loading,
   no fixture I/O) needs no guard. */
const CATALOG_IMPORT_SKIP = existsSync(path.join(ROOT, "catalog-import"))
  ? false
  : "catalog-import/ is a gitignored local fixture not present on this checkout";
const CANDIDATE = path.join(
  ROOT,
  "catalog-import",
  "generated",
  "final-candidate-131"
);
const LOCK = path.join(
  ROOT,
  "server",
  "config",
  "frozenCatalogMembership.json"
);

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

async function readCsv(name) {
  return parseCatalogCsv(await readFile(path.join(CANDIDATE, name), "utf8"));
}

async function sha256(file) {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

test(
  "the frozen lock pins exactly 131 rows and the excluded accounting",
  { skip: CATALOG_IMPORT_SKIP },
  async () => {
    const lock = await readJson(LOCK);
    assert.equal(lock.importReadySourceRows.length, 131);
    assert.equal(new Set(lock.importReadySourceRows).size, 131);
    assert.equal(
      lock.normalizedSemanticSha256,
      "26837d30c64d06a52f873a07f8e1db2dc59fe050de848fce2b258ace0437f324"
    );
    assert.equal(
      lock.workbookSha256,
      "46b8c2a50768db373e499fd7634ca1435175d82423f612d21c682693a6e778cb"
    );
    assert.equal(lock.excluded.needsReview, 114);
    assert.deepEqual(lock.excluded.blocked, [120, 121, 276]);
  }
);

test(
  "no NEEDS_REVIEW or BLOCKED row reaches the candidate",
  { skip: CATALOG_IMPORT_SKIP },
  async () => {
    const lock = await readJson(LOCK);
    const frozen = new Set(lock.importReadySourceRows);
    const accounting = parseCatalogCsv(
      await readFile(
        path.join(
          ROOT,
          "catalog-import",
          "generated",
          "preview-accounting.csv"
        ),
        "utf8"
      )
    );
    assert.equal(accounting.rows.length, 131);
    for (const row of accounting.rows) {
      assert.equal(row.values.catalog_status, "IMPORT_READY");
      assert.ok(frozen.has(Number(row.values.source_row)));
    }
    // The three permanently blocked rows, named outright.
    for (const blocked of [120, 121, 276])
      assert.equal(frozen.has(blocked), false);
  }
);

test(
  "the candidate carries no placeholder SKUs and no duplicates",
  { skip: CATALOG_IMPORT_SKIP },
  async () => {
    const products = await readCsv("products.csv");
    const variations = await readCsv("variations.csv");
    const skus = [
      ...products.rows.map((row) => row.values.sku),
      ...variations.rows.map((row) => row.values.variation_sku),
    ]
      .map((value) => String(value ?? "").trim())
      .filter(Boolean);
    assert.equal(skus.length, 131);
    assert.equal(new Set(skus).size, 131, "SKUs must be globally unique");
    assert.equal(
      skus.filter((sku) => sku.startsWith("UNRESOLVED-")).length,
      0,
      "no placeholder SKU may survive the freeze"
    );

    const identities = products.rows.map(
      (row) =>
        `${row.values.brand.trim().toLowerCase()}::${row.values.product_name
          .trim()
          .toLowerCase()}`
    );
    assert.equal(
      new Set(identities).size,
      identities.length,
      "(brand, product_name) must be unique"
    );
  }
);

test(
  "the candidate matches the frozen accounting exactly",
  { skip: CATALOG_IMPORT_SKIP },
  async () => {
    const manifest = await readJson(
      path.join(CANDIDATE, "candidate-manifest.json")
    );
    assert.deepEqual(manifest.counts, {
      sourceRows: 248,
      importReadySourceRows: 131,
      simpleSourceRows: 40,
      readySetSourceRows: 29,
      configurableSourceRows: 62,
      products: 93,
      configurableParents: 24,
      variations: 62,
      setComponents: 0,
      images: 46,
      brands: 31,
      categoryNodes: 39,
      categoryPaths: 30,
    });
    assert.deepEqual(
      manifest.warnings,
      [],
      "no manifest warning may be present"
    );

    const products = await readCsv("products.csv");
    const variations = await readCsv("variations.csv");
    const components = await readCsv("set-components.csv");
    assert.equal(products.rows.length, 93);
    assert.equal(variations.rows.length, 62);
    assert.equal(components.rows.length, 0, "no Custom Set components exist");

    const setTypes = products.rows.reduce((totals, row) => {
      totals[row.values.set_type] = (totals[row.values.set_type] ?? 0) + 1;
      return totals;
    }, {});
    assert.equal(setTypes.ready, 29, "29 Ready Sets");
    assert.equal(setTypes.custom ?? 0, 0, "0 Custom Sets");
    assert.equal(
      products.rows.filter((row) => !row.values.sku.trim()).length,
      24,
      "24 Configurable parents carry no SKU of their own"
    );
    assert.equal(
      products.rows.filter(
        (row) => row.values.sku.trim() && row.values.set_type === "none"
      ).length,
      40,
      "40 Simple products"
    );

    const units =
      products.rows.reduce(
        (total, row) => total + Number(row.values.stock || 0),
        0
      ) +
      variations.rows.reduce(
        (total, row) => total + Number(row.values.stock || 0),
        0
      );
    assert.equal(units, 261, "261 opening units");
  }
);

test(
  "the taxonomy keeps five roots, real depth, and no Beauty root",
  { skip: CATALOG_IMPORT_SKIP },
  async () => {
    const taxonomy = await readJson(path.join(CANDIDATE, "taxonomy.json"));
    assert.equal(taxonomy.brands.length, 31);
    assert.equal(taxonomy.categories.length, 39);

    const byDepth = taxonomy.categories.reduce((totals, node) => {
      totals[node.depth] = (totals[node.depth] ?? 0) + 1;
      return totals;
    }, {});
    assert.deepEqual(byDepth, { 1: 5, 2: 19, 3: 15 });
    assert.deepEqual(
      taxonomy.categories
        .filter((node) => node.depth === 1)
        .map((node) => node.name)
        .sort(),
      ["Body Care", "Haircare", "Makeup", "Skincare", "Supplements"]
    );
    assert.equal(
      taxonomy.categories.some((node) => node.name === "Beauty"),
      false,
      "the approved structure has no Beauty root"
    );

    // The frozen catalog happens to reach depth 3. Migration 019 lifted the old
    // two-level limit, so this asserts what the data is -- never a cap.
    assert.equal(
      Math.max(...taxonomy.categories.map((node) => node.depth)),
      3,
      "frozen catalog maximum depth"
    );

    const seen = new Set();
    for (const node of taxonomy.categories) {
      if (node.parentPath !== null)
        assert.ok(
          seen.has(node.parentPath),
          `${node.path} precedes its parent ${node.parentPath}`
        );
      seen.add(node.path);
    }

    const products = await readCsv("products.csv");
    const paths = new Set(products.rows.map((row) => row.values.category_path));
    assert.equal(paths.size, 30, "30 final category paths");
    for (const categoryPath of paths)
      assert.ok(
        seen.has(categoryPath),
        `${categoryPath} is missing from taxonomy.json`
      );
  }
);

test(
  "verifyCatalogImportBundle checks taxonomy.json, not just the CSVs",
  { skip: CATALOG_IMPORT_SKIP },
  async () => {
    const manifestPath = path.join(CANDIDATE, "candidate-manifest.json");
    const expectedManifestSha256 = await sha256(manifestPath);
    const result = await verifyCatalogImportBundle({
      inputDirectory: CANDIDATE,
      expectedManifestSha256,
    });
    assert.equal(
      result.files["taxonomy.json"].sha256,
      await sha256(path.join(CANDIDATE, "taxonomy.json")),
      "taxonomy.json must be hash-verified by the bundle check"
    );

    // Tampering with taxonomy.json alone must fail the bundle: proof the hash is
    // actually compared rather than merely recorded.
    const scratch = path.join(tmpdir(), `cb-freeze-${process.pid}`);
    await rm(scratch, { recursive: true, force: true });
    await mkdir(scratch, { recursive: true });
    for (const name of [
      "candidate-manifest.json",
      "products.csv",
      "variations.csv",
      "set-components.csv",
      "taxonomy.json",
    ])
      await copyFile(path.join(CANDIDATE, name), path.join(scratch, name));
    await mkdir(path.join(scratch, "images"), { recursive: true });
    const tampered = await readFile(
      path.join(scratch, "taxonomy.json"),
      "utf8"
    );
    await writeFile(
      path.join(scratch, "taxonomy.json"),
      tampered.replace('"brands"', '"brandsX"')
    );
    await assert.rejects(
      () =>
        verifyCatalogImportBundle({
          inputDirectory: scratch,
          expectedManifestSha256,
        }),
      /taxonomy\.json SHA-256 does not match/
    );
    await rm(scratch, { recursive: true, force: true });
  }
);

test("image storage follows configuration, never a hardcoded adapter", () => {
  const base = {
    DB_HOST: "localhost",
    DB_PORT: "5432",
    DB_NAME: "cosmic_beauty",
    DB_USER: "cosmic_beauty_app",
    DB_PASSWORD: "secret",
    CATALOG_IMAGE_STORAGE_DIR: "/tmp/images",
  };
  const development = loadCatalogImportConfig({
    ...base,
    NODE_ENV: "development",
  });
  assert.equal(development.imageStorage.provider, "local");

  const deployed = loadCatalogImportConfig({
    ...base,
    NODE_ENV: "production",
    APP_ENV: "production",
    DB_NAME: "cosmic_beauty_prod",
    IMAGE_STORAGE_PROVIDER: "r2",
    R2_ACCOUNT_ID: "abc123def456",
    R2_IMAGE_BUCKET: "cosmic-beauty-images",
    R2_ACCESS_KEY_ID: "key",
    R2_SECRET_ACCESS_KEY: "secret",
  });
  assert.equal(deployed.imageStorage.provider, "r2");
  assert.equal(
    deployed.imageStorage.endpoint,
    "https://abc123def456.r2.cloudflarestorage.com"
  );

  // The existing guard must still refuse local storage in a deployed import.
  assert.throws(
    () =>
      loadCatalogImportConfig({
        ...base,
        NODE_ENV: "production",
        APP_ENV: "production",
        IMAGE_STORAGE_PROVIDER: "local",
      }),
    /not allowed when APP_ENV is staging or production/
  );
});
