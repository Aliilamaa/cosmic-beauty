import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildRealCatalogCandidateFixture } from "../scripts/finalizeRealCatalog.js";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
test("finalizer builds only the accounted IMPORT_READY candidate", async (t) => {
  const fixture = await mkdtemp(path.join(os.tmpdir(), "catalog-finalizer-test-")),
    candidate = path.join(fixture, "final-candidate");
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const result = await buildRealCatalogCandidateFixture(candidate);
  assert.deepEqual(result.counts, {
    sourceRows: 248,
    importReadySourceRows: 94,
    simpleSourceRows: 26,
    readySetSourceRows: 6,
    configurableSourceRows: 62,
    products: 56,
    configurableParents: 24,
    variations: 62,
    setComponents: 0,
    images: 46,
  });
  assert.equal(result.sourceAccounting.length, 94);
  assert.equal(
    new Set(result.sourceAccounting.map((row) => row.source_row)).size,
    94
  );
  assert.equal((await readdir(path.join(candidate, "images"))).length, 46);

  const catalog = JSON.parse(
    await readFile(
      path.join(root, "catalog-import", "generated", "catalog-normalized.json"),
      "utf8"
    )
  );
  const byRow = new Map(catalog.rows.map((row) => [row.sourceRow, row]));
  assert.equal(
    result.images.every(
      (image) => byRow.get(image.sourceRow)?.imageStatus === "IMAGE_APPROVED"
    ),
    true
  );
});
