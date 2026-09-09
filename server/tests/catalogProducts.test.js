import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { createCatalogRoutes } from "../routes/catalogRoutes.js";
import { errorHandler } from "../middleware/errorHandler.js";
import { createCatalogProductService } from "../services/catalogProductService.js";
import { createRecommendationService } from "../services/recommendationService.js";
import { AppError } from "../utils/appError.js";
import {
  validateOptionType,
  validateProduct,
  validateQuickFacts,
  validateVariant,
} from "../utils/catalogValidation.js";

const PRODUCT_ID = "00000000-0000-4000-8000-000000000001";
const CLIENT_URL = "http://localhost:5173";

function maximumPayloads() {
  const id = (value) =>
      `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`,
    optionTypes = Array.from({ length: 5 }, (_unused, typeIndex) => ({
      id: id(typeIndex + 1),
      name: `${typeIndex}${"\u2728".repeat(159)}`,
      isActive: true,
      values: Array.from({ length: 100 }, (_value, valueIndex) => ({
        id: id(1_000 + typeIndex * 100 + valueIndex),
        value: `${String(valueIndex).padStart(3, "0")}${"\u2728".repeat(157)}`,
        isActive: true,
      })),
    })),
    variants = Array.from({ length: 500 }, (_unused, variantIndex) => ({
      id: id(10_000 + variantIndex),
      sku: `S${String(variantIndex).padStart(63, "0")}`,
      regularPriceCents: 2_147_483_647,
      salePriceCents: 2_147_483_646,
      lowStockThreshold: 2_147_483_647,
      isDefault: false,
      isActive: true,
      version: 2_147_483_647,
      optionValueIds: optionTypes.map(
        (type, typeIndex) =>
          type.values[
            Math.floor(variantIndex / 100 ** typeIndex) % type.values.length
          ].id
      ),
    }));
  return {
    product: {
      name: "Maximum product",
      slug: "maximum-product",
      description: "\u2728".repeat(10_000),
      ingredients: "\u2728".repeat(10_000),
      howToUse: "\u2728".repeat(10_000),
      warnings: "\u2728".repeat(10_000),
    },
    quickFacts: Array.from({ length: 20 }, () => ({
      label: "\u2728".repeat(80),
      value: "\u2728".repeat(500),
    })),
    configuration: { version: 1, optionTypes, variants },
  };
}

async function withCatalogParserServer(callback) {
  const received = [];
  const productService = {
    createProduct: async (body) => {
      received.push(body);
      return { id: PRODUCT_ID };
    },
    updateProduct: async (_id, body) => {
      received.push(body);
      return { id: PRODUCT_ID };
    },
    replaceConfiguration: async (_id, body) => {
      received.push(body);
      return { version: 2 };
    },
    replaceQuickFacts: async (_id, body) => {
      received.push(body);
      return { version: 2 };
    },
    deleteVariant: async (productId, variantId, body) => {
      received.push({ operation: "deleteVariant", productId, variantId, body });
      return { deletedVariantId: variantId, productVersion: 2 };
    },
    removeAllVariants: async (productId, body) => {
      received.push({ operation: "removeAllVariants", productId, body });
      return { removedVariantCount: 2, transferredQuantity: 3 };
    },
    deleteProduct: async (productId, body) => {
      received.push({ operation: "deleteProduct", productId, body });
      return { deletedProductId: productId };
    },
  };
  const unusedService = new Proxy({}, { get: () => async () => ({}) });
  const app = express();
  app.use(
    "/api/admin/catalog",
    createCatalogRoutes({
      categoryService: unusedService,
      brandService: unusedService,
      productService,
      imageService: unusedService,
      recommendationService: unusedService,
      authenticateAdmin(request, _response, next) {
        if (request.get("x-test-auth") !== "yes")
          return next(new AppError(401, "Unauthorized", "UNAUTHORIZED"));
        request.adminUser = {
          id: PRODUCT_ID,
          role: request.get("x-test-role") || "staff",
        };
        return next();
      },
      requireTrustedOrigin(request, _response, next) {
        return request.get("origin") === CLIENT_URL
          ? next()
          : next(new AppError(403, "Forbidden", "UNTRUSTED_ORIGIN"));
      },
      csrfProtection(request, _response, next) {
        return request.get("x-csrf-token") === "valid"
          ? next()
          : next(new AppError(403, "Forbidden", "INVALID_CSRF_TOKEN"));
      },
    })
  );
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await callback(`http://127.0.0.1:${server.address().port}`, received);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  }
}

function protectedHeaders(overrides = {}) {
  return {
    "content-type": "application/json",
    origin: CLIENT_URL,
    "x-test-auth": "yes",
    "x-test-role": "staff",
    "x-csrf-token": "valid",
    ...overrides,
  };
}

test("the approved maximum catalog payload remains within one MiB", () => {
  const payloads = maximumPayloads(),
    combined = {
      ...payloads.product,
      quickFacts: payloads.quickFacts,
      ...payloads.configuration,
    },
    bytes = Buffer.byteLength(JSON.stringify(combined));
  assert.doesNotThrow(() => validateProduct(payloads.product));
  assert.doesNotThrow(() => validateQuickFacts(payloads.quickFacts));
  assert.doesNotThrow(() =>
    payloads.configuration.optionTypes.forEach(validateOptionType)
  );
  assert.doesNotThrow(() =>
    payloads.configuration.variants.forEach(validateVariant)
  );
  assert.equal(
    new Set(
      payloads.configuration.variants.map((variant) =>
        [...variant.optionValueIds].sort().join(",")
      )
    ).size,
    500
  );
  assert.equal(bytes, 670_754);
  assert.ok(bytes > 100 * 1024);
  assert.ok(bytes <= 1024 * 1024);
});

test("only authenticated trusted CSRF-valid large catalog mutations reach the one MiB parser", async () => {
  await withCatalogParserServer(async (baseUrl, received) => {
    const payloads = maximumPayloads();
    const productResponse = await fetch(
      `${baseUrl}/api/admin/catalog/products`,
      {
        method: "POST",
        headers: protectedHeaders(),
        body: JSON.stringify(payloads.product),
      }
    );
    assert.equal(productResponse.status, 201);
    const configurationResponse = await fetch(
      `${baseUrl}/api/admin/catalog/products/${PRODUCT_ID}/configuration`,
      {
        method: "PUT",
        headers: protectedHeaders(),
        body: JSON.stringify(payloads.configuration),
      }
    );
    assert.equal(configurationResponse.status, 200);
    assert.equal(received.length, 2);

    const overOneMiB = JSON.stringify({ value: "x".repeat(1024 * 1024) });
    const oversized = await fetch(`${baseUrl}/api/admin/catalog/products`, {
      method: "POST",
      headers: protectedHeaders(),
      body: overOneMiB,
    });
    assert.equal(oversized.status, 413);
    assert.deepEqual(await oversized.json(), {
      status: "error",
      message: "Request body is too large",
    });

    const blockedCases = [
      protectedHeaders({ "x-test-auth": "no" }),
      protectedHeaders({ "x-test-role": "customer" }),
      protectedHeaders({ origin: "https://foreign.example" }),
      protectedHeaders({ "x-csrf-token": "invalid" }),
    ];
    for (const headers of blockedCases) {
      const response = await fetch(`${baseUrl}/api/admin/catalog/products`, {
        method: "POST",
        headers,
        body: overOneMiB,
      });
      assert.ok([401, 403].includes(response.status));
      assert.notEqual(response.status, 413);
    }
    assert.equal(received.length, 2);

    const standardCatalogMutation = await fetch(
      `${baseUrl}/api/admin/catalog/products/${PRODUCT_ID}/quick-facts`,
      {
        method: "PUT",
        headers: protectedHeaders(),
        body: JSON.stringify({ quickFacts: "x".repeat(110_000) }),
      }
    );
    assert.equal(standardCatalogMutation.status, 413);
  });
});

test("catalog deletion and Remove all variants are Admin-only protected JSON mutations", async () => {
  await withCatalogParserServer(async (baseUrl, received) => {
    const variantId = "00000000-0000-4000-8000-000000000002",
      productPath = `${baseUrl}/api/admin/catalog/products/${PRODUCT_ID}`,
      variantPath = `${productPath}/variants/${variantId}`,
      removeAllPath = `${productPath}/variants/remove-all`,
      body = JSON.stringify({ version: 1, productVersion: 1 });

    for (const [path, method] of [
      [productPath, "DELETE"],
      [variantPath, "DELETE"],
      [removeAllPath, "POST"],
    ]) {
      const staff = await fetch(path, {
        method,
        headers: protectedHeaders(),
        body,
      });
      assert.equal(staff.status, 403);
    }
    assert.equal(received.length, 0);

    const variant = await fetch(variantPath, {
      method: "DELETE",
      headers: protectedHeaders({ "x-test-role": "admin" }),
      body,
    });
    assert.equal(variant.status, 200);
    const removeAllBody = {
      version: 2,
      productSku: "NORMAL-01",
      confirmRemoval: true,
    };
    const removeAll = await fetch(removeAllPath, {
      method: "POST",
      headers: protectedHeaders({ "x-test-role": "admin" }),
      body: JSON.stringify(removeAllBody),
    });
    assert.equal(removeAll.status, 200);
    const product = await fetch(productPath, {
      method: "DELETE",
      headers: protectedHeaders({ "x-test-role": "admin" }),
      body: JSON.stringify({ version: 1 }),
    });
    assert.equal(product.status, 200);
    assert.deepEqual(received, [
      {
        operation: "deleteVariant",
        productId: PRODUCT_ID,
        variantId,
        body: { version: 1, productVersion: 1 },
      },
      {
        operation: "removeAllVariants",
        productId: PRODUCT_ID,
        body: removeAllBody,
      },
      {
        operation: "deleteProduct",
        productId: PRODUCT_ID,
        body: { version: 1 },
      },
    ]);

    const untrusted = await fetch(productPath, {
      method: "DELETE",
      headers: protectedHeaders({ origin: "https://foreign.example" }),
      body: JSON.stringify({ version: 1 }),
    });
    assert.equal(untrusted.status, 403);
    assert.equal(received.length, 3);
  });
});

test("catalog deadlocks are returned as controlled retry conflicts", async () => {
  const client = {
    query: async (sql) => {
      if (sql.startsWith("INSERT INTO catalog_products")) {
        const error = new Error("synthetic deadlock");
        error.code = "40P01";
        throw error;
      }
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  await assert.rejects(
    createCatalogProductService({
      pool: { connect: async () => client },
    }).createProduct({ name: "Moon Cream", slug: "moon-cream" }, PRODUCT_ID),
    (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "PRODUCT_CONCURRENCY_CONFLICT");
      return true;
    }
  );
});

test("product creation generates a locked unique slug and ignores a supplied Admin slug", async () => {
  let insertedValues;
  const statements = [];
  const events = [];
  const client = {
    async query(sql, values) {
      statements.push(sql);
      if (["BEGIN", "COMMIT"].includes(sql)) return { rows: [] };
      if (sql.includes("pg_advisory_xact_lock")) return { rows: [{}] };
      if (sql.includes("SELECT normalized_slug slug"))
        return {
          rows: [{ slug: "moon-cream" }, { slug: "moon-cream-2" }],
        };
      if (sql.includes("INSERT INTO catalog_products")) {
        insertedValues = values;
        return {
          rowCount: 1,
          rows: [
            {
              id: values[0],
              name: values[1],
              slug: values[2],
              status: "draft",
              is_featured: false,
              version: 1,
            },
          ],
        };
      }
      if (sql.includes("INSERT INTO audit_events")) return { rowCount: 1 };
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    release() {},
  };
  const product = await createCatalogProductService({
    pool: { connect: async () => client },
    realtimePublisher: {
      publishAdmin: (type, data) =>
        events.push({ type, data, afterCommit: statements.at(-1) }),
      publishPublic: (type, data) =>
        events.push({ type, data, afterCommit: statements.at(-1) }),
    },
  }).createProduct(
    { name: "Moon Cream", slug: "admin-supplied-slug" },
    PRODUCT_ID
  );

  assert.equal(insertedValues[2], "moon-cream-3");
  assert.equal(product.slug, "moon-cream-3");
  assert.deepEqual(events, [
    {
      type: "product.updated",
      data: { entityId: product.id, version: 1 },
      afterCommit: "COMMIT",
    },
    {
      type: "product.storefront_changed",
      data: { entityId: product.id, version: 1 },
      afterCommit: "COMMIT",
    },
  ]);
});

test("database SKU conflicts return stable safe field metadata", async () => {
  const events = [];
  const client = {
    async query(sql) {
      if (["BEGIN", "ROLLBACK"].includes(sql)) return { rows: [] };
      if (sql.includes("pg_advisory_xact_lock")) return { rows: [{}] };
      if (sql.includes("SELECT normalized_slug slug")) return { rows: [] };
      if (sql.includes("INSERT INTO catalog_products")) {
        const error = new Error("synthetic unique violation");
        error.code = "23505";
        error.constraint = "catalog_skus_pkey";
        throw error;
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    release() {},
  };

  await assert.rejects(
    createCatalogProductService({
      pool: { connect: async () => client },
      realtimePublisher: {
        publishAdmin: (...args) => events.push(args),
        publishPublic: (...args) => events.push(args),
      },
    }).createProduct(
      { name: "Moon Cream", sellableMode: "simple", simpleSku: "MOON-01" },
      PRODUCT_ID
    ),
    (error) => {
      assert.equal(error.code, "SKU_CONFLICT");
      assert.equal(error.message, "SKU ‘MOON-01’ is already in use.");
      assert.deepEqual(error.details.fields, [
        {
          field: "simpleSku",
          entity: "product",
          entityId: error.details.fields[0].entityId,
          message: "SKU ‘MOON-01’ is already in use.",
        },
      ]);
      assert.doesNotMatch(error.message, /catalog_skus_pkey/);
      return true;
    }
  );
  assert.deepEqual(events, []);
});

test("product rename keeps the established slug stable", async () => {
  let updateSql = "";
  const statements = [];
  const events = [];
  const current = {
    id: PRODUCT_ID,
    name: "Moon Cream",
    slug: "moon-cream",
    status: "draft",
    version: 1,
    sellable_mode: "simple",
    base_price_cents: null,
    simple_sku: null,
    simple_sale_price_cents: null,
    simple_low_stock_threshold: null,
    is_featured: false,
  };
  const client = {
    async query(sql, values) {
      statements.push(sql);
      if (["BEGIN", "COMMIT"].includes(sql) || sql.startsWith("SET "))
        return { rows: [] };
      if (sql.includes("SELECT * FROM catalog_products"))
        return { rowCount: 1, rows: [current] };
      if (sql.includes("SELECT count(*)::integer count FROM product_variants"))
        return { rowCount: 1, rows: [{ count: 0 }] };
      if (sql.includes("UPDATE catalog_products")) {
        updateSql = sql;
        return {
          rowCount: 1,
          rows: [{ ...current, name: values[1], version: 2 }],
        };
      }
      if (sql.includes("FROM product_variants"))
        return { rowCount: 0, rows: [] };
      if (sql.includes("INSERT INTO audit_events")) return { rowCount: 1 };
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    release() {},
  };
  const product = await createCatalogProductService({
    pool: { connect: async () => client },
    realtimePublisher: {
      publishAdmin: (type, data) =>
        events.push({ type, data, afterCommit: statements.at(-1) }),
      publishPublic: (type, data) =>
        events.push({ type, data, afterCommit: statements.at(-1) }),
    },
  }).updateProduct(
    PRODUCT_ID,
    { name: "Renamed Cream", slug: "attempted-change", version: 1 },
    PRODUCT_ID
  );

  assert.doesNotMatch(updateSql, /\bslug\s*=/i);
  assert.equal(product.name, "Renamed Cream");
  assert.equal(product.slug, "moon-cream");
  assert.deepEqual(events, [
    {
      type: "product.updated",
      data: { entityId: PRODUCT_ID, version: 2 },
      afterCommit: "COMMIT",
    },
    {
      type: "inventory.updated",
      data: { entityId: PRODUCT_ID },
      afterCommit: "COMMIT",
    },
    {
      type: "product.storefront_changed",
      data: { entityId: PRODUCT_ID, version: 2 },
      afterCommit: "COMMIT",
    },
  ]);
});

test("Similar Products has a fixed database limit of six", async () => {
  let statement = "";
  const pool = {
    query: async (sql) => {
      statement = sql;
      return {
        rows: Array.from({ length: 6 }, (_, i) => ({
          id: String(i),
          name: `Product ${i}`,
          slug: `product-${i}`,
          brand_name: "Brand",
          category_name: "Makeup",
        })),
      };
    },
  };
  const products = await createRecommendationService({
    pool,
  }).getSimilarProducts(PRODUCT_ID);
  assert.equal(products.length, 6);
  assert.match(statement, /LIMIT 6/);
  assert.doesNotMatch(statement, /LIMIT 12/);
});

test("product listing defaults to non-Archived and returns filterable pagination summaries", async () => {
  let statement = "";
  let parameters;
  const pool = {
    query: async (sql, values) => {
      statement = sql;
      parameters = values;
      return {
        rows: [
          {
            id: PRODUCT_ID,
            name: "Moon Cream",
            slug: "moon-cream",
            status: "draft",
            version: 1,
            is_featured: true,
            image_count: 1,
            primary_image_id: "00000000-0000-4000-8000-000000000009",
            primary_image_version: 4,
            primary_image_alt_text: "Moon jar",
            variant_count: 2,
            minimum_price_cents: 1000,
            maximum_price_cents: 2000,
            on_hand_quantity: 8,
            reserved_quantity: 2,
            available_quantity: 6,
            has_low_stock: false,
            total_count: 11,
          },
        ],
      };
    },
  };
  const result = await createCatalogProductService({ pool }).listProducts({
    search: "moon",
    featured: "true",
    stockState: "in_stock",
    page: "2",
    pageSize: "5",
  });
  assert.match(statement, /product\.status<>'archived'/);
  assert.match(statement, /variant_count/);
  assert.match(statement, /minimum_price_cents/);
  assert.match(statement, /image_summary\.primary_image_id/);
  assert.match(statement, /image_summary\.primary_image_version/);
  assert.match(statement, /image_summary\.primary_image_alt_text/);
  assert.match(statement, /HAVING product\.sellable_mode='configurable'/);
  assert.match(statement, /LIMIT \$3 OFFSET \$4/);
  assert.deepEqual(parameters, ["%moon%", true, 5, 5]);
  assert.equal(result.products[0].stockState, "in_stock");
  assert.deepEqual(result.products[0].primaryImage, {
    id: "00000000-0000-4000-8000-000000000009",
    version: 4,
    altText: "Moon jar",
  });
  assert.deepEqual(result.pagination, {
    page: 2,
    pageSize: 5,
    total: 11,
    totalPages: 3,
  });
});

test("product stock summaries distinguish all-unavailable Sold Out from any low active variant", async () => {
  const rows = [
    {
      id: PRODUCT_ID,
      name: "Sold Out Product",
      slug: "sold-out-product",
      status: "active",
      version: 1,
      available_quantity: 0,
      has_low_stock: false,
      total_count: 2,
    },
    {
      id: "00000000-0000-4000-8000-000000000002",
      name: "Mixed Product",
      slug: "mixed-product",
      status: "active",
      version: 1,
      available_quantity: 9,
      has_low_stock: true,
      total_count: 2,
    },
  ];
  const pool = { query: async () => ({ rows, rowCount: rows.length }) };
  const result = await createCatalogProductService({ pool }).listProducts();
  assert.equal(result.products[0].stockState, "sold_out");
  assert.equal(result.products[1].stockState, "low_stock");
  assert.equal(result.products[1].availableQuantity, 9);
});

test("product pagination keeps the total when a requested page is empty", async () => {
  let calls = 0;
  const pool = {
    query: async () => {
      calls += 1;
      return calls === 1
        ? { rows: [], rowCount: 0 }
        : { rows: [{ total: 26 }], rowCount: 1 };
    },
  };
  const result = await createCatalogProductService({ pool }).listProducts({
    page: 3,
    pageSize: 25,
  });
  assert.deepEqual(result.products, []);
  assert.deepEqual(result.pagination, {
    page: 3,
    pageSize: 25,
    total: 26,
    totalPages: 2,
  });
});

test("activation returns one safe field-oriented error containing every missing requirement", async () => {
  const product = {
    id: PRODUCT_ID,
    name: "Incomplete Draft",
    slug: "incomplete-draft",
    brand_id: null,
    category_id: null,
    description: null,
    status: "draft",
    version: 1,
  };
  let released = false;
  const client = {
    query: async (sql) => {
      if (sql === "BEGIN" || sql === "ROLLBACK") return { rows: [] };
      if (sql.includes("SELECT * FROM catalog_products"))
        return { rows: [product], rowCount: 1 };
      if (sql.includes("FROM product_images"))
        return { rows: [{ count: 0 }], rowCount: 1 };
      if (sql.includes("FROM product_option_types"))
        return { rows: [{ count: 0 }], rowCount: 1 };
      if (sql.includes("FROM product_variants"))
        return { rows: [], rowCount: 0 };
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    release: () => {
      released = true;
    },
  };
  const service = createCatalogProductService({
    pool: { connect: async () => client },
  });
  await assert.rejects(
    service.transitionProduct(PRODUCT_ID, "activate", 1, PRODUCT_ID),
    (error) => {
      assert.equal(error.code, "PRODUCT_ACTIVATION_INCOMPLETE");
      assert.deepEqual(
        error.details.fields.map(({ field }) => field),
        ["brandId", "categoryId", "description", "images", "variants"]
      );
      return true;
    }
  );
  assert.equal(released, true);
});

test("product aggregate keeps Archived Complete-the-Look relations visible for removal", async () => {
  let completeLookStatement = "";
  const pool = {
    query: async (sql) => {
      if (sql.includes("FROM product_complete_look")) {
        completeLookStatement = sql;
        return {
          rows: [
            {
              id: "00000000-0000-4000-8000-000000000009",
              name: "Archived Companion",
              status: "archived",
              display_order: 0,
              primary_image_id: "00000000-0000-4000-8000-000000000008",
              primary_image_alt_text: "Companion thumbnail",
              primary_image_version: 3,
            },
          ],
        };
      }
      if (sql.includes("FROM catalog_products product"))
        return {
          rows: [
            {
              id: PRODUCT_ID,
              name: "Moon Cream",
              slug: "moon-cream",
              status: "draft",
              is_featured: false,
              version: 1,
            },
          ],
          rowCount: 1,
        };
      return { rows: [], rowCount: 0 };
    },
  };
  const aggregate = await createCatalogProductService({ pool }).getProduct(
    PRODUCT_ID
  );
  assert.equal(aggregate.completeLook[0].status, "archived");
  assert.deepEqual(aggregate.completeLook[0].primaryImage, {
    id: "00000000-0000-4000-8000-000000000008",
    altText: "Companion thumbnail",
    version: 3,
  });
  assert.match(completeLookStatement, /LEFT JOIN LATERAL/);
  assert.doesNotMatch(completeLookStatement, /status<>'archived'/);
});

test("product service exposes retained separate variant lifecycle operations", () => {
  const service = createCatalogProductService({ pool: {} });
  assert.equal(typeof service.createVariant, "function");
  assert.equal(typeof service.updateVariant, "function");
  assert.equal(typeof service.setVariantActive, "function");
  assert.equal(typeof service.removeAllVariants, "function");
});

function guardedTransactionClient(respond) {
  let queryInFlight = false;
  return {
    async query(sql, values) {
      if (queryInFlight) {
        throw new Error("Transaction client queries must not overlap");
      }
      queryInFlight = true;
      try {
        await new Promise((resolve) => setImmediate(resolve));
        return respond(sql, values);
      } finally {
        queryInFlight = false;
      }
    },
    release() {},
  };
}

test("product activation checks query a transaction client sequentially", async () => {
  const client = guardedTransactionClient((sql) => {
    if (["BEGIN", "ROLLBACK"].includes(sql)) return { rows: [] };
    if (sql.includes("SELECT * FROM catalog_products"))
      return {
        rows: [
          {
            id: PRODUCT_ID,
            status: "draft",
            version: 1,
            brand_id: null,
            category_id: null,
          },
        ],
        rowCount: 1,
      };
    if (sql.includes("count(*)::integer count FROM product_images"))
      return { rows: [{ count: 0 }], rowCount: 1 };
    if (sql.includes("count(*)::integer count FROM product_option_types"))
      return { rows: [{ count: 0 }], rowCount: 1 };
    if (sql.includes("FROM product_variants variant"))
      return { rows: [], rowCount: 0 };
    throw new Error(`Unexpected activation SQL: ${sql}`);
  });
  await assert.rejects(
    createCatalogProductService({
      pool: { connect: async () => client },
    }).transitionProduct(PRODUCT_ID, "activate", 1, PRODUCT_ID),
    (error) => error.code === "PRODUCT_ACTIVATION_INCOMPLETE"
  );
});

const CUSTOM_SET_BRAND_ID = "00000000-0000-4000-8000-000000000010";
const CUSTOM_SET_CATEGORY_ID = "00000000-0000-4000-8000-000000000011";

function customSetActivationClient(groups) {
  const product = {
    id: PRODUCT_ID,
    name: "Build Your Wellness Set",
    slug: "build-your-wellness-set",
    brand_id: CUSTOM_SET_BRAND_ID,
    category_id: CUSTOM_SET_CATEGORY_ID,
    description: "Choose a complete wellness set.",
    base_price_cents: null,
    sellable_mode: "simple",
    set_type: "custom",
    simple_sku: null,
    simple_sale_price_cents: null,
    simple_low_stock_threshold: null,
    status: "draft",
    version: 1,
  };
  let activated = false;
  const rows = groups.flatMap((group, groupOrder) =>
    group.choices.map((choice, choiceOrder) => ({
      group_id: `00000000-0000-4000-8000-${String(100 + groupOrder).padStart(12, "0")}`,
      group_name: group.name,
      required_quantity: group.requiredQuantity,
      group_order: groupOrder,
      component_sku: choice.sku,
      choice_order: choiceOrder,
      component_product_id: `00000000-0000-4000-8000-${String(200 + groupOrder * 10 + choiceOrder).padStart(12, "0")}`,
      variant_id: null,
      product_id: `00000000-0000-4000-8000-${String(200 + groupOrder * 10 + choiceOrder).padStart(12, "0")}`,
      product_name: choice.productName,
      product_status: "active",
      component_set_type: "none",
      component_sellable_mode: "simple",
      variant_is_active: null,
      regular_price_cents: 1900,
      sale_price_cents: null,
      available_quantity: choice.availableQuantity,
      option_values: [],
      primary_image_id: null,
    }))
  );
  const client = guardedTransactionClient((sql) => {
    if (["BEGIN", "ROLLBACK", "COMMIT"].includes(sql)) return { rows: [] };
    if (sql.includes("SELECT * FROM catalog_products"))
      return { rows: [product], rowCount: 1 };
    if (sql.includes("FROM catalog_brands"))
      return { rows: [{ is_active: true }], rowCount: 1 };
    if (sql.includes("FROM catalog_categories category"))
      return {
        rows: [{ is_active: true, parent_is_active: true }],
        rowCount: 1,
      };
    if (sql.includes("count(*)::integer count FROM product_images"))
      return { rows: [{ count: 1 }], rowCount: 1 };
    if (sql.includes("count(*)::integer count FROM product_option_types"))
      return { rows: [{ count: 0 }], rowCount: 1 };
    if (sql.includes("FROM product_variants variant"))
      return { rows: [], rowCount: 0 };
    if (sql.includes("FROM custom_set_component_groups group_row"))
      return { rows, rowCount: rows.length };
    if (
      sql.includes("UPDATE catalog_products") &&
      sql.includes("SET status=")
    ) {
      activated = true;
      return {
        rows: [{ ...product, status: "active", version: 2 }],
        rowCount: 1,
      };
    }
    if (sql === "SET CONSTRAINTS ALL IMMEDIATE") return { rows: [] };
    if (sql.includes("INSERT INTO audit_events")) return { rows: [] };
    throw new Error(`Unexpected Custom Set activation SQL: ${sql}`);
  });
  return { client, wasActivated: () => activated };
}

test("Custom Set activation requires one individually sufficient SKU per group", async (t) => {
  const plentifulGroup = {
    name: "Apple Cider Vinegar Gummies",
    requiredQuantity: 1,
    choices: [
      {
        sku: "ACV-GUMMIES",
        productName: "Apple Cider Vinegar Gummies",
        availableQuantity: 20,
      },
    ],
  };
  const cases = [
    {
      name: "required 5, available 3 is rejected",
      requiredQuantity: 5,
      choices: [
        {
          sku: "MAGNESIUM",
          productName: "Magnesium Glycinate Gummies",
          availableQuantity: 3,
        },
      ],
      allowed: false,
      message:
        "Magnesium Glycinate Gummies requires 5 units per set, but only 3 are currently available.",
    },
    {
      name: "required 5, available 5 is allowed",
      requiredQuantity: 5,
      choices: [
        {
          sku: "MAGNESIUM",
          productName: "Magnesium Glycinate Gummies",
          availableQuantity: 5,
        },
      ],
      allowed: true,
    },
    {
      name: "required 5, available 12 is allowed",
      requiredQuantity: 5,
      choices: [
        {
          sku: "MAGNESIUM",
          productName: "Magnesium Glycinate Gummies",
          availableQuantity: 12,
        },
      ],
      allowed: true,
    },
    {
      name: "alternative stocks 1 and 5 allow a requirement of 2",
      requiredQuantity: 2,
      choices: [
        {
          sku: "MAGNESIUM-SMALL",
          productName: "Magnesium Small",
          availableQuantity: 1,
        },
        {
          sku: "MAGNESIUM-LARGE",
          productName: "Magnesium Large",
          availableQuantity: 5,
        },
      ],
      allowed: true,
    },
    {
      name: "alternative stocks 1 and 0 do not combine for a requirement of 2",
      requiredQuantity: 2,
      choices: [
        {
          sku: "MAGNESIUM-SMALL",
          productName: "Magnesium Small",
          availableQuantity: 1,
        },
        {
          sku: "MAGNESIUM-LARGE",
          productName: "Magnesium Large",
          availableQuantity: 0,
        },
      ],
      allowed: false,
    },
  ];

  for (const scenario of cases)
    await t.test(scenario.name, async () => {
      const fixture = customSetActivationClient([
        plentifulGroup,
        {
          name: "Magnesium Glycinate Gummies",
          requiredQuantity: scenario.requiredQuantity,
          choices: scenario.choices,
        },
      ]);
      const activation = createCatalogProductService({
        pool: { connect: async () => fixture.client },
      }).transitionProduct(PRODUCT_ID, "activate", 1, PRODUCT_ID);
      if (scenario.allowed) {
        const result = await activation;
        assert.equal(result.status, "active");
        assert.equal(fixture.wasActivated(), true);
      } else {
        await assert.rejects(activation, (error) => {
          assert.equal(error.code, "PRODUCT_ACTIVATION_INCOMPLETE");
          assert.equal(error.status, 409);
          assert.ok(
            error.details.fields.some(
              ({ field, message }) =>
                field === "setComponents" &&
                (!scenario.message || message === scenario.message)
            )
          );
          return true;
        });
        assert.equal(fixture.wasActivated(), false);
      }
    });
});

test("an understocked Custom Set configuration can still be saved as Draft", async () => {
  const groupRows = [
    {
      group_id: "00000000-0000-4000-8000-000000000101",
      group_name: "Apple Cider Vinegar Gummies",
      required_quantity: 1,
      group_order: 0,
      component_sku: "ACV-GUMMIES",
      choice_order: 0,
      component_product_id: "00000000-0000-4000-8000-000000000201",
      product_id: "00000000-0000-4000-8000-000000000201",
      product_name: "Apple Cider Vinegar Gummies",
      product_status: "active",
      component_set_type: "none",
      component_sellable_mode: "simple",
      regular_price_cents: 1700,
      available_quantity: 3,
      option_values: [],
    },
    {
      group_id: "00000000-0000-4000-8000-000000000102",
      group_name: "Magnesium Glycinate Gummies",
      required_quantity: 5,
      group_order: 1,
      component_sku: "MAGNESIUM",
      choice_order: 0,
      component_product_id: "00000000-0000-4000-8000-000000000202",
      product_id: "00000000-0000-4000-8000-000000000202",
      product_name: "Magnesium Glycinate Gummies",
      product_status: "active",
      component_set_type: "none",
      component_sellable_mode: "simple",
      regular_price_cents: 1900,
      available_quantity: 3,
      option_values: [],
    },
  ];
  const client = guardedTransactionClient((sql) => {
    if (["BEGIN", "COMMIT"].includes(sql)) return { rows: [] };
    if (sql.includes("SELECT * FROM catalog_products"))
      return {
        rows: [
          {
            id: PRODUCT_ID,
            version: 1,
            status: "draft",
            sellable_mode: "simple",
          },
        ],
        rowCount: 1,
      };
    if (sql.includes("FROM product_option_types") && sql.includes("invalid"))
      return { rows: [{ invalid: false }], rowCount: 1 };
    if (sql.includes("FROM simple_inventory_levels"))
      return { rows: [], rowCount: 0 };
    if (sql.includes("FROM catalog_skus registry") && sql.includes("eligible"))
      return {
        rows: groupRows.map((row) => ({
          component_sku: row.component_sku,
          product_id: row.product_id,
          variant_id: null,
          product_name: row.product_name,
          component_set_type: "none",
          eligible: true,
        })),
        rowCount: groupRows.length,
      };
    if (sql.includes("FROM custom_set_component_groups group_row"))
      return { rows: groupRows, rowCount: groupRows.length };
    if (
      sql.startsWith("DELETE FROM custom_set_") ||
      sql.includes("INSERT INTO custom_set_")
    )
      return { rows: [], rowCount: 1 };
    if (sql.includes("UPDATE catalog_products SET set_type="))
      return { rows: [{ version: 2, set_type: "custom" }], rowCount: 1 };
    if (sql === "SET CONSTRAINTS ALL IMMEDIATE") return { rows: [] };
    if (sql.includes("INSERT INTO audit_events")) return { rows: [] };
    throw new Error(`Unexpected Draft Custom Set SQL: ${sql}`);
  });
  const result = await createCatalogProductService({
    pool: { connect: async () => client },
  }).replaceSetConfiguration(
    PRODUCT_ID,
    {
      version: 1,
      setType: "custom",
      pricing: { mode: "automatic" },
      groups: [
        {
          id: groupRows[0].group_id,
          name: groupRows[0].group_name,
          requiredQuantity: 1,
          choices: [{ sku: groupRows[0].component_sku }],
        },
        {
          id: groupRows[1].group_id,
          name: groupRows[1].group_name,
          requiredQuantity: 5,
          choices: [{ sku: groupRows[1].component_sku }],
        },
      ],
    },
    PRODUCT_ID
  );
  assert.deepEqual(result, { version: 2, setType: "custom" });
});

test("configuration fixture reads query a transaction client sequentially", async () => {
  const optionTypeId = "00000000-0000-4000-8000-000000000002";
  const client = guardedTransactionClient((sql) => {
    if (["BEGIN", "ROLLBACK"].includes(sql)) return { rows: [] };
    if (sql.includes("SELECT * FROM catalog_products"))
      return {
        rows: [
          {
            status: "draft",
            version: 1,
            base_price_cents: 100,
            sellable_mode: "configurable",
          },
        ],
        rowCount: 1,
      };
    if (sql.includes("SELECT * FROM product_option_types"))
      return {
        rows: [{ id: optionTypeId, product_id: PRODUCT_ID.replace(/1$/, "9") }],
        rowCount: 1,
      };
    if (sql.includes("FROM product_option_values value"))
      return { rows: [], rowCount: 0 };
    if (sql.includes("SELECT * FROM product_variants"))
      return { rows: [], rowCount: 0 };
    throw new Error(`Unexpected configuration SQL: ${sql}`);
  });
  await assert.rejects(
    createCatalogProductService({
      pool: { connect: async () => client },
    }).replaceConfiguration(
      PRODUCT_ID,
      {
        version: 1,
        optionTypes: [{ id: optionTypeId, name: "Color", values: [] }],
        variants: [],
      },
      PRODUCT_ID
    ),
    /does not belong to this product/i
  );
});

test("configuration rejects a 501st active variant before database access", async () => {
  let connected = false;
  const variants = Array.from({ length: 501 }, (_unused, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    sku: `SKU-${index}`,
    regularPriceCents: 100,
    isActive: true,
    version: 1,
    optionValueIds: [],
  }));
  await assert.rejects(
    createCatalogProductService({
      pool: {
        connect: async () => {
          connected = true;
          throw new Error("must not connect");
        },
      },
    }).replaceConfiguration(
      PRODUCT_ID,
      { version: 1, optionTypes: [], variants },
      PRODUCT_ID
    ),
    /at most 500 active variants/
  );
  assert.equal(connected, false);
});

test("variant creation and reactivation fail cleanly at 500 active variants", async () => {
  function clientFor(mode) {
    return {
      async query(sql) {
        if (["BEGIN", "ROLLBACK"].includes(sql)) return { rows: [] };
        if (sql.includes("SELECT status,version,base_price_cents"))
          return {
            rows: [
              {
                status: "draft",
                version: 1,
                base_price_cents: 100,
                sellable_mode: "configurable",
              },
            ],
            rowCount: 1,
          };
        if (sql.includes("SELECT is_active FROM product_variants"))
          return { rows: [{ is_active: false }], rowCount: 1 };
        if (sql.includes("count(*)::integer count FROM product_variants"))
          return { rows: [{ count: 500 }], rowCount: 1 };
        throw new Error(`Unexpected ${mode} SQL: ${sql}`);
      },
      release() {},
    };
  }
  const variant = {
    sku: "LIMIT-501",
    regularPriceCents: 100,
    isActive: true,
    productVersion: 1,
    optionValueIds: [],
  };
  await assert.rejects(
    createCatalogProductService({
      pool: { connect: async () => clientFor("create") },
    }).createVariant(PRODUCT_ID, variant, PRODUCT_ID),
    (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "PRODUCT_VARIANT_LIMIT");
      return true;
    }
  );
  await assert.rejects(
    createCatalogProductService({
      pool: { connect: async () => clientFor("reactivate") },
    }).setVariantActive(
      PRODUCT_ID,
      "00000000-0000-4000-8000-000000000002",
      true,
      { version: 1, productVersion: 1 },
      PRODUCT_ID
    ),
    (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "PRODUCT_VARIANT_LIMIT");
      return true;
    }
  );
});

test("Set SKU search resolves simple and Variation identities with thumbnails", async () => {
  let captured;
  const service = createCatalogProductService({
    pool: {
      query: async (sql, values) => {
        captured = { sql, values };
        return {
          rows: [
            {
              sku: "READY-ONE",
              product_id: "product-ready",
              product_name: "Ready One",
              available_quantity: 7,
              regular_price_cents: 2400,
              primary_image_id: "image-id",
              primary_image_alt_text: "Ready",
              primary_image_version: 3,
            },
            {
              sku: "VAR-ONE",
              product_id: "product-variant",
              variant_id: "variant-id",
              product_name: "Variation owner",
              available_quantity: 4,
              regular_price_cents: 1800,
            },
          ],
        };
      },
    },
  });
  const result = await service.searchSetComponentSkus(PRODUCT_ID, {
    search: "one",
  });
  assert.equal(captured.values[0], PRODUCT_ID);
  assert.equal(captured.values[1], "one");
  assert.match(captured.sql, /catalog_skus/);
  assert.deepEqual(
    result.items.map((item) => item.sku),
    ["READY-ONE", "VAR-ONE"]
  );
  assert.deepEqual(
    result.items.map((item) => item.regularPriceCents),
    [2400, 1800]
  );
  assert.deepEqual(result.items[0].primaryImage, {
    id: "image-id",
    altText: "Ready",
    version: 3,
  });
});

test("Set configuration rejects duplicate SKUs and invalid quantities before database access", async () => {
  let connected = false;
  const service = createCatalogProductService({
    pool: {
      connect: async () => {
        connected = true;
        throw new Error("must not connect");
      },
    },
  });
  await assert.rejects(
    service.replaceSetConfiguration(
      PRODUCT_ID,
      {
        version: 1,
        setType: "custom",
        components: [
          { sku: "SKU-ONE", requiredQuantity: 1 },
          { sku: "sku-one", requiredQuantity: 2 },
        ],
      },
      PRODUCT_ID
    ),
    /selected only once/i
  );
  await assert.rejects(
    service.replaceSetConfiguration(
      PRODUCT_ID,
      {
        version: 1,
        setType: "custom",
        components: [{ sku: "SKU-ONE", requiredQuantity: 0 }],
      },
      PRODUCT_ID
    ),
    /at least 1/i
  );
  assert.equal(connected, false);
});

test("Custom Set Save requires two distinct component SKUs before database access", async () => {
  const service = createCatalogProductService({
    pool: {
      connect: async () => {
        throw new Error("must not connect");
      },
    },
  });
  for (const requiredQuantity of [1, 2])
    await assert.rejects(
      service.replaceSetConfiguration(
        PRODUCT_ID,
        {
          version: 1,
          setType: "custom",
          components: [{ sku: "SKU-ONE", requiredQuantity }],
        },
        PRODUCT_ID
      ),
      (error) => {
        assert.equal(error.code, "CUSTOM_SET_MINIMUM_ITEMS");
        assert.equal(
          error.message,
          "A Custom Set must contain at least 2 different items."
        );
        assert.deepEqual(error.details.fields, [
          {
            field: "setComponents",
            entity: "set",
            message: "A Custom Set must contain at least 2 different items.",
          },
        ]);
        return true;
      }
    );
});
