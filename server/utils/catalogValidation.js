import { AppError } from "./appError.js";
import {
  validateBasePriceCents,
  validatePriceAdjustmentCents,
} from "./pricing.js";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SKU = /^[A-Z0-9._-]{2,64}$/;
const POSTGRES_INTEGER_MAX = 2_147_483_647;
const ADJUSTMENT_REASONS = new Set([
  "new_stock_received",
  "damaged_item",
  "lost_item",
  "inventory_correction",
  "other",
]);

function fail(message, code = "CATALOG_VALIDATION_ERROR", details = null) {
  const error = new AppError(422, message, code);
  if (details) error.details = details;
  throw error;
}
const usd = (value) => `$${(value / 100).toFixed(2)}`;
function text(value, name, max, { optional = false } = {}) {
  if ((value === null || value === undefined || value === "") && optional)
    return null;
  const cleaned = typeof value === "string" ? value.trim() : "";
  if (
    typeof value !== "string" ||
    cleaned.length === 0 ||
    Array.from(cleaned).length > max
  )
    fail(`${name} is required and must be at most ${max} characters`);
  return cleaned;
}
export function validateUuid(value, name = "Identifier") {
  if (typeof value !== "string" || !UUID.test(value))
    fail(`${name} is invalid`);
  return value.toLowerCase();
}
export function slugify(value) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
export function validateSlug(value) {
  const slug = text(value, "Slug", 200).toLowerCase();
  if (!SLUG.test(slug))
    fail("Slug may contain lowercase letters, numbers, and single hyphens");
  return slug;
}

export function validateCategory(input) {
  const name = text(input?.name, "Category name", 160);
  const parentId = input?.parentId
    ? validateUuid(input.parentId, "Parent category")
    : null;
  const displayOrder = Number(input?.displayOrder ?? 0);
  if (
    !Number.isInteger(displayOrder) ||
    displayOrder < 0 ||
    displayOrder > POSTGRES_INTEGER_MAX
  )
    fail("Display order must be a non-negative integer");
  const version = input?.version;
  if (version !== undefined) validateVersion(version);
  return { name, parentId, displayOrder, version };
}
export function validateBrand(input) {
  const name = text(input?.name, "Brand name", 160);
  const version = input?.version;
  if (version !== undefined) validateVersion(version);
  return { name, version };
}
function cents(value, name, optional = false) {
  if ((value === null || value === undefined || value === "") && optional)
    return null;
  if (
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > POSTGRES_INTEGER_MAX
  )
    fail(`${name} must be a positive integer amount in USD cents`);
  return value;
}
export function validateSku(value, name = "SKU", { optional = false } = {}) {
  if ((value === null || value === undefined || value === "") && optional)
    return null;
  const sku = text(value, name, 64).toUpperCase();
  if (!SKU.test(sku))
    fail(
      `${name} must be 2 to 64 characters using letters, numbers, periods, underscores, or hyphens`
    );
  return sku;
}
export function validateProduct(input) {
  const name = text(input?.name, "Product name", 160);
  const version = input?.version;
  if (version !== undefined) validateVersion(version);
  if (input?.isFeatured !== undefined && typeof input.isFeatured !== "boolean")
    fail("Featured must be true or false");
  const basePriceCents = Object.prototype.hasOwnProperty.call(
      input ?? {},
      "basePriceCents"
    )
      ? validateBasePriceCents(input.basePriceCents)
      : undefined,
    simpleSalePriceCents = Object.prototype.hasOwnProperty.call(
      input ?? {},
      "simpleSalePriceCents"
    )
      ? cents(input.simpleSalePriceCents, "Product sale price", true)
      : undefined,
    simpleLowStockThreshold = input?.simpleLowStockThreshold;
  if (
    simpleLowStockThreshold !== undefined &&
    simpleLowStockThreshold !== null &&
    (!Number.isInteger(simpleLowStockThreshold) ||
      simpleLowStockThreshold < 0 ||
      simpleLowStockThreshold > POSTGRES_INTEGER_MAX)
  )
    fail("Product low-stock threshold must be a non-negative integer");
  if (
    simpleSalePriceCents !== undefined &&
    simpleSalePriceCents !== null &&
    basePriceCents !== undefined &&
    basePriceCents !== null &&
    simpleSalePriceCents >= basePriceCents
  )
    fail(
      `Sale price must be lower than the regular price of ${usd(basePriceCents)}.`,
      "SALE_PRICE_INVALID",
      {
        fields: [
          {
            field: "simpleSalePriceCents",
            entity: "product",
            message: `Sale price must be lower than the regular price of ${usd(basePriceCents)}.`,
          },
        ],
      }
    );
  if (
    input?.sellableMode !== undefined &&
    !["simple", "configurable"].includes(input.sellableMode)
  )
    fail("Selling mode is invalid");
  if (
    input?.setType !== undefined &&
    !["none", "custom", "ready"].includes(input.setType)
  )
    fail("Set & Bundles selection is invalid");
  return {
    name,
    slug: validateSlug(input?.slug || slugify(name)),
    brandId: input?.brandId ? validateUuid(input.brandId, "Brand") : null,
    categoryId: input?.categoryId
      ? validateUuid(input.categoryId, "Category")
      : null,
    description: text(input?.description, "Description", 10000, {
      optional: true,
    }),
    ingredients: text(input?.ingredients, "Ingredients", 10000, {
      optional: true,
    }),
    howToUse: text(input?.howToUse, "How to Use", 10000, { optional: true }),
    warnings: text(input?.warnings, "Warnings", 10000, { optional: true }),
    isFeatured: input?.isFeatured ?? false,
    basePriceCents,
    sellableMode: input?.sellableMode,
    setType: input?.setType,
    simpleSku: Object.prototype.hasOwnProperty.call(input ?? {}, "simpleSku")
      ? validateSku(input.simpleSku, "Product SKU", { optional: true })
      : undefined,
    simpleSalePriceCents,
    simpleLowStockThreshold:
      simpleLowStockThreshold === undefined
        ? undefined
        : (simpleLowStockThreshold ?? null),
    version,
  };
}
export function validateQuickFacts(input) {
  if (!Array.isArray(input) || input.length > 20)
    fail("Quick Facts must contain at most 20 entries");
  return input.map((fact) => ({
    label: text(fact?.label, "Quick Fact label", 80),
    value: text(fact?.value, "Quick Fact value", 500),
  }));
}
export function validateVariant(input) {
  const sku = validateSku(input?.sku);
  if (
    input?.isRegularPriceOverridden !== undefined &&
    typeof input.isRegularPriceOverridden !== "boolean"
  )
    fail("Regular-price override state must be true or false");
  const isRegularPriceOverridden =
    input?.isRegularPriceOverridden === undefined
      ? true
      : input.isRegularPriceOverridden;
  const regularPriceCents = isRegularPriceOverridden
    ? cents(input?.regularPriceCents, "Regular price")
    : null;
  const salePriceCents = cents(input?.salePriceCents, "Sale price", true);
  if (
    isRegularPriceOverridden &&
    salePriceCents !== null &&
    salePriceCents >= regularPriceCents
  )
    fail(
      `Sale price must be lower than the regular price of ${usd(regularPriceCents)}.`,
      "SALE_PRICE_INVALID",
      {
        fields: [
          {
            field: "salePriceCents",
            entity: "variation",
            entityId: input?.id ?? null,
            message: `Sale price must be lower than the regular price of ${usd(regularPriceCents)}.`,
          },
        ],
      }
    );
  const threshold = input?.lowStockThreshold;
  if (
    threshold !== null &&
    threshold !== undefined &&
    (!Number.isInteger(threshold) ||
      threshold < 0 ||
      threshold > POSTGRES_INTEGER_MAX)
  )
    fail("Low-stock threshold must be a non-negative integer");
  if (
    input?.optionValueIds !== undefined &&
    !Array.isArray(input.optionValueIds)
  )
    fail("Option values must be an array");
  if (input?.isDefault !== undefined && typeof input.isDefault !== "boolean")
    fail("Default variant must be true or false");
  if (input?.isActive !== undefined && typeof input.isActive !== "boolean")
    fail("Variant status must be true or false");
  const optionValueIds = Array.isArray(input?.optionValueIds)
    ? [
        ...new Set(
          input.optionValueIds.map((id) => validateUuid(id, "Option value"))
        ),
      ].sort()
    : [];
  const isDefault = input?.isDefault ?? false;
  if (isDefault && optionValueIds.length)
    fail("Default variants cannot have option values");
  return {
    id: input?.id ? validateUuid(input.id, "Variant") : null,
    sku,
    regularPriceCents,
    isRegularPriceOverridden,
    salePriceCents,
    lowStockThreshold: threshold ?? null,
    isDefault,
    isActive: input?.isActive ?? true,
    galleryImageId: input?.galleryImageId
      ? validateUuid(input.galleryImageId, "Gallery image")
      : null,
    version:
      input?.version === undefined ? undefined : validateVersion(input.version),
    productVersion:
      input?.productVersion === undefined
        ? undefined
        : validateVersion(input.productVersion),
    optionValueIds,
    combinationKey: isDefault ? "default" : optionValueIds.join(","),
  };
}

export function validateOptionType(input) {
  if (!input || !Array.isArray(input.values))
    fail("Each option type requires an array of values");
  if (input.isActive !== undefined && typeof input.isActive !== "boolean")
    fail("Option type status must be true or false");
  const values = input.values.map((value) => validateOptionValue(value));
  if (values.filter((value) => value.isActive).length > 100)
    fail("Each option type allows at most 100 active values");
  return {
    id: input.id ? validateUuid(input.id, "Option type") : null,
    name: text(input.name, "Option type name", 160),
    isActive: input.isActive ?? true,
    values,
  };
}

export function validateOptionValue(input) {
  if (input?.isActive !== undefined && typeof input.isActive !== "boolean")
    fail("Option value status must be true or false");
  return {
    id: input?.id ? validateUuid(input.id, "Option value") : null,
    value: text(input?.value, "Option value", 160),
    priceAdjustmentCents: validatePriceAdjustmentCents(
      input?.priceAdjustmentCents
    ),
    isActive: input?.isActive ?? true,
  };
}
export function validateInventoryAdjustment(input) {
  const requestId = validateUuid(input?.requestId, "Request UUID");
  const quantityChange = input?.quantityChange;
  if (
    !Number.isInteger(quantityChange) ||
    quantityChange === 0 ||
    Math.abs(quantityChange) > POSTGRES_INTEGER_MAX
  )
    fail("Quantity change must be a non-zero integer");
  if (!ADJUSTMENT_REASONS.has(input?.reason))
    fail("Select an approved inventory-adjustment reason");
  if (input.reason === "new_stock_received" && quantityChange < 0)
    fail("New Stock Received requires a positive quantity change");
  if (input.reason === "damaged_item" && quantityChange > 0)
    fail("Damaged Item requires a negative quantity change");
  if (input.reason === "lost_item" && quantityChange > 0)
    fail("Lost Item requires a negative quantity change");
  const note = text(input?.note, "Note", 500, { optional: true });
  if (input.reason === "other" && !note)
    fail("A note is required when the reason is Other");
  return {
    requestId,
    quantityChange,
    reason: input.reason,
    note,
    version:
      input.version === undefined ? undefined : validateVersion(input.version),
  };
}
export function validateLowStockThresholdUpdate(input) {
  if (
    !input ||
    !Object.prototype.hasOwnProperty.call(input, "lowStockThreshold")
  )
    fail("Low-stock threshold is required");
  const lowStockThreshold = input.lowStockThreshold;
  if (
    lowStockThreshold !== null &&
    (!Number.isInteger(lowStockThreshold) ||
      lowStockThreshold < 0 ||
      lowStockThreshold > POSTGRES_INTEGER_MAX)
  )
    fail("Low-stock threshold must be null or a non-negative integer");
  return {
    lowStockThreshold,
    version: validateVersion(input.version),
    productVersion: validateVersion(input.productVersion),
  };
}
/* Brand logo multipart fields.

   `expectedVersion` arrives as a string from a multipart body -- there is no
   JSON coercion on that path -- so a digits-only string is narrowed to a
   Number before validateVersion sees it. Anything else is passed through
   untouched and rejected, rather than being coerced into a number that was
   never sent. */
export function validateBrandLogoFields(input) {
  const raw = input?.expectedVersion;
  return {
    altText:
      text(input?.altText ?? "", "Alt text", 300, { optional: true }) ?? "",
    version: validateVersion(
      typeof raw === "string" && /^\d+$/u.test(raw) ? Number(raw) : raw
    ),
  };
}

export function validateCategoryImageFields(input) {
  const raw = input?.expectedVersion;
  return validateVersion(
    typeof raw === "string" && /^\d+$/u.test(raw) ? Number(raw) : raw
  );
}

export function validateVersion(value) {
  if (!Number.isInteger(value) || value < 1 || value > POSTGRES_INTEGER_MAX)
    fail("Version is required");
  return value;
}
