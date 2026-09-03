import test from "node:test";
import assert from "node:assert/strict";
import {
  customSetPriceRange,
  priceCustomSet,
  validateCustomSetPricing,
} from "../utils/customSetPricing.js";

test("Custom Set automatic, discount, and manual pricing are deterministic", () => {
  assert.equal(priceCustomSet(4500, { mode: "automatic" }), 4500);
  assert.equal(
    priceCustomSet(4500, { mode: "discount", discountBasisPoints: 1000 }),
    4050
  );
  assert.equal(
    priceCustomSet(1005, { mode: "discount", discountBasisPoints: 5000 }),
    503
  );
  assert.equal(
    priceCustomSet(5500, { mode: "manual", manualPriceCents: 4200 }),
    4200
  );
});

test("Custom Set range uses every allowed choice and required quantity", () => {
  const groups = [
    {
      requiredQuantity: 1,
      choices: [
        { effectivePriceCents: 2500, available: true },
        { effectivePriceCents: 3500, available: true },
      ],
    },
    {
      requiredQuantity: 1,
      choices: [{ effectivePriceCents: 2000, available: true }],
    },
  ];
  assert.deepEqual(customSetPriceRange(groups, { mode: "automatic" }), {
    calculatedMinimumCents: 4500,
    calculatedMaximumCents: 5500,
    minimumPriceCents: 4500,
    maximumPriceCents: 5500,
  });
  assert.deepEqual(
    customSetPriceRange(groups, {
      mode: "discount",
      discountBasisPoints: 1000,
    }),
    {
      calculatedMinimumCents: 4500,
      calculatedMaximumCents: 5500,
      minimumPriceCents: 4050,
      maximumPriceCents: 4950,
    }
  );
  assert.deepEqual(
    customSetPriceRange(groups, { mode: "manual", manualPriceCents: 4200 }),
    {
      calculatedMinimumCents: 4500,
      calculatedMaximumCents: 5500,
      minimumPriceCents: 4200,
      maximumPriceCents: 4200,
    }
  );
});

test("Custom Set pricing rejects non-positive, overflowing, and invalid configuration", () => {
  assert.throws(() => priceCustomSet(0, { mode: "automatic" }), /invalid/);
  assert.throws(
    () => priceCustomSet(2_147_483_648, { mode: "automatic" }),
    /invalid/
  );
  assert.throws(
    () =>
      validateCustomSetPricing({ mode: "discount", discountBasisPoints: 0 }),
    /between/
  );
  assert.throws(
    () => validateCustomSetPricing({ mode: "manual", manualPriceCents: null }),
    /positive/
  );
});

test("availability-only range omits unavailable choices", () => {
  const range = customSetPriceRange(
    [
      {
        requiredQuantity: 2,
        choices: [
          { effectivePriceCents: 1000, available: false },
          { effectivePriceCents: 1500, available: true },
        ],
      },
      {
        requiredQuantity: 1,
        choices: [{ effectivePriceCents: 500, available: true }],
      },
    ],
    { mode: "automatic" },
    { availableOnly: true }
  );
  assert.equal(range.minimumPriceCents, 3500);
  assert.equal(range.maximumPriceCents, 3500);
});
