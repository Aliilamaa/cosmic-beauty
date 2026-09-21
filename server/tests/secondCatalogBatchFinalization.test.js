import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildSecondCatalogBatchCandidate } from "../scripts/finalizeSecondCatalogBatch.js";

const CATALOG_IMPORT_SKIP = existsSync(
  new URL(
    "../../catalog-import/generated/catalog-normalized.json",
    import.meta.url
  )
)
  ? false
  : "Private catalog fixture catalog-normalized.json is unavailable";

test(
  "second-batch finalizer emits only four approved Ready Sets",
  { skip: CATALOG_IMPORT_SKIP },
  async (t) => {
    const fixture = await mkdtemp(path.join(os.tmpdir(), "catalog-batch-two-"));
    t.after(() => rm(fixture, { recursive: true, force: true }));
    const result = await buildSecondCatalogBatchCandidate(
      path.join(fixture, "candidate")
    );
    assert.deepEqual(result.sourceRows, [48, 50, 319, 320]);
    assert.deepEqual(result.counts, {
      importReadySourceRows: 4,
      products: 4,
      readySets: 4,
      variations: 0,
      setComponents: 0,
      images: 0,
    });
    assert.equal(result.sourceAccounting.length, 4);
    assert.equal(
      result.sourceAccounting.every((row) => row.disposition === "Ready Set"),
      true
    );
    assert.equal(result.warnings.length, 0);
    const products = await readFile(
      path.join(result.candidateDirectory, "products.csv"),
      "utf8"
    );
    assert.equal(products.trim().split("\n").length, 5);
  }
);
