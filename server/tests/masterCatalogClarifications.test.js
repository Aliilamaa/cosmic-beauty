import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/* Resolved from this module, not process.cwd(): the canonical runner is
   `npm test --prefix server`, which starts in server/, while an ad-hoc run from
   the repository root starts a level up. Either must find the same fixture. */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const output = path.join(
  ROOT,
  "catalog-import",
  "generated",
  "master-catalog-clarifications"
);

test("master clarification package accounts for every review and blocked row once", async () => {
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
});
