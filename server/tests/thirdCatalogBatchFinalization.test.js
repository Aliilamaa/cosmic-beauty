import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildThirdCatalogBatchCandidate } from "../scripts/finalizeThirdCatalogBatch.js";
import { verifyCatalogImportBundle } from "../utils/catalogImportBundle.js";

const CATALOG_IMPORT_SKIP = existsSync(
  new URL(
    "../../catalog-import/generated/catalog-normalized.json",
    import.meta.url
  )
)
  ? false
  : "Private catalog fixture catalog-normalized.json is unavailable";

test(
  "third-batch finalizer emits only the six newly researched products",
  { skip: CATALOG_IMPORT_SKIP },
  async (t) => {
    const fixture = await mkdtemp(
      path.join(os.tmpdir(), "catalog-batch-three-")
    );
    t.after(() => rm(fixture, { recursive: true, force: true }));
    const result = await buildThirdCatalogBatchCandidate(
      path.join(fixture, "candidate")
    );
    assert.deepEqual(result.sourceRows, [47, 78, 110, 192, 229, 288]);
    assert.deepEqual(result.counts, {
      importReadySourceRows: 6,
      products: 6,
      readySets: 4,
      simpleProducts: 2,
      configurableParents: 0,
      variations: 0,
      setComponents: 0,
      images: 0,
    });
    assert.equal(result.sourceAccounting.length, 6);
    assert.deepEqual(
      result.sourceAccounting.map((row) => row.disposition).sort(),
      [
        "Ready Set",
        "Ready Set",
        "Ready Set",
        "Ready Set",
        "Simple product",
        "Simple product",
      ]
    );
    assert.equal(result.images.length, 0);
    assert.equal(result.warnings.length, 0);
    const products = await readFile(
      path.join(result.candidateDirectory, "products.csv"),
      "utf8"
    );
    assert.equal(products.trim().split("\n").length, 7);
    const verified = await verifyCatalogImportBundle({
      inputDirectory: result.candidateDirectory,
      expectedManifestSha256: result.manifestSha256,
    });
    assert.equal(verified.files["products.csv"].rows, 6);
    assert.equal(verified.files["variations.csv"].rows, 0);
    assert.equal(verified.files["set-components.csv"].rows, 0);
  }
);
