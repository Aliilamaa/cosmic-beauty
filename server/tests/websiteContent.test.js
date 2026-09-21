import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import {
  CONTENT_CTA_PATHS,
  CONTENT_POLICY_SLUGS,
  validateAbout,
  validateHomepage,
  validateImageFields,
  validatePolicy,
  validatePolicySlug,
} from "../utils/contentValidation.js";
import { processContentImage } from "../utils/imageProcessing.js";
import { createContentService } from "../services/contentService.js";
import { createStorefrontController } from "../controllers/storefrontController.js";
import { createPublicContentController } from "../controllers/publicContentController.js";
import { createContentImageService } from "../services/contentImageService.js";
import { createContentImageCleanupService } from "../services/contentImageCleanupService.js";

test("Website Content allow-lists are closed and stable", () => {
  assert.deepEqual(CONTENT_POLICY_SLUGS, [
    "delivery",
    "cancellation-refund",
    "privacy",
    "terms",
  ]);
  assert.deepEqual(CONTENT_CTA_PATHS, ["/", "/shop", "/about", "/track-order"]);
  assert.equal(validatePolicySlug("privacy"), "privacy");
  assert.throws(() => validatePolicySlug("custom"), {
    code: "CONTENT_POLICY_NOT_FOUND",
  });
});

test("Homepage validation normalizes multiline plain text and rejects unknown or unsafe input", () => {
  assert.deepEqual(
    validateHomepage({
      kicker: "  Curated\r\nlocally  ",
      heading: " Cosmic Beauty ",
      supportingText: null,
      ctaLabel: " Shop ",
      ctaPath: "/shop",
      expectedVersion: 0,
    }),
    {
      kicker: "Curated\nlocally",
      heading: "Cosmic Beauty",
      supportingText: null,
      ctaLabel: "Shop",
      ctaPath: "/shop",
      expectedVersion: 0,
    }
  );
  assert.throws(
    () =>
      validateHomepage({
        heading: "Heading",
        kicker: null,
        supportingText: null,
        ctaLabel: "Go",
        ctaPath: "https://example.test",
        expectedVersion: 0,
      }),
    { code: "INVALID_CONTENT" }
  );
  assert.throws(() => validateHomepage({ heading: "Heading", unknown: true }), {
    code: "INVALID_CONTENT",
  });
  assert.throws(
    () =>
      validateHomepage({
        heading: "Bad\u0000text",
        kicker: null,
        supportingText: null,
        ctaLabel: "Go",
        ctaPath: "/",
        expectedVersion: 0,
      }),
    { code: "INVALID_CONTENT" }
  );
});

test("About and policy validation keep markup-looking input as plain strings", () => {
  const about = validateAbout({
    heading: "About",
    body: "<script>alert('no')</script>\r\n<img onerror=bad>",
    expectedVersion: 4,
  });
  assert.equal(about.body, "<script>alert('no')</script>\n<img onerror=bad>");
  const policy = validatePolicy({
    title: "Privacy",
    body: "&lt;safe&gt;\nTerms",
    expectedVersion: 1,
  });
  assert.equal(policy.body, "&lt;safe&gt;\nTerms");
  assert.throws(
    () => validatePolicy({ title: "Privacy", body: " ", expectedVersion: 0 }),
    { code: "INVALID_CONTENT" }
  );
});

test("Image form validation accepts decorative alt text and strict versions", () => {
  assert.deepEqual(validateImageFields({ altText: "", expectedVersion: "2" }), {
    altText: "",
    expectedVersion: 2,
  });
  assert.throws(
    () => validateImageFields({ altText: "Image", expectedVersion: "2x" }),
    { code: "INVALID_CONTENT" }
  );
});

test("Content processing preserves catalog limits but uses content-specific errors", async () => {
  const input = await sharp({
    create: { width: 900, height: 600, channels: 3, background: "#8a2f63" },
  })
    .png()
    .toBuffer();
  const output = await processContentImage(input, {
    declaredMimeType: "image/png",
  });
  assert.equal(output.main.width, 900);
  assert.ok(output.main.byteSize <= 500 * 1024);
  assert.ok(output.thumbnail.width <= 480);
  assert.ok(output.thumbnail.byteSize <= 100 * 1024);
  await assert.rejects(
    processContentImage(Buffer.from("not an image"), {
      declaredMimeType: "image/jpeg",
    }),
    { code: "INVALID_CONTENT_IMAGE" }
  );
});

test("Public landing content pins null fallback and published policy order", async () => {
  const pool = {
    async query(sql) {
      if (sql.includes("content_homepage")) return { rows: [], rowCount: 0 };
      return {
        rows: [{ slug: "terms" }, { slug: "delivery" }, { slug: "outside" }],
        rowCount: 3,
      };
    },
  };
  const service = createContentService({ pool });
  assert.deepEqual(await service.getPublicLandingContent(), {
    homepage: null,
    publishedPolicySlugs: ["delivery", "terms"],
  });
});

test("Published policy slugs stay bounded by the approved allow-list", async () => {
  const queries = [];
  const pool = {
    async query(sql) {
      queries.push(sql);
      return {
        rows: [{ slug: "terms" }, { slug: "delivery" }, { slug: "outside" }],
        rowCount: 3,
      };
    },
  };
  const service = createContentService({ pool });
  // Narrower than getPublicLandingContent: one query, no homepage read.
  assert.deepEqual(await service.getPublishedPolicySlugs(), [
    "delivery",
    "terms",
  ]);
  assert.equal(queries.length, 1);
  // An unknown slug in the table can never reach a storefront footer.
  assert.ok(!queries.some((sql) => sql.includes("content_homepage")));
});

test("Shop, Product and Checkout payloads carry published policy slugs", async () => {
  const contentService = {
    getPublishedPolicySlugs: async () => ["delivery", "privacy"],
  };
  const controller = createStorefrontController({
    storefrontService: {
      getProducts: async () => ({ products: [], storeDetails: {} }),
      getProduct: async () => ({ product: { slug: "x" }, storeDetails: {} }),
    },
    cartService: { validateCheckout: async () => ({ items: [] }) },
    imageService: {},
    contentService,
  });

  for (const [handler, request] of [
    [controller.products, { query: {} }],
    [controller.product, { params: { slug: "x" } }],
    [controller.checkout, { body: {} }],
  ]) {
    let payload = null;
    const response = {
      set() {
        return this;
      },
      json(body) {
        payload = body;
      },
    };
    await handler(request, response, (error) => {
      throw error;
    });
    // The footer gets its links from the page's own payload, never a second
    // request.
    assert.deepEqual(payload.publishedPolicySlugs, ["delivery", "privacy"]);
  }
});

test("Storefront payloads degrade safely when content is unavailable", async () => {
  const controller = createStorefrontController({
    storefrontService: { getProducts: async () => ({ products: [] }) },
    cartService: {},
    imageService: {},
    contentService: null,
  });
  let payload = null;
  await controller.products(
    { query: {} },
    {
      set() {
        return this;
      },
      json(body) {
        payload = body;
      },
    },
    (error) => {
      throw error;
    }
  );
  assert.deepEqual(payload.publishedPolicySlugs, []);
});

test("Public policy reads expose only the approved projection", async () => {
  const pool = {
    async query() {
      return {
        rowCount: 1,
        rows: [
          {
            id: "private-id",
            slug: "privacy",
            version: 3,
            title: "Privacy",
            body: "Plain text",
            created_at: "2026-08-31T00:00:00.000Z",
            created_by_user_id: "private-actor",
            main_storage_key: "private-key",
          },
        ],
      };
    },
  };
  const policy = await createContentService({ pool }).getPublicPolicy(
    "privacy"
  );
  assert.deepEqual(Object.keys(policy), [
    "slug",
    "version",
    "title",
    "body",
    "createdAt",
  ]);
  assert.equal(JSON.stringify(policy).includes("private"), false);
});

test("Public policy links read the pinned immutable version, never the latest", async () => {
  const queries = [];
  const policy = {
    slug: "terms",
    version: 2,
    title: "Terms",
    body: "The text shown when consent was requested",
    created_at: "2026-09-01T00:00:00.000Z",
  };
  const service = createContentService({
    pool: {
      async query(sql, values) {
        queries.push({ sql, values });
        return { rows: [policy], rowCount: 1 };
      },
    },
  });
  const controller = createPublicContentController({ contentService: service });
  let payload;
  const headers = {};
  await controller.policy(
    { params: { slug: "terms" }, query: { version: "2" } },
    {
      set(key, value) {
        headers[key] = value;
        return this;
      },
      json(value) {
        payload = value;
      },
    },
    (error) => {
      throw error;
    }
  );
  assert.equal(payload.policy.version, 2);
  assert.equal(payload.policy.body, policy.body);
  assert.deepEqual(queries[0].values, ["terms", 2]);
  assert.match(queries[0].sql, /WHERE slug=\$1 AND version=\$2/);
  assert.equal(headers["Cache-Control"], "no-store");
});

test("Public policy version pins reject malformed or unpublished versions without latest fallback", async () => {
  const queries = [];
  const service = createContentService({
    pool: {
      async query(sql, values) {
        queries.push({ sql, values });
        return { rows: [], rowCount: 0 };
      },
    },
  });
  for (const version of [
    "",
    "0",
    "-1",
    "1.5",
    "1e2",
    "01",
    " 1",
    "9007199254740992",
    ["1"],
    {},
  ]) {
    await assert.rejects(service.getPublicPolicy("terms", version), {
      status: 404,
      code: "CONTENT_POLICY_VERSION_NOT_FOUND",
    });
  }
  assert.equal(queries.length, 0);
  await assert.rejects(service.getPublicPolicy("terms", "99"), {
    status: 404,
    code: "CONTENT_POLICY_VERSION_NOT_FOUND",
  });
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].values, ["terms", 99]);
  await assert.rejects(service.getPublicPolicy("terms"), {
    status: 404,
    code: "CONTENT_POLICY_UNPUBLISHED",
  });
});

test("Competing first Homepage save becomes a deterministic content conflict", async () => {
  const queries = [];
  const client = {
    async query(sql) {
      queries.push(sql);
      if (sql.includes("INSERT INTO content_homepage"))
        return { rowCount: 0, rows: [] };
      return { rowCount: 0, rows: [] };
    },
    release() {},
  };
  const pool = { connect: async () => client };
  await assert.rejects(
    createContentService({ pool }).saveHomepage(
      {
        kicker: null,
        heading: "Cosmic Beauty",
        supportingText: null,
        ctaLabel: "Shop",
        ctaPath: "/shop",
        expectedVersion: 0,
      },
      "00000000-0000-4000-8000-000000000001"
    ),
    { code: "CONTENT_CONFLICT", status: 409 }
  );
  assert.equal(queries.at(-1), "ROLLBACK");
});

test("Policy unique races map to CONTENT_CONFLICT without automatic retry", async () => {
  let insertAttempts = 0;
  const duplicate = Object.assign(new Error("duplicate"), { code: "23505" });
  const client = {
    async query(sql) {
      if (sql.includes("SELECT version")) return { rowCount: 0, rows: [] };
      if (sql.includes("INSERT INTO content_policies")) {
        insertAttempts += 1;
        throw duplicate;
      }
      return { rowCount: 0, rows: [] };
    },
    release() {},
  };
  await assert.rejects(
    createContentService({
      pool: { connect: async () => client },
    }).publishPolicy(
      "terms",
      { title: "Terms", body: "Terms body", expectedVersion: 0 },
      "00000000-0000-4000-8000-000000000001"
    ),
    { code: "CONTENT_CONFLICT" }
  );
  assert.equal(insertAttempts, 1);
});

test("Public content images are referenced-only and return generic missing errors", async () => {
  const storage = {
    initialize: async () => {},
    put: async () => {},
    read: async () => Buffer.from("image"),
    delete: async () => {},
    exists: async () => false,
  };
  const pool = { query: async () => ({ rowCount: 0, rows: [] }) };
  const service = createContentImageService({ pool, imageStorage: storage });
  await assert.rejects(
    service.readPublicImage("00000000-0000-4000-8000-000000000001", "main"),
    { code: "CONTENT_IMAGE_NOT_FOUND", status: 404 }
  );
  await assert.rejects(service.readPublicImage("../secret", "original"), {
    code: "CONTENT_IMAGE_NOT_FOUND",
    status: 404,
  });
});

/* Ambiguous COMMIT.
 *
 * A COMMIT whose acknowledgement never arrives still committed. The catch path
 * then runs over keys that are, by that point, named by a live row -- so
 * compensation has to consult durable state rather than assume the transaction
 * failed. These drive the real replace() path and make COMMIT itself reject,
 * which is exactly the shape of a connection lost at the worst moment. */
async function contentUpload() {
  return sharp({
    create: { width: 40, height: 40, channels: 3, background: "#402030" },
  })
    .png()
    .toBuffer();
}

function ambiguousCommitHarness({ committed, guardFails = false }) {
  const deleted = [];
  const poolQueries = [];
  const storedKeys = [];
  // What the durable guard sees AFTER the transaction settled. `committed`
  // decides whether the row the lost COMMIT wrote is actually there.
  const pool = {
    async query(sql, values) {
      poolQueries.push({ sql, values });
      if (sql.includes("FROM content_images")) {
        if (guardFails) throw new Error("connection terminated unexpectedly");
        return committed
          ? {
              rowCount: 1,
              rows: [
                {
                  main_storage_key: storedKeys[0],
                  thumbnail_storage_key: storedKeys[1],
                },
              ],
            }
          : { rowCount: 0, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    },
    async connect() {
      return {
        async query(sql) {
          if (sql === "COMMIT") {
            // The server committed; only the acknowledgement was lost.
            throw new Error("Connection terminated unexpectedly");
          }
          if (sql.includes("SELECT version")) {
            return { rowCount: 1, rows: [{ version: 3, image_id: null }] };
          }
          if (sql.includes("UPDATE content_homepage")) {
            return {
              rowCount: 1,
              rows: [{ version: 4, updated_at: new Date() }],
            };
          }
          return { rowCount: 0, rows: [] };
        },
        release() {},
      };
    },
  };
  const imageStorage = {
    initialize: async () => {},
    read: async () => Buffer.alloc(0),
    exists: async () => true,
    put: async (key) => {
      storedKeys.push(key);
    },
    delete: async (key) => {
      deleted.push(key);
    },
  };
  return {
    deleted,
    poolQueries,
    storedKeys,
    service: createContentImageService({ pool, imageStorage }),
  };
}

async function runAmbiguousReplace(harness) {
  await assert.rejects(() =>
    harness.service.replace(
      "homepage",
      { path: harness.upload, mimetype: "image/png" },
      { altText: "Hero", expectedVersion: 3 },
      "00000000-0000-4000-8000-000000000001"
    )
  );
}

test("A content image whose COMMIT landed survives the catch path", async () => {
  const harness = ambiguousCommitHarness({ committed: true });
  harness.upload = await contentUpload();
  await runAmbiguousReplace(harness);
  assert.equal(harness.storedKeys.length, 2, "both renditions were uploaded");
  assert.deepEqual(
    harness.deleted,
    [],
    "committed metadata must never be compensated away"
  );
  assert.equal(
    harness.poolQueries.some((entry) =>
      entry.sql.includes("DELETE FROM content_image_cleanup_queue")
    ),
    false,
    "keys that are still attached must stay owned by the queue"
  );
});

test("A content image whose COMMIT genuinely failed is still collected", async () => {
  const harness = ambiguousCommitHarness({ committed: false });
  harness.upload = await contentUpload();
  await runAmbiguousReplace(harness);
  assert.deepEqual(
    harness.deleted.slice().sort(),
    harness.storedKeys.slice().sort(),
    "an unattached upload is exactly what compensation is for"
  );
  const released = harness.poolQueries.find((entry) =>
    entry.sql.includes("DELETE FROM content_image_cleanup_queue")
  );
  assert.ok(released, "the queue releases keys once their objects are gone");
});

test("An unprovable content attachment deletes nothing and keeps the reservation", async () => {
  const harness = ambiguousCommitHarness({
    committed: false,
    guardFails: true,
  });
  harness.upload = await contentUpload();
  await runAmbiguousReplace(harness);
  assert.deepEqual(
    harness.deleted,
    [],
    "unprovable is not the same as unreferenced"
  );
  assert.equal(
    harness.poolQueries.some((entry) =>
      entry.sql.includes("DELETE FROM content_image_cleanup_queue")
    ),
    false,
    "the sweeper must keep owning keys whose status is unknown"
  );
});

test("Content cleanup deletes only due unreferenced queued keys", async () => {
  const deleted = [];
  const client = {
    async query(sql) {
      if (sql.includes("pg_try_advisory"))
        return { rows: [{ acquired: true }] };
      if (sql.includes("SELECT queue.storage_key")) {
        return {
          rows: [
            { storage_key: "00000000-0000-4000-8000-000000000001/main.webp" },
          ],
        };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const storage = {
    initialize: async () => {},
    put: async () => {},
    read: async () => Buffer.alloc(0),
    delete: async (key) => deleted.push(key),
    exists: async () => false,
  };
  const result = await createContentImageCleanupService({
    pool: { connect: async () => client },
    imageStorage: storage,
  }).runBatch();
  assert.deepEqual(deleted, ["00000000-0000-4000-8000-000000000001/main.webp"]);
  assert.equal(result.deletedKeys, 1);
  assert.equal(result.failures, 0);
});
