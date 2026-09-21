import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const generated = path.join(root, "catalog-import", "generated");
/* catalog-import/ is a gitignored local fixture -- absent on a clean
   checkout and in CI by design. */
const CATALOG_IMPORT_SKIP = existsSync(path.join(root, "catalog-import"))
  ? false
  : "catalog-import/ is a gitignored local fixture not present on this checkout";

async function json(filename) {
  return JSON.parse(await readFile(path.join(generated, filename), "utf8"));
}

test(
  "generated continuation artifacts retain every authoritative source row",
  { skip: CATALOG_IMPORT_SKIP },
  async () => {
    const catalog = await json("catalog-normalized.json");
    const imageManifest = await json("image-manifest.json");

    assert.equal(catalog.rows.length, 248);
    assert.equal(imageManifest.records.length, 248);
    assert.equal(new Set(catalog.rows.map((row) => row.sourceRow)).size, 248);
    assert.deepEqual(
      catalog.rows
        .filter((row) => row.catalogStatus === "BLOCKED")
        .map((row) => row.sourceRow),
      [120, 121, 276]
    );
    assert.equal(
      catalog.variantGroups.filter(
        (group) => group.approval === "CONFIRMED_PROPOSED_CONFIGURABLE"
      ).length,
      25
    );
    assert.equal(
      catalog.variantGroups.filter((group) => group.approval === "PENDING")
        .length,
      0
    );
    assert.equal(
      Object.values(
        Object.groupBy(catalog.rows, (row) => row.catalogStatus)
      ).reduce((sum, group) => sum + group.length, 0),
      248
    );
    assert.equal(
      Object.values(
        Object.groupBy(catalog.rows, (row) => row.imageStatus)
      ).reduce((sum, group) => sum + group.length, 0),
      248
    );
  }
);

test(
  "approved image decisions have validated local staging records",
  { skip: CATALOG_IMPORT_SKIP },
  async () => {
    const catalog = await json("catalog-normalized.json");
    const imageManifest = await json("image-manifest.json");
    const approved = catalog.rows.filter(
      (row) => row.imageStatus === "IMAGE_APPROVED"
    );

    assert.ok(approved.length > 10);
    assert.equal(
      imageManifest.records.filter(
        (record) => record.processingStatus === "REJECTED"
      ).length,
      0
    );
    assert.equal(
      approved.every(
        (row) =>
          row.image?.processingStatus === "STAGED" &&
          row.image.stagedMainPath &&
          row.image.stagedThumbnailPath
      ),
      true
    );
    assert.equal(
      imageManifest.records.every(
        (record) =>
          record.attachmentEligible ===
          (record.imageStatus === "IMAGE_APPROVED" &&
            record.processingStatus === "STAGED")
      ),
      true
    );
  }
);

test(
  "every import-ready source row has one explicit preview disposition",
  { skip: CATALOG_IMPORT_SKIP },
  async () => {
    const catalog = await json("catalog-normalized.json");
    const accounting = await readFile(
      path.join(generated, "preview-accounting.csv"),
      "utf8"
    );
    const accountedRows = accounting
      .trim()
      .split(/\r?\n/)
      .slice(1)
      .map((line) => Number(line.split(",", 1)[0]));
    const readyRows = catalog.rows
      .filter((row) => row.catalogStatus === "IMPORT_READY")
      .map((row) => row.sourceRow)
      .sort((a, b) => a - b);
    assert.deepEqual(
      accountedRows.sort((a, b) => a - b),
      readyRows
    );
    assert.equal(new Set(accountedRows).size, accountedRows.length);
  }
);
