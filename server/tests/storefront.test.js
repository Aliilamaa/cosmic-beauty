import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../app.js";
import { createCatalogImageService } from "../services/catalogImageService.js";
import { createStorefrontService } from "../services/storefrontService.js";
import { createStorefrontCartService } from "../services/storefrontCartService.js";

const AUTH_CONFIG = {
  bcryptCost: 4,
  cookieSameSite: "lax",
  cookieSecure: false,
  passwordTokenTtlMilliseconds: 60_000,
  rateLimitHmacKey: "12345678901234567890123456789012",
  sessionTtlMilliseconds: 60_000,
};

const imageStorage = {
  initialize: async () => {},
  put: async () => {},
  read: async (key) => Buffer.from(key),
  delete: async () => {},
  exists: async () => true,
};

function product(index, overrides = {}) {
  return {
    slug: `product-${index}`,
    name: `Product ${index}`,
    brand_id: "10000000-0000-4000-8000-000000000001",
    brand_name: "Moon Brand",
    category_id: "20000000-0000-4000-8000-000000000001",
    category_parent_id: null,
    sellable_mode: index === 1 ? "configurable" : "simple",
    set_type: index === 2 ? "ready" : "none",
    base_price_cents: 3000,
    simple_sale_price_cents: index === 0 ? 2500 : null,
    is_featured: index > 0 && index < 7,
    first_published_at: new Date(2026, 0, 20 - index),
    primary_image_id: `30000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    primary_image_version: 2,
    primary_image_alt_text: `Product ${index}`,
    minimum_regular_price_cents: index === 1 ? 3200 : null,
    maximum_regular_price_cents: index === 1 ? 3600 : null,
    minimum_price_cents: index === 1 ? 2800 : null,
    maximum_price_cents: index === 1 ? 3600 : null,
    has_sale: index === 1,
    available_quantity: 4,
    ...overrides,
  };
}

function landingPool(
  eligibleProducts = Array.from({ length: 12 }, (_, index) => product(index))
) {
  const queries = [];
  return {
    queries,
    async query(sql) {
      queries.push(sql);
      if (sql.includes("SELECT product.slug")) {
        return {
          rows: eligibleProducts,
        };
      }
      if (sql.includes("FROM catalog_categories category")) {
        return {
          rows: [
            {
              id: "20000000-0000-4000-8000-000000000001",
              name: "Makeup",
              parent_id: null,
              display_order: 0,
              parent_name: null,
            },
            {
              id: "20000000-0000-4000-8000-000000000002",
              name: "Face",
              parent_id: "20000000-0000-4000-8000-000000000001",
              display_order: 0,
              parent_name: "Makeup",
            },
          ],
        };
      }
      if (sql.includes("FROM catalog_brands")) {
        return {
          rows: [
            {
              id: "10000000-0000-4000-8000-000000000001",
              name: "Moon Brand",
            },
            {
              id: "10000000-0000-4000-8000-000000000002",
              name: "Unused Brand",
            },
          ],
        };
      }
      if (sql.includes("FROM store_details")) {
        return {
          rows: [
            {
              support_email: "hello@example.test",
              business_phone: "+9611000000",
              instagram_url: "https://instagram.com/cosmic",
              order_notification_email: "private@example.test",
            },
          ],
        };
      }
      return { rows: [] };
    },
  };
}

const MOON_BRAND = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Moon Brand",
};
const SUN_BRAND = {
  id: "10000000-0000-4000-8000-000000000002",
  name: "Sun Brand",
};

/**
 * @param facetBrands the brands the category-aware facet query answers with.
 * Defaults to the whole catalogue, which is what an unfiltered Shop sees.
 */
function shopPool({ facetBrands = [MOON_BRAND, SUN_BRAND] } = {}) {
  const queries = [];
  const lifecycle = [];
  const pool = {
    queries,
    lifecycle,
    async query(sql, values = []) {
      queries.push({ sql, values });
      if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") {
        lifecycle.push(sql);
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("SELECT id,name,parent_id,display_order")) {
        return {
          rows: [
            {
              id: "20000000-0000-4000-8000-000000000001",
              name: "Makeup",
              parent_id: null,
              display_order: 0,
            },
            {
              id: "20000000-0000-4000-8000-000000000002",
              name: "Face",
              parent_id: "20000000-0000-4000-8000-000000000001",
              display_order: 0,
            },
            {
              id: "20000000-0000-4000-8000-000000000003",
              name: "Eyes",
              parent_id: "20000000-0000-4000-8000-000000000002",
              display_order: 0,
            },
          ],
        };
      }
      // The category-aware choice list.
      if (sql.includes("SELECT DISTINCT brand.id"))
        return { rows: facetBrands };
      // Identity only: every active brand, so a returned product can always
      // be given its public slug.
      if (sql.includes("FROM catalog_brands brand"))
        return { rows: [MOON_BRAND, SUN_BRAND] };
      if (sql.includes("FROM store_details")) {
        return {
          rows: [
            {
              support_email: "hello@example.test",
              business_phone: "+9611000000",
              instagram_url: "https://instagram.com/cosmic",
            },
          ],
        };
      }
      if (sql.includes("SELECT count(*)::integer total")) {
        return { rows: [{ total: 25 }] };
      }
      if (sql.includes("SELECT product.slug")) {
        return { rows: [product(0), product(1)] };
      }
      if (sql.trimStart().startsWith("SELECT min(CASE")) {
        return {
          rows: [{ minimum_price_cents: 900, maximum_price_cents: 9000 }],
        };
      }
      return { rows: [] };
    },
  };
  pool.connect = async () => ({
    query: pool.query,
    release() {
      lifecycle.push("RELEASE");
    },
  });
  return pool;
}

test("landing projection is generic and contains no sensitive catalog data", async () => {
  const pool = landingPool();
  const service = createStorefrontService({ pool, random: () => 0.25 });
  const landing = await service.getLanding();
  assert.equal(landing.featuredProducts.length, 6);
  assert.equal(landing.discoveryProducts.length, 10);
  assert.equal(landing.heroSlides.length, 5);
  assert.deepEqual(landing.heroSlides[0], {
    slug: "product-0",
    name: "Product 0",
    primaryImage: {
      id: "30000000-0000-4000-8000-000000000000",
      version: 2,
      altText: "Product 0",
    },
  });
  assert.equal(landing.heroProduct, undefined);
  assert.equal(landing.featuredProducts[0].slug, "product-1");
  assert.equal(landing.featuredProducts[0].actionType, "choose_options");
  assert.equal(
    landing.featuredProducts.find(({ slug }) => slug === "product-2")
      .actionType,
    "add_to_cart"
  );
  assert.equal(
    landing.featuredProducts.find(({ slug }) => slug === "product-1")
      .actionType,
    "choose_options"
  );
  assert.deepEqual(
    landing.categories.map(({ slug }) => slug),
    ["makeup", "makeup-face"]
  );
  // logo: null is the honest state for a Brand stub-row carrying no
  // brand_images join columns -- the real join is covered separately in
  // tests/brandLogos.test.js against the test database.
  assert.deepEqual(landing.brands, [
    { name: "Moon Brand", slug: "moon-brand", logo: null },
  ]);
  assert.deepEqual(landing.storeDetails, {
    supportEmail: "hello@example.test",
    businessPhone: "+9611000000",
    instagramUrl: "https://instagram.com/cosmic",
  });
  const serialized = JSON.stringify(landing);
  for (const forbidden of [
    "sku",
    "availableQuantity",
    "maxQuantity",
    "remainingQuantity",
    "sellable_units",
    "lowStockThreshold",
    "orderNotificationEmail",
    "audit",
  ]) {
    assert.equal(serialized.includes(forbidden), false);
  }
  const productQuery = pool.queries.find((sql) =>
    sql.includes("SELECT product.slug")
  );
  assert.match(productQuery, /product\.status='active'/);
  assert.match(
    productQuery,
    /PUBLIC_AVAILABLE_QUANTITY_SQL|available_quantity/
  );
  assert.match(productQuery, /\) > 0/);
  assert.match(
    productQuery,
    /ORDER BY product\.first_published_at DESC,product\.slug/
  );
  assert.doesNotMatch(productQuery, /LIMIT\s+5\b/);
  assert.match(productQuery, /available_quantity/);
  assert.match(productQuery, /product\.set_type = 'custom'/);
  assert.match(productQuery, /variant\.is_active/);
});

test("landing returns every eligible Featured product without a count cap", async () => {
  for (const featuredCount of [0, 1, 5, 8, 12]) {
    const featured = Array.from({ length: featuredCount }, (_, index) =>
      product(index, {
        slug: `featured-${String(index).padStart(2, "0")}`,
        is_featured: true,
        first_published_at: new Date(2026, 0, 31 - index),
      })
    );
    const nonFeatured = [
      product(90, { slug: "ordinary-a", is_featured: false }),
      product(91, { slug: "ordinary-b", is_featured: false }),
    ];
    const landing = await createStorefrontService({
      pool: landingPool([...featured, ...nonFeatured]),
      random: () => 0.25,
    }).getLanding();

    assert.equal(landing.featuredProducts.length, featuredCount);
    assert.deepEqual(
      landing.featuredProducts.map(({ slug }) => slug),
      featured.map(({ slug }) => slug)
    );
    assert.equal(
      landing.featuredProducts.some(({ slug }) => slug.startsWith("ordinary-")),
      false
    );
  }
});

test("public image reads keep sold-out active owners visible and require a safe rendition", async () => {
  let imageQuery;
  const pool = {
    async query(sql) {
      imageQuery = sql;
      return { rows: [{ storage_key: "safe-thumbnail" }], rowCount: 1 };
    },
  };
  const service = createCatalogImageService({ pool, imageStorage });
  assert.deepEqual(
    await service.readPublicImage(
      "30000000-0000-4000-8000-000000000001",
      "thumbnail"
    ),
    Buffer.from("safe-thumbnail")
  );
  assert.match(imageQuery, /image\.archived_at IS NULL/);
  assert.match(imageQuery, /image\.purged_at IS NULL/);
  assert.match(imageQuery, /product\.status='active'/);
  assert.doesNotMatch(imageQuery, /available_quantity/);
  await assert.rejects(
    service.readPublicImage("30000000-0000-4000-8000-000000000001", "original"),
    (error) => error.code === "PRODUCT_IMAGE_NOT_FOUND"
  );
});

test("GET /api/storefront/landing is public and sends a sanitized no-store response", async () => {
  const pool = landingPool();
  const app = createApp({
    clientUrl: "http://localhost:5173",
    pool,
    authConfig: AUTH_CONFIG,
    imageStorage,
  });
  const server = app.listen(0);
  await once(server, "listening");
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/storefront/landing`
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const body = await response.json();
    assert.equal(body.featuredProducts.length, 6);
    assert.equal(body.storeDetails.orderNotificationEmail, undefined);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("shop products apply sanitized recursive filters, exact prices, and pagination", async () => {
  const pool = shopPool();
  const service = createStorefrontService({ pool });
  const result = await service.getProducts({
    q: "  serum  ",
    category: "makeup",
    brand: "moon-brand",
    minPrice: "10.25",
    maxPrice: "50",
    sort: "price-desc",
    page: "2",
    limit: "12",
  });
  assert.equal(result.products.length, 2);
  assert.equal(result.products[0].slug, "product-0");
  assert.equal(result.products[0].sku, undefined);
  assert.deepEqual(result.pagination, {
    total: 25,
    page: 2,
    limit: 12,
    totalPages: 3,
  });
  assert.equal(result.filters.categories[2].slug, "makeup-face-eyes");
  assert.equal(result.filters.categories[2].parentSlug, "makeup-face");
  assert.equal(result.appliedFilters.q, "serum");
  assert.equal(result.notice, null);
  assert.deepEqual(pool.lifecycle, [
    "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
    "COMMIT",
    "RELEASE",
  ]);
  const pageQuery = pool.queries.find(({ sql }) =>
    sql.includes("SELECT product.slug")
  );
  assert.match(pageQuery.sql, /WITH RECURSIVE descendants/);
  assert.match(pageQuery.sql, /WITH RECURSIVE ancestors/);
  assert.match(pageQuery.sql, /maximum_price_cents/);
  assert.match(pageQuery.sql, /ORDER BY CASE[\s\S]+DESC,product\.slug/);
  assert.match(pageQuery.sql, /product\.status='active'/);
  assert.match(pageQuery.sql, /available_quantity/);
  assert.deepEqual(pageQuery.values.slice(-2), [12, 12]);
});

/* -----------------------------------------------------------------------
   The three brand-facet acceptance tests, required as their own cases:
   1. the facet for a narrow category is the actual correct subset, not the
      global list, and not merely a shorter one;
   2. selecting one brand does not collapse the facet down to that brand --
      its siblings in the same context stay offered;
   3. the facet does not depend on which results page is being viewed.
   ----------------------------------------------------------------------- */

test("TEST 1 -- category facet is the real per-category set, not the global list", async () => {
  // Unfiltered: every eligible brand in the catalogue, Moon and Sun alike.
  const openPool = shopPool({ facetBrands: [MOON_BRAND, SUN_BRAND] });
  const openResult = await createStorefrontService({
    pool: openPool,
  }).getProducts({});
  assert.deepEqual(openResult.filters.brands, [
    { name: "Moon Brand", slug: "moon-brand" },
    { name: "Sun Brand", slug: "sun-brand" },
  ]);
  const openFacet = openPool.queries.find(({ sql }) =>
    sql.includes("SELECT DISTINCT brand.id")
  );
  // No category condition when none is applied.
  assert.doesNotMatch(openFacet.sql, /WITH RECURSIVE descendants/);

  // A narrow category (Moisturizer, here "makeup" + its descendants) where
  // only Moon Brand actually has eligible products.
  const narrowPool = shopPool({ facetBrands: [MOON_BRAND] });
  const narrowResult = await createStorefrontService({
    pool: narrowPool,
  }).getProducts({ category: "makeup" });
  // The exact expected set for this category, not merely "fewer than
  // before": Moon Brand present, Sun Brand -- eligible catalogue-wide but
  // not in this category -- specifically and correctly excluded.
  assert.deepEqual(narrowResult.filters.brands, [
    { name: "Moon Brand", slug: "moon-brand" },
  ]);
  assert.equal(
    narrowResult.filters.brands.some((brand) => brand.slug === "sun-brand"),
    false
  );
  const narrowFacet = narrowPool.queries.find(({ sql }) =>
    sql.includes("SELECT DISTINCT brand.id")
  );
  // The category (with descendants) is what actually narrowed it.
  assert.match(narrowFacet.sql, /WITH RECURSIVE descendants/);
});

test("TEST 2 -- selecting a brand does not remove its valid siblings from the facet", async () => {
  // A category where both Moon and Sun Brand have eligible products.
  const pool = shopPool({ facetBrands: [MOON_BRAND, SUN_BRAND] });
  const result = await createStorefrontService({ pool }).getProducts({
    category: "makeup",
    brand: "moon-brand",
  });
  // Moon Brand is applied, but Sun Brand -- the other valid brand in this
  // same category -- is still offered. Switching brands must stay possible.
  assert.deepEqual(result.filters.brands, [
    { name: "Moon Brand", slug: "moon-brand" },
    { name: "Sun Brand", slug: "sun-brand" },
  ]);

  const facet = pool.queries.find(({ sql }) =>
    sql.includes("SELECT DISTINCT brand.id")
  );
  const page = pool.queries.find(({ sql }) =>
    sql.includes("SELECT product.slug")
  );
  // The listing itself is scoped to the chosen brand...
  assert.match(page.sql, /product\.brand_id=\$/);
  // ...but the active brand predicate is never applied to the facet query,
  // which is the actual mechanism that keeps siblings from collapsing away.
  assert.doesNotMatch(facet.sql, /product\.brand_id=\$/);
});

test("TEST 3 -- the brand facet does not depend on which results page is open", async () => {
  const filters = { category: "makeup", q: "serum", minPrice: "10" };
  const pageOnePool = shopPool({ facetBrands: [MOON_BRAND, SUN_BRAND] });
  const pageOneResult = await createStorefrontService({
    pool: pageOnePool,
  }).getProducts({ ...filters, page: "1" });

  const pageTwoPool = shopPool({ facetBrands: [MOON_BRAND, SUN_BRAND] });
  const pageTwoResult = await createStorefrontService({
    pool: pageTwoPool,
  }).getProducts({ ...filters, page: "2" });

  // Same matching context, different page of it: the same brand facet.
  assert.deepEqual(pageOneResult.filters.brands, pageTwoResult.filters.brands);

  const pageOneFacet = pageOnePool.queries.find(({ sql }) =>
    sql.includes("SELECT DISTINCT brand.id")
  );
  const pageTwoFacet = pageTwoPool.queries.find(({ sql }) =>
    sql.includes("SELECT DISTINCT brand.id")
  );
  // Identical SQL text and identical parameters between the two pages --
  // the page number never reaches the facet query at all.
  assert.equal(pageOneFacet.sql, pageTwoFacet.sql);
  assert.deepEqual(pageOneFacet.values, pageTwoFacet.values);
  // And structurally: no LIMIT/OFFSET on the facet, full matching context.
  assert.doesNotMatch(pageOneFacet.sql, /LIMIT|OFFSET/);
});

test("brand choices carry the listing's full matching context and eligibility, minus the brand itself", async () => {
  const pool = shopPool({ facetBrands: [MOON_BRAND] });
  const result = await createStorefrontService({ pool }).getProducts({
    q: "serum",
    category: "makeup",
    brand: "moon-brand",
    minPrice: "10",
    maxPrice: "50",
    page: "2",
  });
  assert.deepEqual(result.filters.brands, [
    { name: "Moon Brand", slug: "moon-brand" },
  ]);

  const facet = pool.queries.find(({ sql }) =>
    sql.includes("SELECT DISTINCT brand.id")
  );
  const page = pool.queries.find(({ sql }) =>
    sql.includes("SELECT product.slug")
  );
  // Same context as the listing: search, category (descendants included) and
  // price all narrow the facet.
  assert.match(facet.sql, /WITH RECURSIVE descendants/);
  assert.match(facet.sql, /WITH RECURSIVE ancestors/);
  assert.match(facet.sql, /minimum_price_cents/);
  // Same eligibility as the listing, which shows sold-out products: the facet
  // must not invent a stock rule the results do not have.
  assert.match(facet.sql, /product\.status='active'/);
  assert.equal(
    /available_quantity\s*\)?\s*>\s*0/.test(facet.sql),
    /available_quantity\s*\)?\s*>\s*0/.test(page.sql)
  );
  // But never by the brand itself, or switching brands would be impossible.
  assert.match(page.sql, /product\.brand_id=\$/);
  assert.doesNotMatch(facet.sql, /product\.brand_id=\$/);
  // The whole eligible set, never one page of it.
  assert.doesNotMatch(facet.sql, /LIMIT|OFFSET/);
  // The facet carries exactly the listing's parameters minus the brand, and
  // minus the page window the listing adds on the end.
  assert.equal(facet.values.length, page.values.length - 3);
  assert.deepEqual(facet.values, page.values.slice(0, facet.values.length));
});

test("a brand with no products left in the catalogue still resolves its slug", async () => {
  // The identity lookup covers every active brand, so narrowing the facet can
  // never leave a returned product without a public brand slug.
  const pool = shopPool({ facetBrands: [] });
  const result = await createStorefrontService({ pool }).getProducts({});
  assert.deepEqual(result.filters.brands, []);
  assert.equal(result.products[0].brand.slug, "moon-brand");
});

test("shop sort contracts are stable and Best Sellers is retired", async () => {
  const expected = new Map([
    ["recommended", /first_published_at DESC/],
    ["newest", /first_published_at DESC/],
    ["price-asc", /minimum_price_cents[\s\S]+ASC/],
    ["price-desc", /minimum_price_cents[\s\S]+DESC/],
    ["name", /normalized_name/],
  ]);
  for (const [sort, order] of expected) {
    const pool = shopPool();
    const result = await createStorefrontService({ pool }).getProducts({
      sort,
    });
    const pageQuery = pool.queries.find(({ sql }) =>
      sql.includes("SELECT product.slug")
    );
    assert.match(pageQuery.sql, order);
    // The Best Sellers fallback notice is gone; no sort advertises a ranking.
    assert.equal(result.notice, null);
  }

  // Best Sellers was removed outright rather than aliased, so the retired sort
  // is now an unsupported value and never reaches SQL.
  const pool = shopPool();
  await assert.rejects(
    createStorefrontService({ pool }).getProducts({ sort: "best-selling" }),
    (error) => error.status === 400
  );
  assert.equal(pool.queries.length, 0);
});

test("shop rejects malformed money, ranges, pagination, and sort before SQL", async () => {
  const cases = [
    { minPrice: "1.001" },
    { minPrice: "-1" },
    { minPrice: "20", maxPrice: "10" },
    { page: "0" },
    { limit: "49" },
    { sort: "popular" },
    { q: "x".repeat(101) },
  ];
  for (const filters of cases) {
    let queried = false;
    const service = createStorefrontService({
      pool: {
        async query() {
          queried = true;
          return { rows: [] };
        },
      },
    });
    await assert.rejects(
      service.getProducts(filters),
      (error) =>
        error.status === 400 && error.code === "INVALID_STOREFRONT_FILTER"
    );
    assert.equal(queried, false);
  }
});

test("GET /api/storefront/products is public", async () => {
  const app = createApp({
    clientUrl: "http://localhost:5173",
    pool: shopPool(),
    authConfig: AUTH_CONFIG,
    imageStorage,
  });
  const server = app.listen(0);
  await once(server, "listening");
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/storefront/products?limit=24`
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal((await response.json()).pagination.total, 25);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

function detailPool({
  found = true,
  productOverrides = {},
  components = [],
} = {}) {
  const queries = [];
  const client = {
    async query(sql, values = []) {
      queries.push({ sql, values });
      if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK")
        return { rows: [], rowCount: 0 };
      if (sql.includes("WHERE product.slug=$1")) {
        if (!found) return { rows: [], rowCount: 0 };
        return {
          rowCount: 1,
          rows: [
            {
              id: "00000000-0000-4000-8000-000000000010",
              slug: "moon-serum",
              name: "Moon Serum",
              brand_id: "10000000-0000-4000-8000-000000000001",
              brand_name: "Moon Brand",
              category_id: "20000000-0000-4000-8000-000000000002",
              description: "Hydrating serum",
              ingredients: "Water",
              how_to_use: "Apply daily",
              warnings: "External use only",
              sellable_mode: "configurable",
              set_type: "none",
              base_price_cents: 3000,
              simple_sale_price_cents: null,
              minimum_regular_price_cents: 3200,
              maximum_regular_price_cents: 3500,
              minimum_price_cents: 2800,
              maximum_price_cents: 3500,
              has_sale: true,
              available_quantity: 3,
              ...productOverrides,
            },
          ],
        };
      }
      if (sql.includes("FROM catalog_categories") && sql.includes("parent_id"))
        return {
          rows: [
            {
              id: "20000000-0000-4000-8000-000000000001",
              name: "Skincare",
              parent_id: null,
              display_order: 0,
            },
            {
              id: "20000000-0000-4000-8000-000000000002",
              name: "Serums",
              parent_id: "20000000-0000-4000-8000-000000000001",
              display_order: 0,
            },
          ],
        };
      if (sql.includes("SELECT id,name FROM catalog_brands"))
        return {
          rows: [
            { id: "10000000-0000-4000-8000-000000000001", name: "Moon Brand" },
          ],
        };
      if (sql.includes("FROM product_quick_facts"))
        return { rows: [{ label: "Finish", value: "Dewy" }] };
      if (sql.includes("WITH origin AS")) return { rows: [] };
      if (sql.includes("FROM custom_set_component_groups group_row"))
        return { rows: components };
      if (sql.includes("FROM product_images") && sql.includes("product_id=$1"))
        return {
          rows: [
            {
              id: "30000000-0000-4000-8000-000000000001",
              version: 2,
              alt_text: "Serum front",
            },
            {
              id: "30000000-0000-4000-8000-000000000002",
              version: 1,
              alt_text: "Serum side",
            },
          ],
        };
      if (sql.includes("FROM product_option_types type"))
        return {
          rows: [
            {
              type_id: "type-size",
              name: "Size",
              type_order: 0,
              value_id: "value-small",
              value: "Small",
              value_order: 0,
            },
            {
              type_id: "type-size",
              name: "Size",
              type_order: 0,
              value_id: "value-large",
              value: "Large",
              value_order: 1,
            },
          ],
        };
      if (
        sql.includes("FROM product_variants variant") &&
        sql.includes("assignment.option_type_id")
      )
        return {
          rows: [
            {
              id: "variant-1",
              regular_price_cents: 3200,
              sale_price_cents: 2800,
              image_id: "30000000-0000-4000-8000-000000000002",
              sellable_units: 3,
              available: true,
              option_type_id: "type-size",
              option_value_id: "value-small",
            },
            {
              id: "variant-2",
              regular_price_cents: 3500,
              sale_price_cents: null,
              image_id: null,
              sellable_units: 0,
              available: false,
              option_type_id: "type-size",
              option_value_id: "value-large",
            },
          ],
        };
      if (sql.includes("FROM product_complete_look")) return { rows: [] };
      if (sql.includes("FROM store_details"))
        return {
          rows: [
            {
              support_email: "hello@example.test",
              business_phone: null,
              instagram_url: null,
            },
          ],
        };
      return { rows: [] };
    },
    release() {},
  };
  return { queries, connect: async () => client, query: client.query };
}

test("product detail is a sanitized consistent projection for configurable products", async () => {
  const pool = detailPool();
  const result = await createStorefrontService({ pool }).getProduct(
    "moon-serum"
  );
  assert.equal(result.product.slug, "moon-serum");
  assert.deepEqual(
    result.product.categoryBreadcrumb.map(({ name }) => name),
    ["Skincare", "Serums"]
  );
  assert.equal(result.product.gallery[0].altText, "Serum front");
  assert.deepEqual(
    result.product.optionTypes[0].values.map(({ value }) => value),
    ["Small", "Large"]
  );
  assert.deepEqual(result.product.variations[0], {
    selections: { "type-size": "value-small" },
    regularPriceCents: 3200,
    salePriceCents: 2800,
    available: true,
    imageId: "30000000-0000-4000-8000-000000000002",
  });
  for (const forbidden of [
    "sku",
    "stock",
    "threshold",
    "availableQuantity",
    "maxQuantity",
    "remainingQuantity",
    "variantId",
  ])
    assert.equal(
      JSON.stringify(result).toLowerCase().includes(forbidden.toLowerCase()),
      false
    );
  assert.equal(pool.queries[0].sql.includes("REPEATABLE READ READ ONLY"), true);
  assert.equal(pool.queries.at(-1).sql, "COMMIT");
});

test("GET product detail is public and public-ineligible products receive sanitized 404", async () => {
  const app = createApp({
    clientUrl: "http://localhost:5173",
    pool: detailPool({ found: false }),
    authConfig: AUTH_CONFIG,
    imageStorage,
  });
  const server = app.listen(0);
  await once(server, "listening");
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/storefront/products/private-product`
    );
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), {
      status: "error",
      message: "Product not found",
      code: "STOREFRONT_PRODUCT_NOT_FOUND",
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("simple, Ready Set, and Custom Set detail shapes preserve public boundaries", async () => {
  const simple = await createStorefrontService({
    pool: detailPool({ productOverrides: { sellable_mode: "simple" } }),
  }).getProduct("moon-serum");
  assert.deepEqual(simple.product.optionTypes, []);
  assert.deepEqual(simple.product.variations, []);
  const ready = await createStorefrontService({
    pool: detailPool({
      productOverrides: { sellable_mode: "simple", set_type: "ready" },
    }),
  }).getProduct("moon-serum");
  assert.equal(ready.product.setType, "ready");
  assert.deepEqual(ready.product.setComponents, []);
  const customPool = detailPool({
    productOverrides: { sellable_mode: "simple", set_type: "custom" },
    components: [
      {
        group_id: "40000000-0000-4000-8000-000000000001",
        group_name: "Choose lip color",
        group_order: 0,
        choice_order: 0,
        component_sku: "LIP-ROSE",
        product_name: "Lip Color",
        selection_label: "Shade = Rose",
        required_quantity: 2,
        primary_image_id: "30000000-0000-4000-8000-000000000009",
        primary_image_version: 3,
        primary_image_alt_text: "Rose lip color",
        effective_price_cents: 1200,
        available_quantity: 4,
      },
    ],
  });
  const custom = await createStorefrontService({ pool: customPool }).getProduct(
    "moon-serum"
  );
  for (const payload of [simple, ready, custom])
    assert.doesNotMatch(
      JSON.stringify(payload),
      /"(?:maxQuantity|remainingQuantity|availableQuantity|available_quantity|sellable_units|onHandQuantity|reservedQuantity)"/
    );
  assert.equal(custom.product.customSetGroups[0].requiredQuantity, 2);
  assert.equal(custom.product.customSetGroups[0].choices[0].available, true);
  assert.deepEqual(custom.product.setComponents, []);
  assert.equal(JSON.stringify(custom).includes("component_sku"), false);
  assert.equal(custom.product.customSetGroups[0].name, "Choose lip color");
  const [choice] = custom.product.customSetGroups[0].choices;
  assert.equal(choice.sku, "LIP-ROSE");
  /* The product name and the option label travel separately so a component
     can be presented as a named item with its variant beneath it. */
  assert.equal(choice.productName, "Lip Color");
  assert.equal(choice.optionLabel, "Shade = Rose");
  assert.equal(choice.displayName, "Lip Color — Shade = Rose");
  assert.deepEqual(choice.primaryImage, {
    id: "30000000-0000-4000-8000-000000000009",
    version: 3,
    altText: "Rose lip color",
  });
  /* Component imagery resolves the variant's own image ahead of the owning
     product's primary image. */
  const componentSql = customPool.queries.find(({ sql }) =>
    sql.startsWith("SELECT group_row.id group_id")
  ).sql;
  assert.match(componentSql, /product_image[.]id=variant[.]gallery_image_id/);
  assert.match(
    componentSql,
    /ORDER BY COALESCE\(product_image[.]id=variant[.]gallery_image_id,false\) DESC/
  );
});

test("cart validation authoritatively prices a simple line in one read-only snapshot", async () => {
  const client = {
    async query(sql) {
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql))
        return { rows: [], rowCount: 0 };
      if (sql.includes("SELECT id,name FROM catalog_brands"))
        return {
          rows: [
            { id: "10000000-0000-4000-8000-000000000001", name: "Moon Brand" },
          ],
        };
      if (sql.includes("SELECT product.id"))
        return {
          rowCount: 1,
          rows: [
            {
              id: "20000000-0000-4000-8000-000000000001",
              slug: "moon-serum",
              name: "Moon Serum",
              brand_id: "10000000-0000-4000-8000-000000000001",
              brand_name: "Moon Brand",
              sellable_mode: "simple",
              set_type: "none",
              base_price_cents: 3000,
              simple_sale_price_cents: 2500,
              available_quantity: 3,
              primary_image_id: null,
            },
          ],
        };
      if (sql.includes("FROM catalog_categories")) return { rows: [] };
      if (sql.includes("FROM store_details"))
        return {
          rows: [
            {
              support_email: "hello@example.test",
              business_phone: "+9611000000",
              instagram_url: null,
              beirut_delivery_fee_cents: 500,
              outside_beirut_delivery_fee_cents: 700,
            },
          ],
        };
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {},
  };
  const service = createStorefrontCartService({
    pool: { connect: async () => client },
  });
  const result = await service.validateCart({
    items: [{ slug: "moon-serum", quantity: 2, selections: [] }],
  });
  assert.equal(result.allPurchasable, true);
  assert.equal(result.items[0].unitPriceCents, 2500);
  assert.equal(result.items[0].lineTotalCents, 5000);
  assert.equal(JSON.stringify(result).includes("sku"), false);
});

test("cart and checkout reject malformed public bodies before database access", async () => {
  let connected = false;
  const service = createStorefrontCartService({
    pool: {
      async connect() {
        connected = true;
        throw new Error("unexpected");
      },
    },
  });
  await assert.rejects(
    service.validateCart({ items: [{ slug: "bad slug", quantity: 1 }] }),
    (error) => error.code === "INVALID_CART"
  );
  await assert.rejects(
    service.validateCheckout({
      items: [],
      customer: {},
      deliveryArea: null,
      paymentMethod: null,
      extra: true,
    }),
    (error) => error.code === "INVALID_CHECKOUT"
  );
  assert.equal(connected, false);
});
