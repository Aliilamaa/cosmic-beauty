import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  buildMultipartBody,
  buildTestPng,
  createSharedState,
  uploadImage,
} from "./sec2PermScenarios.js";
import { productImageUpload } from "../middleware/productImageUpload.js";
import { createCatalogImageService } from "../services/catalogImageService.js";
import {
  processProductImage,
  removeImageUploadTemporaryFile,
} from "../utils/imageProcessing.js";
import { createInMemoryImageStorage } from "./sec2PermRunner.js";

const source = await readFile(
  new URL("./sec2PermScenarios.js", import.meta.url),
  "utf8"
);

test("fixture upload passes real multipart and image validation; altText stays required", async (t) => {
  const stopBeforeDatabase = new Error("offline preflight boundary");
  const service = createCatalogImageService({
    pool: {
      query: async () => {
        throw stopBeforeDatabase;
      },
    },
    imageStorage: createInMemoryImageStorage(),
  });
  let verification;
  let requests = 0;
  const response = await uploadImage(
    {
      clientUrl: "http://localhost:5173",
      app(request, response) {
        productImageUpload(request, response, (error) => {
          verification = (async () => {
            assert.ifError(error);
            t.after(() => removeImageUploadTemporaryFile(request.file));
            assert.equal(
              request.body.altText,
              "SEC2 Permissions fixture image"
            );
            assert.equal(request.body.expectedVersion, "7");
            const processed = await processProductImage(request.file.path, {
              declaredMimeType: request.file.mimetype,
            });
            assert.equal(processed.main.width, 8);
            const productId = "c1c8ee69-d241-4275-8a0f-b60622616120";
            const input = { ...request.body, file: request.file };
            await assert.rejects(
              service.addImage(productId, input),
              (error) => error === stopBeforeDatabase
            );
            await assert.rejects(
              service.addImage(productId, { ...input, altText: undefined }),
              {
                status: 422,
                code: "CATALOG_VALIDATION_ERROR",
              }
            );
          })();
          verification.then(
            () => response.end(),
            () => response.end()
          );
        });
      },
    },
    {
      countHttp() {
        requests += 1;
      },
    },
    { path: "/fixture-image", csrfToken: "synthetic-token", expectedVersion: 7 }
  );
  await verification;
  assert.equal(response.status, 200);
  assert.equal(requests, 1);
});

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
