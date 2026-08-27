import assert from "node:assert/strict";
import test from "node:test";
import {
  slugify,
  validateBrand,
  validateCategory,
  validateInventoryAdjustment,
  validateLowStockThresholdUpdate,
  validateOptionType,
  validateProduct,
  validateQuickFacts,
  validateUuid,
  validateVariant,
} from "../utils/catalogValidation.js";

const UUIDS = {
  brand: "00000000-0000-4000-8000-000000000001",
  category: "00000000-0000-4000-8000-000000000002",
  request: "00000000-0000-4000-8000-000000000003",
  image: "00000000-0000-4000-8000-000000000004",
};

test("UUID inputs are canonicalized before comparisons and idempotency checks", () => {
  assert.equal(validateUuid(UUIDS.request.toUpperCase()), UUIDS.request);
  assert.equal(
    validateVariant({
      sku: "MOON-01",
      regularPriceCents: 100,
      optionValueIds: [UUIDS.image.toUpperCase()],
    }).combinationKey,
    UUIDS.image
  );
});

const completeProduct = {
  name: "Moon Cream",
  brandId: UUIDS.brand,
  categoryId: UUIDS.category,
  description: "A complete description.",
  isFeatured: false,
};

test("Draft products may be incomplete while approved text boundaries remain exact", () => {
  assert.equal(slugify("  Moon & Stars  "), "moon-stars");
  const draft = validateProduct({ name: "Draft Product" });
  assert.equal(draft.brandId, null);
  assert.equal(draft.categoryId, null);
  assert.equal(draft.description, null);
  assert.equal(draft.slug, "draft-product");
  assert.equal(draft.basePriceCents, undefined);
  assert.equal(
    validateProduct({ name: "Blank Base", basePriceCents: "" }).basePriceCents,
    null
  );
  assert.equal(
    validateProduct({ name: "Priced Draft", basePriceCents: 2500 })
      .basePriceCents,
    2500
  );
  assert.throws(
    () => validateProduct({ name: "Invalid Base", basePriceCents: 0 }),
    /Base price/
  );
  assert.equal(validateProduct(completeProduct).slug, "moon-cream");
  assert.equal(validateProduct({ name: "x".repeat(160) }).name.length, 160);
  assert.throws(() => validateProduct({ name: "x".repeat(161) }), /160/);
  assert.equal(
    Array.from(
      validateProduct({ name: "✨".repeat(160), slug: "unicode-name" }).name
    ).length,
    160
  );
  assert.throws(
    () => validateProduct({ name: "✨".repeat(161), slug: "unicode-name" }),
    /160/
  );
});

test("category, brand, option, and Quick Fact limits match the approved schema", () => {
  assert.equal(validateCategory({ name: "x".repeat(160) }).name.length, 160);
  assert.equal(validateBrand({ name: "x".repeat(160) }).name.length, 160);
  assert.throws(() => validateCategory({ name: "x".repeat(161) }), /160/);
  assert.throws(() => validateBrand({ name: "x".repeat(161) }), /160/);
  assert.equal(
    validateOptionType({ name: "Shade", values: [{ value: "x".repeat(160) }] })
      .values[0].value.length,
    160
  );
  assert.throws(
    () =>
      validateOptionType({
        name: "Shade",
        values: Array.from({ length: 101 }, () => ({ value: "Red" })),
      }),
    /100/
  );
  assert.equal(
    validateOptionType({
      name: "Shade",
      values: Array.from({ length: 101 }, (_value, index) => ({
        value: `Shade ${index}`,
        isActive: index !== 100,
      })),
    }).values.length,
    101
  );
  assert.equal(
    validateQuickFacts([{ label: "Benefit", value: "x".repeat(500) }])[0].value
      .length,
    500
  );
  assert.throws(
    () => validateQuickFacts([{ label: "Benefit", value: "x".repeat(501) }]),
    /500/
  );
  assert.throws(
    () =>
      validateQuickFacts(
        Array.from({ length: 21 }, () => ({ label: "A", value: "B" }))
      ),
    /20/
  );
});

test("SKUs and USD-cent prices use approved strict rules", () => {
  const variant = validateVariant({
    sku: " cb-01 ",
    regularPriceCents: 1999,
    salePriceCents: 1499,
    isDefault: true,
    galleryImageId: UUIDS.image,
  });
  assert.equal(variant.sku, "CB-01");
  assert.equal(variant.combinationKey, "default");
  assert.equal(variant.galleryImageId, UUIDS.image);
  assert.equal(variant.isRegularPriceOverridden, true);
  assert.throws(
    () => validateVariant({ sku: "C", regularPriceCents: 100 }),
    /2 to 64/
  );
  assert.throws(
    () => validateVariant({ sku: "CB 01", regularPriceCents: 100 }),
    /2 to 64/
  );
  assert.throws(
    () => validateVariant({ sku: "CB", regularPriceCents: 0 }),
    /positive/
  );
  assert.throws(
    () =>
      validateVariant({ sku: "CB", regularPriceCents: 20, salePriceCents: 0 }),
    /positive/
  );
  assert.throws(
    () =>
      validateVariant({ sku: "CB", regularPriceCents: 20, salePriceCents: 20 }),
    /lower/
  );
});

test("generic option adjustments and automatic pricing mode validate independently", () => {
  assert.equal(
    validateOptionType({
      name: "Any generic type",
      values: [{ value: "Blank adjustment", priceAdjustmentCents: "" }],
    }).values[0].priceAdjustmentCents,
    0
  );
  assert.equal(
    validateOptionType({
      name: "Any generic type",
      values: [{ value: "Adjusted", priceAdjustmentCents: 500 }],
    }).values[0].priceAdjustmentCents,
    500
  );
  assert.throws(
    () =>
      validateOptionType({
        name: "Any generic type",
        values: [{ value: "Invalid", priceAdjustmentCents: -1 }],
      }),
    /non-negative/
  );
  const automatic = validateVariant({
    sku: "AUTO-01",
    isRegularPriceOverridden: false,
    salePriceCents: 100,
  });
  assert.equal(automatic.regularPriceCents, null);
  assert.equal(automatic.isRegularPriceOverridden, false);
  assert.throws(
    () =>
      validateVariant({
        sku: "AUTO-02",
        isRegularPriceOverridden: "false",
      }),
    /override state/
  );
});

test("variant versions distinguish new rows from persisted rows", () => {
  const newVariant = validateVariant({
      sku: "NEW-01",
      regularPriceCents: 100,
    }),
    persistedVariant = validateVariant({
      sku: "EXISTING-01",
      regularPriceCents: 100,
      version: 4,
    });
  assert.equal(newVariant.version, undefined);
  assert.equal(persistedVariant.version, 4);
  assert.throws(
    () =>
      validateVariant({
        sku: "INVALID-01",
        regularPriceCents: 100,
        version: null,
      }),
    /Version is required/
  );
});

test("inventory adjustment reasons enforce the complete direction matrix", () => {
  const valid = [
    ["new_stock_received", 1],
    ["damaged_item", -1],
    ["lost_item", -1],
    ["inventory_correction", 1],
    ["inventory_correction", -1],
    ["other", 1, " Counted receipt "],
    ["other", -1, " Counted loss "],
  ];
  for (const [reason, quantityChange, note] of valid) {
    const value = validateInventoryAdjustment({
      requestId: UUIDS.request,
      quantityChange,
      reason,
      note,
    });
    assert.equal(value.quantityChange, quantityChange);
    assert.equal(value.reason, reason);
    assert.equal(value.note, note?.trim() ?? null);
  }

  const invalidDirections = [
    ["new_stock_received", -1, /New Stock Received requires a positive/],
    ["damaged_item", 1, /Damaged Item requires a negative/],
    ["lost_item", 1, /Lost Item requires a negative/],
  ];
  for (const [reason, quantityChange, message] of invalidDirections) {
    assert.throws(
      () =>
        validateInventoryAdjustment({
          requestId: UUIDS.request,
          quantityChange,
          reason,
        }),
      (error) => {
        assert.equal(error.status, 422);
        assert.equal(error.code, "CATALOG_VALIDATION_ERROR");
        assert.match(error.message, message);
        return true;
      }
    );
  }

  for (const reason of [
    "new_stock_received",
    "damaged_item",
    "lost_item",
    "inventory_correction",
    "other",
  ]) {
    assert.throws(
      () =>
        validateInventoryAdjustment({
          requestId: UUIDS.request,
          quantityChange: 0,
          reason,
          note: reason === "other" ? "Zero movement" : undefined,
        }),
      /non-zero/
    );
  }
  assert.throws(
    () =>
      validateInventoryAdjustment({
        requestId: UUIDS.request,
        quantityChange: 1,
        reason: "unknown_reason",
      }),
    /approved inventory-adjustment reason/
  );
});

test("Other inventory adjustments require a trimmed non-empty note", () => {
  for (const quantityChange of [1, -1]) {
    assert.throws(
      () =>
        validateInventoryAdjustment({
          requestId: UUIDS.request,
          quantityChange,
          reason: "other",
        }),
      /note is required when the reason is Other/i
    );
    assert.throws(
      () =>
        validateInventoryAdjustment({
          requestId: UUIDS.request,
          quantityChange,
          reason: "other",
          note: "   ",
        }),
      /Note is required and must be at most 500 characters/
    );
  }
});

test("low-stock threshold updates require nullable PostgreSQL integers and both versions", () => {
  for (const lowStockThreshold of [null, 0, 5, 2_147_483_647]) {
    assert.deepEqual(
      validateLowStockThresholdUpdate({
        lowStockThreshold,
        version: 3,
        productVersion: 8,
      }),
      { lowStockThreshold, version: 3, productVersion: 8 }
    );
  }
  for (const invalid of [-1, 1.5, "5", 2_147_483_648]) {
    assert.throws(
      () =>
        validateLowStockThresholdUpdate({
          lowStockThreshold: invalid,
          version: 3,
          productVersion: 8,
        }),
      /null or a non-negative integer/
    );
  }
  assert.throws(
    () => validateLowStockThresholdUpdate({ version: 3, productVersion: 8 }),
    /threshold is required/i
  );
  assert.throws(
    () =>
      validateLowStockThresholdUpdate({
        lowStockThreshold: 5,
        productVersion: 8,
      }),
    /version is required/i
  );
  assert.throws(
    () =>
      validateLowStockThresholdUpdate({
        lowStockThreshold: 5,
        version: 3,
      }),
    /version is required/i
  );
});
