import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../app.js";
import { createR2ImageStorageAdapters } from "../services/r2ImageStorageAdapter.js";

/* Adapter routing.
 *
 * Under R2 each image family gets its own namespace, and that partition is the
 * only thing standing between one family's cleanup sweeper -- which checks just
 * its own image table -- and an object another family still references. So the
 * wiring is a safety property, not plumbing: brand quietly receiving the
 * content adapter would reopen exactly the hazard the namespaces close. These
 * tests prove each service reaches the adapter it was given, by giving the four
 * adapters distinguishable responses and observing which one answers.
 */

const CLIENT_URL = "http://localhost:5173";
const AUTH_CONFIG = {
  bcryptCost: 12,
  cookieSameSite: "lax",
  cookieSecure: false,
  passwordTokenTtlMilliseconds: 3_600_000,
  rateLimitHmacKey: "12345678901234567890123456789012",
  sessionTtlMilliseconds: 28_800_000,
};
const IMAGE_ID = "00000000-0000-4000-8000-000000000001";
const KEY = `${IMAGE_ID}/main.webp`;

/* Every image read resolves a storage_key out of the database and then hands
   it to whichever adapter the service holds, so one permissive row is enough
   to make all four routes reach their adapter. */
const POOL = {
  async query() {
    return { rowCount: 1, rows: [{ storage_key: KEY, id: IMAGE_ID }] };
  },
};

function labelledAdapter(label, reads) {
  return {
    label,
    initialize: async () => {},
    put: async () => {},
    delete: async () => {},
    exists: async () => false,
    read: async (key) => {
      reads.push({ label, key });
      return Buffer.from(label);
    },
  };
}

async function withApp(overrides, callback) {
  const app = createApp({
    clientUrl: CLIENT_URL,
    pool: POOL,
    authConfig: AUTH_CONFIG,
    ...overrides,
  });
  const server = app.listen(0);
  await once(server, "listening");
  try {
    await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

const ROUTES = {
  catalog: (base) => `${base}/api/storefront/images/${IMAGE_ID}/main`,
  content: (base) => `${base}/api/storefront/content/images/${IMAGE_ID}/main`,
  brand: (base) => `${base}/api/storefront/brands/images/${IMAGE_ID}/main`,
  category: (base) =>
    `${base}/api/storefront/categories/images/${IMAGE_ID}/main`,
};

test("under R2 every image family reaches its own namespaced adapter", async () => {
  const reads = [];
  const adapters = {
    catalog: labelledAdapter("catalog", reads),
    content: labelledAdapter("content", reads),
    brand: labelledAdapter("brand", reads),
    category: labelledAdapter("category", reads),
  };

  await withApp(
    {
      imageStorage: adapters.catalog,
      contentImageStorage: adapters.content,
      brandImageStorage: adapters.brand,
      categoryImageStorage: adapters.category,
    },
    async (base) => {
      for (const family of ["catalog", "content", "brand", "category"]) {
        const response = await fetch(ROUTES[family](base));
        assert.equal(response.status, 200, `${family} route did not serve`);
        assert.equal(
          await response.text(),
          family,
          `${family} was served by the wrong adapter`
        );
      }
    }
  );

  assert.deepEqual(
    reads.map((entry) => entry.label),
    ["catalog", "content", "brand", "category"]
  );
  // The service passes a bare logical key; prefixing is the adapter's job.
  for (const entry of reads) assert.equal(entry.key, KEY);
});

test("brand and category never silently fall back to the content adapter", async () => {
  const reads = [];
  const content = labelledAdapter("content", reads);
  const brand = labelledAdapter("brand", reads);
  const category = labelledAdapter("category", reads);

  await withApp(
    {
      imageStorage: labelledAdapter("catalog", reads),
      contentImageStorage: content,
      brandImageStorage: brand,
      categoryImageStorage: category,
    },
    async (base) => {
      const brandBody = await (await fetch(ROUTES.brand(base))).text();
      const categoryBody = await (await fetch(ROUTES.category(base))).text();
      assert.equal(brandBody, "brand");
      assert.notEqual(brandBody, "content");
      assert.equal(categoryBody, "category");
      assert.notEqual(categoryBody, "content");
      assert.notEqual(categoryBody, "brand");
    }
  );

  assert.equal(
    reads.some((entry) => entry.label === "content"),
    false,
    "the content adapter served a request that was not content's"
  );
});

test("local mode keeps the existing single shared root for the content family", async () => {
  const reads = [];
  // Exactly what server.js passes under the local provider: no brand or
  // category adapter, so the defaults have to reproduce today's shared root.
  const shared = labelledAdapter("shared", reads);

  await withApp(
    {
      imageStorage: labelledAdapter("catalog", reads),
      contentImageStorage: shared,
    },
    async (base) => {
      for (const family of ["content", "brand", "category"]) {
        assert.equal(
          await (await fetch(ROUTES[family](base))).text(),
          "shared"
        );
      }
      assert.equal(await (await fetch(ROUTES.catalog(base))).text(), "catalog");
    }
  );

  assert.equal(
    reads.filter((entry) => entry.label === "shared").length,
    3,
    "content, brand and category should share one local adapter"
  );
});

test("the R2 builder hands each family a distinct prefix for one logical key", async () => {
  const sent = [];
  const client = {
    async send(command) {
      sent.push(command.input.Key);
      return {};
    },
  };
  const adapters = createR2ImageStorageAdapters({
    client,
    bucket: "cosmic-beauty-images",
  });
  for (const family of ["catalog", "content", "brand", "category"]) {
    await adapters[family].put(KEY, Buffer.from("x"));
  }
  assert.deepEqual(sent, [
    `catalog/${KEY}`,
    `content/${KEY}`,
    `brand/${KEY}`,
    `category/${KEY}`,
  ]);
  // Distinct prefixes are what make a cross-family delete unreachable rather
  // than merely unlikely, so duplication here would be a real defect.
  assert.equal(new Set(sent).size, 4);
});
