import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CatalogWorkbookError,
  readAuthoritativeCatalogWorkbook,
} from "../utils/catalogWorkbook.js";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
/* catalog-import/ is a gitignored local fixture (the real, licensed catalog
   workbook) -- absent on a clean checkout and in CI by design. Only this
   first test needs it; "missing workbook" below intentionally targets a
   file that never exists either way, so it needs no guard. */
const CATALOG_IMPORT_SKIP = existsSync(path.join(root, "catalog-import"))
  ? false
  : "catalog-import/ is a gitignored local fixture not present on this checkout";

test(
  "authoritative priced workbook has the locked Stage A contract",
  { skip: CATALOG_IMPORT_SKIP },
  async () => {
    const result = await readAuthoritativeCatalogWorkbook(
      path.join(
        root,
        "catalog-import",
        "Cosmic_Beauty_Real_Catalog_Priced.xlsx"
      )
    );
    assert.deepEqual(result.sheetNames, ["Summary", "Catalog"]);
    assert.equal(result.rows.length, 248);
    assert.deepEqual(result.summary, {
      retainedRows: 248,
      commerciallyValidRows: 245,
      missingQuantityRows: 2,
      zeroPriceRows: 1,
    });
    assert.deepEqual(
      result.rows
        .filter((row) => row.suppliedQuantity === null)
        .map((row) => row.sourceRow),
      [120, 121]
    );
    assert.deepEqual(
      result.rows
        .filter((row) => row.suppliedPriceUsd === "0.00")
        .map((row) => row.sourceRow),
      [276]
    );
    assert.equal(new Set(result.rows.map((row) => row.sourceRow)).size, 248);
    assert.match(result.sha256, /^[a-f0-9]{64}$/);
    assert.equal(
      result.sha256,
      "46b8c2a50768db373e499fd7634ca1435175d82423f612d21c682693a6e778cb"
    );
  }
);

test("missing workbook fails with a controlled error", async () => {
  await assert.rejects(
    readAuthoritativeCatalogWorkbook(
      path.join(root, "catalog-import", "missing.xlsx")
    ),
    (error) =>
      error instanceof CatalogWorkbookError &&
      error.code === "CATALOG_WORKBOOK_INVALID"
  );
});
