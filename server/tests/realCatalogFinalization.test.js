import assert from "node:assert/strict";
import { existsSync } from "node:fs";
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
/* catalog-import/ is a gitignored local fixture -- absent on a clean
   checkout and in CI by design. */
const CATALOG_IMPORT_SKIP = existsSync(path.join(root, "catalog-import"))
  ? false
  : "catalog-import/ is a gitignored local fixture not present on this checkout";

test(
  "finalizer builds only the accounted IMPORT_READY candidate",
  { skip: CATALOG_IMPORT_SKIP },
  async (t) => {
    const fixture = await mkdtemp(
        path.join(os.tmpdir(), "catalog-finalizer-test-")
      ),
      candidate = path.join(fixture, "final-candidate");
    t.after(() => rm(fixture, { recursive: true, force: true }));
    const result = await buildRealCatalogCandidateFixture(candidate);
    assert.deepEqual(result.counts, {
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
    assert.equal(result.sourceAccounting.length, 131);
    assert.equal(
      new Set(result.sourceAccounting.map((row) => row.source_row)).size,
      131
    );
    assert.deepEqual(result.warnings, []);
    assert.equal((await readdir(path.join(candidate, "images"))).length, 46);

    const catalog = JSON.parse(
      await readFile(
        path.join(
          root,
          "catalog-import",
          "generated",
          "catalog-normalized.json"
        ),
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
  }
);
