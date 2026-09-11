import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createStorefrontService,
  productView,
} from "../services/storefrontService.js";

const SERVICE_SOURCE = readFileSync(
  fileURLToPath(new URL("../services/storefrontService.js", import.meta.url)),
  "utf8"
);

const baseRow = {
  slug: "moon-serum",
  name: "Moon Serum",
  brand_id: null,
  brand_name: null,
  sellable_mode: "simple",
  set_type: null,
  base_price_cents: 3000,
  simple_sale_price_cents: null,
  has_sale: false,
};

test("no projection asserts availability as a literal any more", () => {
  // The literal was correct only because a WHERE clause 200 lines away made it
  // so. Availability is now reported by the same computation that filters.
  assert.doesNotMatch(SERVICE_SOURCE, /available: true/);
  assert.match(SERVICE_SOURCE, /row\.available_quantity > 0/);
});

test("availability is derived from the authoritative computed quantity", () => {
  const view = (availableQuantity) =>
    productView(
      { ...baseRow, available_quantity: availableQuantity },
      new Map()
    );

  assert.equal(view(4).available, true);
  assert.equal(view(1).available, true);
  assert.equal(view(0).available, false);
  // A row that did not compute the column says nothing rather than guessing.
  assert.equal(productView(baseRow, new Map()).available, null);
});

test("listing publishes a basket ceiling, not a warehouse total, and only for simple/ready-set rows", () => {
  // Simple (and Ready Set, which is stored as sellable_mode "simple"): the
  // row figure is a purchasable quantity, capped at the basket's own rule --
  // the same number product detail already publishes for these modes.
  const simple = productView({ ...baseRow, available_quantity: 7 }, new Map());
  assert.equal(simple.maxQuantity, 7);
  assert.equal(Object.hasOwn(simple, "availableQuantity"), false);

  const deep = productView(
    { ...baseRow, available_quantity: 5000 },
    new Map()
  );
  assert.equal(deep.maxQuantity, 99);

  // Configurable and Custom Set publish none: their row figure is a rollup
  // across variants or components, never a single purchasable quantity --
  // exactly why detail also withholds it until a variant is matched or
  // components are chosen.
  const configurable = productView(
    { ...baseRow, sellable_mode: "configurable", available_quantity: 12 },
    new Map()
  );
  assert.equal(configurable.maxQuantity, null);

  const customSet = productView(
    { ...baseRow, set_type: "custom", available_quantity: 12 },
    new Map()
  );
  assert.equal(customSet.maxQuantity, null);
});

test("every product view is fed a computed availability column", () => {
  // Landing, Shop, detail, Complete the Look and Similar Products all reach
  // productView, so each of their queries must select the column.
  const selects = SERVICE_SOURCE.match(/::integer available_quantity/g) ?? [];
  assert.equal(
    selects.length,
    5,
    "landing, shop, detail, Complete the Look and Similar Products"
  );
  for (const alias of ["related", "candidate"])
    assert.ok(
      SERVICE_SOURCE.includes(
        `PUBLIC_AVAILABLE_QUANTITY_SQL, "${alias}")})::integer available_quantity`
      ),
      `${alias} rows carry the computed column`
    );
});

test("sold-out products remain addressable while discovery guards stay intact", () => {
  // Landing and the Shop price-range summary remain in-stock discovery
  // surfaces. Product detail intentionally has no availability guard so a
  // live sold-out product remains addressable, and related/recommended rows
  // continue to filter through their explicit aliases.
  //
  // The Shop brand choices are no longer among them: the facet is derived
  // from the listing's own conditions, and Shop lists sold-out products. A
  // stock rule here and not there is what used to drop a fully sold-out
  // brand out of the filter while its products were still on the page.
  const guards = SERVICE_SOURCE.match(
    /PUBLIC_AVAILABLE_QUANTITY_SQL\}\)\s*>\s*0/g
  );
  assert.equal(
    guards.length,
    2,
    "landing and the Shop price-range summary still filter"
  );
  for (const alias of ["related", "candidate"])
    assert.ok(
      SERVICE_SOURCE.includes(`PUBLIC_AVAILABLE_QUANTITY_SQL, "${alias}")})>0`),
      `${alias} products are still filtered by availability`
    );
});

// One canonical SQL expression already understands every product type, so the
// regressions below assert that each type still routes through it rather than
// re-implementing stock semantics per type.
test("the canonical availability SQL still covers all four product types", async () => {
  const { PUBLIC_AVAILABLE_QUANTITY_SQL } =
    await import("../utils/storefrontAvailabilitySql.js");
  // Custom Sets: limited by the scarcest component, scaled by requirement.
  assert.match(PUBLIC_AVAILABLE_QUANTITY_SQL, /product\.set_type = 'custom'/);
  assert.match(
    PUBLIC_AVAILABLE_QUANTITY_SQL,
    /min\(group_stock\.available_quantity\)/
  );
  assert.match(PUBLIC_AVAILABLE_QUANTITY_SQL, /max\(CASE/);
  assert.match(PUBLIC_AVAILABLE_QUANTITY_SQL, /group_row\.required_quantity/);
  // Simple products, and Ready Sets, which are sold as a simple sellable.
  assert.match(
    PUBLIC_AVAILABLE_QUANTITY_SQL,
    /product\.sellable_mode = 'simple'/
  );
  assert.match(PUBLIC_AVAILABLE_QUANTITY_SQL, /FROM simple_inventory_levels/);
  // Configurable products sum their active variants.
  assert.match(
    PUBLIC_AVAILABLE_QUANTITY_SQL,
    /sum\(level\.available_quantity\)/
  );
  assert.match(PUBLIC_AVAILABLE_QUANTITY_SQL, /variant\.is_active/);
});

function detailPool(availableQuantity, overrides = {}) {
  const queries = [];
  return {
    queries,
    async connect() {
      return {
        queries,
        async query(sql, values) {
          queries.push({ sql, values });
          if (sql.startsWith("SELECT product.id,product.slug"))
            return {
              rowCount: 1,
              rows: [
                {
                  id: "10000000-0000-4000-8000-000000000001",
                  ...baseRow,
                  category_id: null,
                  description: "A serum.",
                  ingredients: null,
                  how_to_use: null,
                  warnings: null,
                  available_quantity: availableQuantity,
                  ...overrides,
                },
              ],
            };
          return { rowCount: 0, rows: [] };
        },
        release() {},
      };
    },
  };
}

for (const [label, overrides] of [
  ["Simple", { sellable_mode: "simple", set_type: null }],
  ["Configurable", { sellable_mode: "configurable", set_type: null }],
  ["Ready Set", { sellable_mode: "simple", set_type: "ready" }],
  ["Custom Set", { sellable_mode: "simple", set_type: "custom" }],
])
  test(`${label} products report availability from the same source`, async () => {
    const inStock = await createStorefrontService({
      pool: detailPool(5, overrides),
    }).getProduct("moon-serum");
    assert.equal(inStock.product.available, true);
    assert.equal(Object.hasOwn(inStock.product, "availableQuantity"), false);

    // A zero can only be observed here because this stub bypasses the WHERE
    // clause; through the API such a product is not returned at all. What
    // matters is that the payload reports the computation rather than a
    // literal, for every product type.
    const soldOut = await createStorefrontService({
      pool: detailPool(0, overrides),
    }).getProduct("moon-serum");
    assert.equal(soldOut.product.available, false);
  });
