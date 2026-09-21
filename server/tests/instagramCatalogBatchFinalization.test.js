import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildInstagramCatalogBatchCandidate } from "../scripts/finalizeInstagramCatalogBatch.js";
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
  "Instagram recovery finalizer consolidates all ten unimported ready rows",
  { skip: CATALOG_IMPORT_SKIP },
  async (t) => {
    const fixture = await mkdtemp(path.join(os.tmpdir(), "catalog-instagram-"));
    t.after(() => rm(fixture, { recursive: true, force: true }));
    const result = await buildInstagramCatalogBatchCandidate(
      path.join(fixture, "candidate")
    );
    assert.deepEqual(
      result.sourceRows,
      [42, 47, 78, 106, 110, 185, 192, 229, 282, 288]
    );
    assert.deepEqual(result.counts, {
      importReadySourceRows: 10,
      products: 10,
      readySets: 5,
      simpleProducts: 5,
      configurableParents: 0,
      variations: 0,
      setComponents: 0,
      images: 0,
    });
    const verified = await verifyCatalogImportBundle({
      inputDirectory: result.candidateDirectory,
      expectedManifestSha256: result.manifestSha256,
    });
    assert.equal(verified.files["products.csv"].rows, 10);
    assert.equal(verified.imageCount, 0);
  }
);
