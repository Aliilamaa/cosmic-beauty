import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../app.js";
import { createStorefrontCartService } from "../services/storefrontCartService.js";
import {
  createStorefrontService,
  productView,
} from "../services/storefrontService.js";
import {
  publicBrandSlugs,
  publicCategoryViews,
  publicStoreDetails,
} from "../utils/storefrontProjections.js";
import { PUBLIC_PRICING_JOIN_SQL } from "../utils/storefrontPricingSql.js";

const TYPE_ID = "10000000-0000-4000-8000-000000000001";
const VALUE_ID = "20000000-0000-4000-8000-000000000001";
const BRAND_ID = "30000000-0000-4000-8000-000000000001";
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
  read: async () => Buffer.alloc(0),
  delete: async () => {},
  exists: async () => true,
};

function product(slug, overrides = {}) {
  return {
    id: `40000000-0000-4000-8000-${String(product.sequence++).padStart(12, "0")}`,
    slug,
    name: slug.replaceAll("-", " "),
    brand_id: BRAND_ID,
    brand_name: "Moon Brand",
    sellable_mode: "simple",
    set_type: "none",
    base_price_cents: 3000,
    simple_sale_price_cents: 2500,
    available_quantity: 10,
    primary_image_id: null,
    ...overrides,
  };
}
product.sequence = 1;

function cartPool({
  products = [],
  variant = null,
  customChoices = [],
  failOn = null,
} = {}) {
  const queries = [];
  const lifecycle = [];
  const bySlug = new Map(products.map((item) => [item.slug, item]));
  const client = {
    async query(sql, values = []) {
      queries.push({ sql, values });
      if (failOn && sql.includes(failOn)) throw new Error("injected failure");
      if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") {
        lifecycle.push(sql);
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("SELECT id,name FROM catalog_brands"))
        return { rows: [{ id: BRAND_ID, name: "Moon Brand" }] };
      if (sql.includes("SELECT product.id")) {
        const row = bySlug.get(values[0]);
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      if (sql.includes("SELECT variant.regular_price_cents"))
        return {
          rows: variant ? [variant] : [],
          rowCount: variant ? 1 : 0,
        };
      if (sql.includes("FROM custom_set_component_groups"))
        return { rows: customChoices, rowCount: customChoices.length };
      if (sql.includes("FROM catalog_categories")) return { rows: [] };
      if (sql.includes("FROM store_details"))
        return {
          rows: [
            {
              support_email: "help@example.test",
              business_phone: "+9611000000",
              instagram_url: null,
              beirut_delivery_fee_cents: 500,
              outside_beirut_delivery_fee_cents: 700,
              order_notification_email: "private@example.test",
            },
          ],
        };
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {
      lifecycle.push("RELEASE");
    },
  };
  return {
    queries,
    lifecycle,
    connect: async () => client,
  };
}

function checkoutInput(overrides = {}) {
  return {
    items: [{ slug: "simple", quantity: 2, selections: [] }],
    customer: {
      fullName: "  Cosmic Guest  ",
      phone: "03 123-456",
      email: "  GUEST@EXAMPLE.COM ",
      address: "  Beirut address  ",
      area: "  Beirut  ",
    },
    deliveryArea: "beirut",
    paymentMethod: "cash_on_delivery",
    ...overrides,
  };
}

test("shared public projections preserve slugs, cycle safety, and sanitization", () => {
  const duplicateBrands = [
    { id: "aaaaaaaa-0000-4000-8000-000000000001", name: "Same" },
    { id: "bbbbbbbb-0000-4000-8000-000000000002", name: "Same" },
  ];
  assert.deepEqual(
    [...publicBrandSlugs(duplicateBrands).values()],
    ["same-aaaaaaaa", "same-bbbbbbbb"]
  );
  const categories = publicCategoryViews([
    { id: "a", name: "Parent", parent_id: "b", display_order: 0 },
    { id: "b", name: "Child", parent_id: "a", display_order: 1 },
  ]);
  assert.equal(categories.length, 2);
  assert.equal(new Set(categories.map(({ slug }) => slug)).size, 2);
  assert.deepEqual(
    publicStoreDetails({
      support_email: "help@example.test",
      business_phone: "123",
      instagram_url: "https://instagram.test/cosmic",
      order_notification_email: "private@example.test",
    }),
    {
      supportEmail: "help@example.test",
      businessPhone: "123",
      instagramUrl: "https://instagram.test/cosmic",
    }
  );
});

test("canonical pricing SQL retains effective variant aggregate semantics", () => {
  assert.match(PUBLIC_PRICING_JOIN_SQL, /min\(variant\.regular_price_cents\)/);
  assert.match(PUBLIC_PRICING_JOIN_SQL, /max\(variant\.regular_price_cents\)/);
  assert.match(
    PUBLIC_PRICING_JOIN_SQL,
    /COALESCE\(variant\.sale_price_cents,variant\.regular_price_cents\)/
  );
  assert.match(PUBLIC_PRICING_JOIN_SQL, /variant\.is_active/);
  const brandSlugs = new Map([[BRAND_ID, "moon-brand"]]);
  const views = [
    product("simple-price"),
    product("configurable-price", {
      sellable_mode: "configurable",
      minimum_regular_price_cents: 3200,
      maximum_regular_price_cents: 3900,
      minimum_price_cents: 2800,
      maximum_price_cents: 3900,
      has_sale: true,
    }),
    product("ready-price", {
      set_type: "ready",
      simple_sale_price_cents: null,
    }),
    product("custom-price", {
      set_type: "custom",
      base_price_cents: null,
      simple_sale_price_cents: null,
      custom_set_pricing_mode: "manual",
      minimum_price_cents: 4000,
      maximum_price_cents: 4000,
    }),
  ].map((row) => productView(row, brandSlugs));
  assert.deepEqual(
    views.map((view) => [
      view.minimumPriceCents,
      view.maximumPriceCents,
      view.onSale,
    ]),
    [
      [2500, 2500, true],
      [2800, 3900, true],
      [3000, 3000, false],
      [4000, 4000, false],
    ]
  );
});

test("Shop rejects unknown query keys before opening a snapshot", async () => {
  let connected = false;
  const pool = {
    async connect() {
      connected = true;
      throw new Error("unexpected");
    },
  };
  const service = createStorefrontService({
    pool,
  });
  await assert.rejects(
    service.getProducts({ page: "1", private: "true" }),
    (error) =>
      error.status === 400 && error.code === "INVALID_STOREFRONT_FILTER"
  );
  assert.equal(connected, false);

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
      `http://127.0.0.1:${server.address().port}/api/storefront/products?private=true`
    );
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      status: "error",
      message: "Unsupported storefront filter.",
      code: "INVALID_STOREFRONT_FILTER",
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  assert.equal(connected, false);
});

test("Shop rolls back and releases its coherent read snapshot on failure", async () => {
  const lifecycle = [];
  const client = {
    async query(sql) {
      if (sql.startsWith("BEGIN") || sql === "ROLLBACK") {
        lifecycle.push(sql);
        return { rows: [] };
      }
      throw new Error("injected Shop read failure");
    },
    release() {
      lifecycle.push("RELEASE");
    },
  };
  await assert.rejects(
    createStorefrontService({
      pool: { connect: async () => client },
    }).getProducts({}),
    /injected Shop read failure/
  );
  assert.deepEqual(lifecycle, [
    "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
    "ROLLBACK",
    "RELEASE",
  ]);
});

test("Cart validates Simple, Ready, and Custom products without leaking private data", async () => {
  const pool = cartPool({
    products: [
      product("simple"),
      product("ready", { set_type: "ready", simple_sale_price_cents: null }),
      product("custom", { set_type: "custom", base_price_cents: 4200 }),
    ],
  });
  const result = await createStorefrontCartService({ pool }).validateCart({
    items: [
      { slug: "simple", quantity: 1, selections: [] },
      { slug: "ready", quantity: 1, selections: [] },
      { slug: "custom", quantity: 1, selections: [] },
    ],
  });
  assert.deepEqual(
    result.items.map(({ product: item, unitPriceCents }) => [
      item.setType,
      unitPriceCents,
    ]),
    [
      ["none", 2500],
      ["ready", 3000],
      ["custom", null],
    ]
  );
  assert.equal(result.allPurchasable, false);
  assert.equal(result.items[2].code, "CART_SET_SELECTION_INVALID");
  for (const forbidden of [
    "sku",
    "availableQuantity",
    "threshold",
    "orderNotificationEmail",
  ])
    assert.equal(JSON.stringify(result).includes(forbidden), false);
  assert.deepEqual(pool.lifecycle, [
    "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
    "COMMIT",
    "RELEASE",
  ]);
  assert.equal(
    pool.queries.some(({ sql }) => /\b(?:INSERT|UPDATE|DELETE)\b/i.test(sql)),
    false
  );
});

test("Cart authoritatively prices a Custom Set and aggregates repeated physical SKU demand", async () => {
  const firstGroup = "50000000-0000-4000-8000-000000000001";
  const secondGroup = "50000000-0000-4000-8000-000000000002";
  const custom = product("build-your-set", {
    set_type: "custom",
    base_price_cents: null,
    simple_sale_price_cents: null,
    custom_set_pricing_mode: "automatic",
    custom_set_discount_basis_points: null,
    custom_set_manual_price_cents: null,
  });
  const choice = (groupId, groupName) => ({
    group_id: groupId,
    group_name: groupName,
    required_quantity: 1,
    component_sku: "SHARED-SKU",
    product_id: "60000000-0000-4000-8000-000000000001",
    variant_id: null,
    product_name: "Shared item",
    effective_price_cents: 2500,
    eligible: true,
    available_quantity: 3,
  });
  const result = await createStorefrontCartService({
    pool: cartPool({
      products: [custom],
      customChoices: [
        choice(firstGroup, "First group"),
        choice(secondGroup, "Second group"),
      ],
    }),
  }).validateCart({
    items: [
      {
        slug: custom.slug,
        quantity: 1,
        selections: [],
        componentSelections: [
          { groupId: secondGroup, sku: "shared-sku" },
          { groupId: firstGroup, sku: "SHARED-SKU" },
        ],
      },
    ],
  });

  assert.equal(result.items[0].unitPriceCents, 5000);
  assert.equal(result.items[0].regularPriceCents, 5000);
  assert.equal(Object.hasOwn(result.items[0], "remainingQuantity"), false);
  assert.deepEqual(
    result.items[0].componentSelections.map(({ groupId, sku }) => ({
      groupId,
      sku,
    })),
    [
      { groupId: firstGroup, sku: "SHARED-SKU" },
      { groupId: secondGroup, sku: "SHARED-SKU" },
    ]
  );
});

test("Cart resolves an exact Configurable selection authoritatively", async () => {
  const configurable = product("configurable", {
    sellable_mode: "configurable",
    simple_sale_price_cents: null,
  });
  const pool = cartPool({
    products: [configurable],
    variant: {
      regular_price_cents: 3600,
      sale_price_cents: 3200,
      available_quantity: 2,
      primary_image_id: null,
      selections: [
        {
          optionTypeId: TYPE_ID,
          optionName: "Size",
          optionValueId: VALUE_ID,
          value: "Large",
        },
      ],
    },
  });
  const result = await createStorefrontCartService({ pool }).validateCart({
    items: [
      {
        slug: "configurable",
        quantity: 2,
        selections: [{ optionTypeId: TYPE_ID, optionValueId: VALUE_ID }],
      },
    ],
  });
  assert.equal(result.items[0].unitPriceCents, 3200);
  assert.equal(result.items[0].lineTotalCents, 6400);
  assert.equal(result.items[0].selections[0].value, "Large");
  const query = pool.queries.find(({ sql }) =>
    sql.includes("SELECT variant.regular_price_cents")
  );
  assert.deepEqual(query.values, [configurable.id, [TYPE_ID], [VALUE_ID], 1]);
});

test("Cart refuses a stale line above availability instead of silently clamping it", async () => {
  const pool = cartPool({
    products: [product("low", { available_quantity: 1 })],
  });
  const result = await createStorefrontCartService({ pool }).validateCart({
    items: [
      { slug: "missing", quantity: 1, selections: [] },
      { slug: "low", quantity: 2, selections: [] },
    ],
  });
  assert.deepEqual(
    result.items.map(({ code }) => code),
    ["CART_ITEM_UNAVAILABLE", "CART_QUANTITY_EXCEEDS_AVAILABLE"]
  );
  assert.equal(result.allPurchasable, false);
  assert.equal(result.items[1].status, "unavailable");
  // No corrected quantity and no line total: a quantity above what's on
  // hand is refused outright, never silently reduced to the real count.
  assert.equal(result.items[1].effectiveQuantity, null);
  assert.equal(result.items[1].lineTotalCents, null);
  assert.equal(result.items[1].quantityAdjusted, false);
  assert.equal(result.items[1].canIncrement, false);
  assert.equal(Object.hasOwn(result.items[1], "remainingQuantity"), false);
  assert.equal(result.subtotalCents, 0);
});

test("a quantity-99 probe cannot recover the real stock count through any numeric field", async () => {
  // Several different real stock levels: whatever the true count is, the
  // response for an over-quantity request must look identical -- no number
  // anywhere (a corrected quantity, a line total to divide by unit price,
  // or a renamed equivalent of either) may vary with it.
  for (const availableQuantity of [1, 7, 42, 98]) {
    const pool = cartPool({
      products: [product("probe", { available_quantity: availableQuantity })],
    });
    const result = await createStorefrontCartService({ pool }).validateCart({
      items: [{ slug: "probe", quantity: 99, selections: [] }],
    });
    const row = result.items[0];
    assert.equal(row.status, "unavailable");
    assert.equal(row.code, "CART_QUANTITY_EXCEEDS_AVAILABLE");
    assert.equal(row.effectiveQuantity, null);
    assert.equal(row.lineTotalCents, null);
    assert.equal(row.quantityAdjusted, false);
    assert.equal(row.canIncrement, false);
    assert.equal(result.subtotalCents, 0);
    assert.equal(result.allPurchasable, false);
    const serialized = JSON.stringify(result);
    for (const forbidden of [
      "availableQuantity",
      "available_quantity",
      "onHandQuantity",
      "reservedQuantity",
      "remainingQuantity",
      "maxQuantity",
      "stock",
      "threshold",
    ])
      assert.equal(
        serialized.toLowerCase().includes(forbidden.toLowerCase()),
        false,
        `must not mention ${forbidden}`
      );
  }
});

test("Cart exposes action booleans without numeric stock and preserves requested quantities", async () => {
  for (const quantity of [1, 3]) {
    const pool = cartPool({
      products: [product("held-line", { available_quantity: 3 })],
    });
    const result = await createStorefrontCartService({ pool }).validateCart({
      items: [{ slug: "held-line", quantity, selections: [] }],
    });
    assert.equal(result.items[0].reference.quantity, quantity);
    assert.equal(result.items[0].effectiveQuantity, quantity);
    assert.equal(result.items[0].canIncrement, quantity < 3);
    assert.doesNotMatch(
      JSON.stringify(result),
      /"(?:maxQuantity|remainingQuantity|availableQuantity|available_quantity|onHandQuantity|reservedQuantity)"/
    );
  }
});

test("Cart enforces the per-line maximum without reporting stock headroom", async () => {
  const pool = cartPool({
    products: [product("deep", { available_quantity: 5000 })],
  });
  const result = await createStorefrontCartService({ pool }).validateCart({
    items: [{ slug: "deep", quantity: 99, selections: [] }],
  });
  assert.equal(result.items[0].canIncrement, false);
  assert.equal(Object.hasOwn(result.items[0], "remainingQuantity"), false);
});

test("Cart retains zero-availability products as Sold Out without stock leakage", async () => {
  const pool = cartPool({
    products: [product("sold-out", { available_quantity: 0 })],
  });
  const result = await createStorefrontCartService({ pool }).validateCart({
    items: [{ slug: "sold-out", quantity: 4, selections: [] }],
  });
  assert.equal(result.items[0].status, "unavailable");
  assert.equal(result.items[0].message, "Sold Out.");
  assert.equal(result.items[0].effectiveQuantity, null);
  assert.equal(result.items[0].canIncrement, false);
  assert.equal(result.subtotalCents, 0);
  assert.equal(result.allPurchasable, false);
  for (const forbidden of [
    "availableQuantity",
    "maxQuantity",
    "remainingQuantity",
    "stock",
    "threshold",
    "sku",
  ])
    assert.equal(
      JSON.stringify(result).toLowerCase().includes(forbidden.toLowerCase()),
      false
    );
});

test("Cart enforces identity, Option, quantity, and line limits before DB access", async () => {
  let connected = false;
  const service = createStorefrontCartService({
    pool: {
      async connect() {
        connected = true;
        throw new Error("unexpected");
      },
    },
  });
  const cases = [
    { items: [{ slug: "simple", quantity: 0 }] },
    { items: [{ slug: "simple", quantity: 100 }] },
    {
      items: [
        { slug: "simple", quantity: 1 },
        { slug: "simple", quantity: 2 },
      ],
    },
    {
      items: [
        {
          slug: "configurable",
          quantity: 1,
          selections: [
            { optionTypeId: TYPE_ID, optionValueId: VALUE_ID },
            { optionTypeId: TYPE_ID, optionValueId: VALUE_ID },
          ],
        },
      ],
    },
    {
      items: Array.from({ length: 51 }, (_, index) => ({
        slug: `item-${index}`,
        quantity: 1,
      })),
    },
  ];
  for (const input of cases)
    await assert.rejects(
      service.validateCart(input),
      (error) => error.code === "INVALID_CART"
    );
  assert.equal(connected, false);
});

test("Cart snapshot rolls back and releases on failure", async () => {
  const pool = cartPool({
    products: [product("simple")],
    failOn: "FROM catalog_categories",
  });
  await assert.rejects(
    createStorefrontCartService({ pool }).validateCart({
      items: [{ slug: "simple", quantity: 1 }],
    }),
    /injected failure/
  );
  assert.deepEqual(pool.lifecycle, [
    "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
    "ROLLBACK",
    "RELEASE",
  ]);
});

test("Checkout normalizes customers and calculates both delivery/payment paths", async () => {
  for (const [deliveryArea, paymentMethod, fee] of [
    ["beirut", "cash_on_delivery", 500],
    ["outside_beirut", "whish", 700],
  ]) {
    const pool = cartPool({ products: [product("simple")] });
    const result = await createStorefrontCartService({ pool }).validateCheckout(
      checkoutInput({ deliveryArea, paymentMethod })
    );
    assert.deepEqual(result.customer, {
      fullName: "Cosmic Guest",
      phone: "03123456",
      email: "guest@example.com",
      address: "Beirut address",
      area: "Beirut",
    });
    assert.equal(result.subtotalCents, 5000);
    assert.equal(result.deliveryFeeCents, fee);
    assert.equal(result.totalCents, 5000 + fee);
    assert.equal(result.readyToPlace, true);
    assert.equal(
      JSON.stringify(result).includes("orderNotificationEmail"),
      false
    );
    assert.deepEqual(pool.lifecycle.slice(-2), ["COMMIT", "RELEASE"]);
  }
});

test("Checkout requires valid customer, delivery, payment, and purchasable Cart", async () => {
  const pool = cartPool({ products: [] });
  const result = await createStorefrontCartService({ pool }).validateCheckout(
    checkoutInput({
      items: [{ slug: "missing", quantity: 1 }],
      customer: {
        fullName: "x",
        phone: "bad",
        email: "bad",
        address: "x",
        area: "x",
      },
      deliveryArea: null,
      paymentMethod: null,
    })
  );
  assert.equal(result.readyToPlace, false);
  assert.equal(result.allPurchasable, false);
  assert.deepEqual(Object.keys(result.fieldErrors).sort(), [
    "address",
    "area",
    "deliveryArea",
    "email",
    "fullName",
    "paymentMethod",
    "phone",
  ]);
});

test("Checkout arithmetic remains exact at allowed price and quantity bounds", async () => {
  const pool = cartPool({
    products: [
      product("simple", {
        base_price_cents: 2_147_483_647,
        simple_sale_price_cents: null,
        available_quantity: 99,
      }),
    ],
  });
  const result = await createStorefrontCartService({ pool }).validateCheckout(
    checkoutInput({
      items: [{ slug: "simple", quantity: 99, selections: [] }],
    })
  );
  assert.equal(result.subtotalCents, 212_600_881_053);
  assert.equal(result.totalCents, 212_600_881_553);
  assert.equal(Number.isSafeInteger(result.totalCents), true);
});

test("public Cart and Checkout routes reject bodies over 32 KB", async () => {
  const pool = cartPool();
  const app = createApp({
    clientUrl: "http://localhost:5173",
    pool,
    authConfig: AUTH_CONFIG,
    imageStorage,
  });
  const server = app.listen(0);
  await once(server, "listening");
  try {
    for (const path of ["cart/validate", "checkout/validate"]) {
      const response = await fetch(
        `http://127.0.0.1:${server.address().port}/api/storefront/${path}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ padding: "x".repeat(33 * 1024) }),
        }
      );
      assert.equal(response.status, 413);
      assert.deepEqual(await response.json(), {
        status: "error",
        message: "Request body is too large",
      });
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  assert.equal(pool.queries.length, 0);
});
