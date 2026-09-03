import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const generated = path.join(root, "catalog-import", "generated");

async function json(filename) {
  return JSON.parse(await readFile(path.join(generated, filename), "utf8"));
}

test("generated continuation artifacts retain every authoritative source row", async () => {
  const catalog = await json("catalog-normalized.json");
  const imageManifest = await json("image-manifest.json");

  assert.equal(catalog.rows.length, 248);
  assert.equal(imageManifest.records.length, 248);
  assert.equal(new Set(catalog.rows.map((row) => row.sourceRow)).size, 248);
  assert.deepEqual(
    catalog.rows
      .filter((row) => row.status === "BLOCKED")
      .map((row) => row.sourceRow),
    [120, 121, 276]
  );
  assert.equal(
    catalog.variantGroups.filter(
      (group) => group.approval === "CONFIRMED_PROPOSED_CONFIGURABLE"
    ).length,
    24
  );
  assert.equal(
    catalog.variantGroups.filter((group) => group.approval === "PENDING")
      .length,
    1
  );
});

test("approved image decisions have validated local staging records", async () => {
  const catalog = await json("catalog-normalized.json");
  const imageManifest = await json("image-manifest.json");
  const approved = catalog.rows.filter(
    (row) => row.confidence === "HIGH" && row.imageUrl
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
});
