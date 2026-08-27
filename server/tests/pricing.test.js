import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateVariantRegularPriceCents,
  MAX_PRICE_CENTS,
  validateBasePriceCents,
  validatePriceAdjustmentCents,
} from "../utils/pricing.js";

test("pricing helpers canonicalize optional values and calculate generically", () => {
  assert.equal(validateBasePriceCents(null), null);
  assert.equal(validateBasePriceCents(""), null);
  assert.equal(validateBasePriceCents(3000), 3000);
  for (const blank of [null, undefined, ""])
    assert.equal(validatePriceAdjustmentCents(blank), 0);
  assert.equal(validatePriceAdjustmentCents(0), 0);
  assert.equal(validatePriceAdjustmentCents(500), 500);
  assert.equal(calculateVariantRegularPriceCents(3000, []), 3000);
  assert.equal(calculateVariantRegularPriceCents(3000, [0, 500, 300]), 3800);
});

test("pricing helpers reject negative, malformed, missing, and overflowing prices", () => {
  for (const invalid of [0, -1, 1.5, "100", MAX_PRICE_CENTS + 1])
    assert.throws(() => validateBasePriceCents(invalid), /Base price/);
  for (const invalid of [-1, 1.5, "100", MAX_PRICE_CENTS + 1])
    assert.throws(
      () => validatePriceAdjustmentCents(invalid),
      /non-negative integer/
    );
  assert.throws(
    () => calculateVariantRegularPriceCents(null, []),
    /Base price is required/
  );
  assert.throws(
    () => calculateVariantRegularPriceCents(100, null),
    /must be an array/
  );
  assert.throws(
    () => calculateVariantRegularPriceCents(MAX_PRICE_CENTS, [1]),
    /outside the allowed range/
  );
});
