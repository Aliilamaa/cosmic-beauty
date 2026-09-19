import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  buildMultipartBody,
  buildTestPng,
  createSharedState,
} from "./sec2PermScenarios.js";

const source = await readFile(
  new URL("./sec2PermScenarios.js", import.meta.url),
  "utf8"
);

test("multipart fixture is valid and replacement explicitly uses PUT", () => {
  const png = buildTestPng();
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const multipart = buildMultipartBody({
    data: png,
    fields: { expectedVersion: "7" },
  });
  assert.match(
    multipart.buffer.toString("latin1"),
    /name="expectedVersion"\r\n\r\n7/u
  );
  assert.match(
    source,
    /const replace = await uploadImage[\s\S]*?method: "PUT"/u
  );
  assert.match(source, /req\.method = method/u);
});

test("inventory and CSRF probes use valid production payload contracts", () => {
  assert.match(
    source,
    /requestId: randomUUID\(\)[\s\S]*?quantityChange: 5[\s\S]*?reason: "new_stock_received"/u
  );
  assert.match(
    source,
    /lowStockThreshold: 3,[\s\S]*?version: listed\.productVersion,[\s\S]*?productVersion: listed\.productVersion/u
  );
  assert.match(
    source,
    /quantityChange: 1,[\s\S]*?reason: "inventory_correction"/u
  );
  assert.doesNotMatch(source, /body: \{ delta:/u);
});

test("denied mutations use per-scenario database, realtime, and storage deltas", () => {
  assert.match(source, /async function deniedCheckpoint/u);
  assert.match(source, /context\.sideEffects\.realtime\.checkpoint\(\)/u);
  assert.match(source, /context\.sideEffects\.storage\.checkpoint\(\)/u);
  assert.match(
    source,
    /assert\.deepEqual\(after\.database, before\.database\)/u
  );
  assert.match(source, /realtime\.since\(before\.realtime\)/u);
  assert.match(source, /storage\.since\(before\.storage\)/u);
  assert.equal(
    (source.match(/await assertDeniedUnchanged\(/gu) ?? []).length,
    6
  );
});

test("destructive Staff probes carry JSON and public archived-image boundary remains", () => {
  assert.match(
    source,
    /option-types\/\$\{fakeId\}[\s\S]*?body: \{ version: product\.version \}/u
  );
  assert.match(
    source,
    /const deletions =[\s\S]*?body: \{ version: product\.version \}/u
  );
  assert.match(source, /publicRead\.status,[\s\S]*?404/u);
  assert.match(source, /adminReadStillWorks\.status,[\s\S]*?200/u);
  assert.match(
    source,
    /cross-Staff notification access must be own-row NOT_FOUND/u
  );
});

test("shared state fails closed for stale or missing setup", () => {
  const shared = createSharedState();
  assert.throws(() => shared.get("missing"), /was not set before use/u);
  shared.set("product", { version: 4 });
  assert.deepEqual(shared.get("product"), { version: 4 });
  assert.match(source, /version: thresholdResult\.productVersion/u);
});
