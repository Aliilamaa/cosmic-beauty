import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/* Resolved from this module, not process.cwd(): the canonical runner is
   `npm test --prefix server`, which starts in server/, while an ad-hoc run from
   the repository root starts a level up. Either must find the same fixture. */
const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const output = path.join(
  ROOT,
  "catalog-import",
  "generated",
  "master-catalog-clarifications"
);
/* catalog-import/ is a gitignored local fixture -- absent on a clean
   checkout and in CI by design. */
const CATALOG_IMPORT_SKIP = existsSync(path.join(ROOT, "catalog-import"))
  ? false
  : "catalog-import/ is a gitignored local fixture not present on this checkout";

test(
  "master clarification package accounts for every review and blocked row once",
  { skip: CATALOG_IMPORT_SKIP },
  async () => {
    const mapping = JSON.parse(
      await readFile(path.join(output, "clarification-mapping.json"), "utf8")
    );
    assert.equal(mapping.counts.total, 117);
    assert.equal(mapping.counts.needsReview, 114);
    assert.equal(mapping.counts.blocked, 3);
    assert.equal(new Set(mapping.rows.map((row) => row.workbookRow)).size, 117);
    assert.equal(
      mapping.rows.every(
        (row) =>
          row.clarificationRequest &&
          row.acceptableEvidence &&
          row.alreadyKnown &&
          row.internalReasonCodes.length
      ),
      true
    );
    assert.deepEqual(
      mapping.rows
        .filter((row) => row.categoryCode === "U")
        .map((row) => row.workbookRow),
      [120, 121, 276]
    );
    assert.equal(
      mapping.rows.filter((row) => row.priorClientDataRequired).length,
      29
    );
  }
);
