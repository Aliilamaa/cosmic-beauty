import { createId } from "../utils/authTokens.js";
import { AppError } from "../utils/appError.js";
import {
  validateOptionType,
  validateProduct,
  validateQuickFacts,
  validateSku,
  validateUuid,
  validateVariant,
  validateVersion,
  slugify,
} from "../utils/catalogValidation.js";
import {
  customSetPriceRange,
  validateCustomSetPricing,
} from "../utils/customSetPricing.js";
import { calculateVariantRegularPriceCents } from "../utils/pricing.js";
import { PUBLIC_AVAILABLE_QUANTITY_SQL } from "../utils/storefrontAvailabilitySql.js";
import {
  PUBLIC_MAXIMUM_PRICE_SQL,
  PUBLIC_MINIMUM_PRICE_SQL,
  PUBLIC_PRICING_JOIN_SQL,
} from "../utils/storefrontPricingSql.js";
import { recordAudit } from "./auditService.js";
import { categoryDescendantIdsSql } from "../utils/catalogCategorySql.js";

const PRODUCT_STATUSES = new Set(["draft", "active", "archived"]);
const SET_TYPES = new Set(["none", "custom", "ready"]);
const STOCK_STATES = new Set(["in_stock", "low_stock", "sold_out"]);
const MAX_ACTIVE_VARIANTS = 500;
const MAX_INVENTORY_QUANTITY = 2147483647;

function publicProduct(row) {
  const availableQuantity =
    row.available_quantity === undefined
      ? undefined
      : Number(row.available_quantity ?? 0);
  const lowStock = row.has_low_stock === true;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    brandId: row.brand_id,
    brandName: row.brand_name,
    categoryId: row.category_id,
    categoryName: row.category_name,
    description: row.description,
    ingredients: row.ingredients,
    howToUse: row.how_to_use,
    warnings: row.warnings,
    basePriceCents: row.base_price_cents,
    sellableMode: row.sellable_mode,
    setType: row.set_type,
    customSetPricing:
      row.set_type === "custom"
        ? {
            mode: row.custom_set_pricing_mode,
            discountBasisPoints: row.custom_set_discount_basis_points,
            manualPriceCents: row.custom_set_manual_price_cents,
          }
        : null,
    simpleSku: row.simple_sku,
    simpleSalePriceCents: row.simple_sale_price_cents,
    simpleLowStockThreshold: row.simple_low_stock_threshold,
    simpleInventoryVersion:
      row.simple_inventory_version === undefined
        ? undefined
        : row.simple_inventory_version,
    status: row.status,
    isFeatured: row.is_featured,
    firstPublishedAt: row.first_published_at,
    activatedAt: row.activated_at,
    archivedAt: row.archived_at,
    restoredAt: row.restored_at,
    version: row.version,
    updatedAt: row.updated_at,
    imageCount:
      row.image_count === undefined ? undefined : Number(row.image_count ?? 0),
    primaryImage:
      row.primary_image_id === undefined
        ? undefined
        : row.primary_image_id
          ? {
              id: row.primary_image_id,
              version: row.primary_image_version,
              altText: row.primary_image_alt_text,
            }
          : null,
    variantCount:
      row.variant_count === undefined
        ? undefined
        : Number(row.variant_count ?? 0),
    minimumPriceCents:
      row.minimum_price_cents === undefined
        ? undefined
        : row.minimum_price_cents,
    maximumPriceCents:
      row.maximum_price_cents === undefined
        ? undefined
        : row.maximum_price_cents,
    onHandQuantity:
      row.on_hand_quantity === undefined
        ? undefined
        : Number(row.on_hand_quantity ?? 0),
    reservedQuantity:
      row.reserved_quantity === undefined
        ? undefined
        : Number(row.reserved_quantity ?? 0),
    availableQuantity,
    stockState:
      availableQuantity === undefined
        ? undefined
        : availableQuantity <= 0
          ? "sold_out"
          : lowStock
            ? "low_stock"
            : "in_stock",
  };
}

function publicVariant(row, assignments = null, basePriceCents = null) {
  const calculatedRegularPriceCents =
    assignments === null || basePriceCents === null
      ? null
      : calculateVariantRegularPriceCents(
          basePriceCents,
          assignments
            .filter((assignment) => assignment.variant_id === row.id)
            .map((assignment) => assignment.price_adjustment_cents)
        );
  return {
    id: row.id,
    sku: row.sku,
    regularPriceCents: row.regular_price_cents,
    calculatedRegularPriceCents,
    isRegularPriceOverridden: row.regular_price_is_overridden,
    salePriceCents: row.sale_price_cents,
    lowStockThreshold: row.low_stock_threshold,
    isDefault: row.is_default,
    isActive: row.is_active,
    version: row.version,
    galleryImageId: row.gallery_image_id,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    hasInventoryHistory:
      row.has_inventory_history === undefined
        ? undefined
        : row.has_inventory_history === true,
    optionValueIds: assignments
      ? assignments
          .filter((assignment) => assignment.variant_id === row.id)
          .map((assignment) => assignment.option_value_id)
      : undefined,
    onHandQuantity:
      row.on_hand_quantity === undefined
        ? undefined
        : Number(row.on_hand_quantity ?? 0),
    reservedQuantity:
      row.reserved_quantity === undefined
        ? undefined
        : Number(row.reserved_quantity ?? 0),
    availableQuantity:
      row.available_quantity === undefined
        ? undefined
        : Number(row.available_quantity ?? 0),
  };
}

function fieldError(status, message, code, field) {
  const error = new AppError(status, message, code);
  error.details = { fields: [field] };
  return error;
}

function translate(error, context = {}) {
  if (error instanceof AppError) throw error;
  if (["40P01", "40001"].includes(error.code))
    throw new AppError(
      409,
      "Catalog data changed concurrently. Reload and try again.",
      "PRODUCT_CONCURRENCY_CONFLICT"
    );
  if (error.code === "23505") {
    if (
      ["catalog_skus_pkey", "product_variants_sku_key"].includes(
        error.constraint
      ) &&
      context.sku
    )
      throw fieldError(
        409,
        `SKU ‘${context.sku}’ is already in use.`,
        "SKU_CONFLICT",
        {
          field: context.entity === "product" ? "simpleSku" : "sku",
          entity: context.entity ?? "variation",
          entityId: context.entityId ?? null,
          message: `SKU ‘${context.sku}’ is already in use.`,
        }
      );
    if (
      error.constraint === "product_option_types_active_name_unique" &&
      context.optionName
    )
      throw fieldError(
        409,
        `An Option named ‘${context.optionName}’ already exists.`,
        "OPTION_NAME_CONFLICT",
        {
          field: "name",
          entity: "option",
          entityId: context.optionTypeId ?? null,
          message: `An Option named ‘${context.optionName}’ already exists.`,
        }
      );
    if (
      error.constraint === "product_option_values_active_value_unique" &&
      context.optionValue
    )
      throw fieldError(
        409,
        `‘${context.optionValue}’ already exists under ${context.optionName || "this Option"}.`,
        "OPTION_VALUE_CONFLICT",
        {
          field: "value",
          entity: "optionValue",
          entityId: context.optionValueId ?? null,
          optionTypeId: context.optionTypeId ?? null,
          message: `‘${context.optionValue}’ already exists under ${context.optionName || "this Option"}.`,
        }
      );
    if (
      error.constraint === "product_variants_active_combination_unique" &&
      context.combination
    )
      throw fieldError(
        409,
        `A Variation with ${context.combination} already exists.`,
        "VARIATION_COMBINATION_CONFLICT",
        {
          field: "optionValueIds",
          entity: "variation",
          entityId: context.entityId ?? null,
          message: `A Variation with ${context.combination} already exists.`,
        }
      );
    throw new AppError(
      409,
      "Catalog data conflicts with an existing record.",
      "PRODUCT_CONFLICT"
    );
  }
  if (error.code === "23514")
    throw new AppError(
      409,
      "Product configuration does not satisfy catalog integrity rules",
      "PRODUCT_INTEGRITY_ERROR"
    );
  if (error.code === "23503")
    throw new AppError(
      409,
      "Product records still have dependent catalog data",
      "PRODUCT_DEPENDENCY_CONFLICT"
    );
  throw error;
}

function validationError(message) {
  return new AppError(422, message, "CATALOG_VALIDATION_ERROR");
}

function variationFieldError(message, code, variant, field, extra = {}) {
  return fieldError(422, message, code, {
    field,
    entity: "variation",
    entityId: variant.id,
    sku: variant.sku,
    message,
    ...extra,
  });
}

function combinationDescription(variant, optionTypes, valuesById) {
  return optionTypes
    .filter((type) => type.isActive)
    .flatMap((type) => {
      const selected = variant.optionValueIds
        .map((id) => valuesById.get(id))
        .find((value) => value?.optionTypeId === type.id);
      return selected ? [`${type.name} = ${selected.value}`] : [];
    })
    .join(" and ");
}

function assertCompleteVariationSelections(variant, optionTypes, valuesById) {
  if (!variant.isActive) return;
  for (const type of optionTypes.filter((item) => item.isActive)) {
    const selected = variant.optionValueIds
      .map((id) => valuesById.get(id))
      .some((value) => value?.optionTypeId === type.id && value.isActive);
    if (!selected) {
      const message = `Variation ‘${variant.sku}’ needs a ${type.name} selection.`;
      throw variationFieldError(
        message,
        "VARIATION_SELECTION_REQUIRED",
        variant,
        "optionValueIds",
        { optionTypeId: type.id }
      );
    }
  }
}

function missingBasePriceError() {
  return validationError(
    "A positive product base price is required before saving Variations"
  );
}

function productSalePriceError(basePriceCents) {
  const message = `Sale price must be lower than the regular price of $${(
    basePriceCents / 100
  ).toFixed(2)}.`;
  return fieldError(422, message, "SALE_PRICE_INVALID", {
    field: "simpleSalePriceCents",
    entity: "product",
    message,
  });
}

function assertSalePrice(variant, effectiveRegularPriceCents) {
  if (
    variant.sale_price_cents !== null &&
    variant.sale_price_cents >= effectiveRegularPriceCents
  ) {
    const message = `Sale price must be lower than the regular price of $${(
      effectiveRegularPriceCents / 100
    ).toFixed(2)}.`;
    throw variationFieldError(
      message,
      "SALE_PRICE_INVALID",
      variant,
      "salePriceCents",
      { regularPriceCents: effectiveRegularPriceCents }
    );
  }
}

function productVersionConflict() {
  return new AppError(
    409,
    "This product was changed by another user. Reload and try again.",
    "PRODUCT_VERSION_CONFLICT"
  );
}

function variantVersionConflict() {
  return new AppError(
    409,
    "This variant was changed by another user. Reload and try again.",
    "VARIANT_VERSION_CONFLICT"
  );
}

function deleteBlocked(kind, message) {
  return new AppError(409, message, `${kind.toUpperCase()}_DELETE_BLOCKED`);
}

async function writeOffDeletionInventory(
  client,
  levels,
  variants,
  actorUserId,
  kind
) {
  const variantsById = new Map(
    variants.map((variant) => [variant.id, variant])
  );
  let writtenOffInventoryQuantity = 0;
  for (const level of levels) {
    const variant = variantsById.get(level.variant_id),
      sku = variant?.sku || "Unavailable";
    if (level.reserved_quantity > 0)
      throw deleteBlocked(
        kind,
        `SKU ${sku} has active reservations. Resolve them before permanent deletion.`
      );
    if (level.on_hand_quantity <= 0) continue;
    const historyId = createId();
    await client.query(
      `INSERT INTO inventory_history
        (id,request_id,variant_id,on_hand_before,on_hand_change,on_hand_after,
         reserved_before,reserved_change,reserved_after,available_before,
         available_after,source,reason,source_reference_type,
         source_reference_id,actor_user_id)
       VALUES ($1,$2,$3,$4,$5,0,0,0,0,$4,0,'catalog_deletion',
               'catalog_deletion','catalog_variant',$6,$7)`,
      [
        historyId,
        createId(),
        level.variant_id,
        level.on_hand_quantity,
        -level.on_hand_quantity,
        level.variant_id,
        actorUserId,
      ]
    );
    await client.query(
      `UPDATE inventory_levels
          SET on_hand_quantity=0,last_history_id=$2,version=version+1,
              updated_at=now(),updated_by_user_id=$3
        WHERE variant_id=$1`,
      [level.variant_id, historyId, actorUserId]
    );
    writtenOffInventoryQuantity += level.on_hand_quantity;
  }
  return writtenOffInventoryQuantity;
}

function positiveInteger(value, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum)
    throw validationError("Pagination values are invalid");
  return parsed;
}

function parseBooleanFilter(value, name) {
  if (value === undefined || value === null || value === "") return null;
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw validationError(`${name} must be true or false`);
}

function uniqueIds(values, name) {
  const ids = values.map((value) => validateUuid(value, name));
  if (new Set(ids).size !== ids.length)
    throw validationError(`${name} identifiers must be unique`);
  return ids;
}

async function loadVariantAssignments(client, productId, optionValueIds) {
  if (!optionValueIds.length) return [];
  const result = await client.query(
    `SELECT value.id option_value_id,value.option_type_id,
            value.price_adjustment_cents,
            value.is_active value_is_active,type.is_active type_is_active
       FROM product_option_values value
       JOIN product_option_types type ON type.id=value.option_type_id
      WHERE value.id=ANY($1::uuid[]) AND type.product_id=$2`,
    [optionValueIds, productId]
  );
  if (result.rowCount !== optionValueIds.length)
    throw validationError("Variant option values must belong to this product");
  if (
    new Set(result.rows.map((row) => row.option_type_id)).size !==
    result.rowCount
  )
    throw validationError(
      "A variant may select only one value per option type"
    );
  return result.rows;
}

async function loadActiveOptionMetadata(client, productId) {
  const types = await client.query(
      `SELECT id,name,true is_active FROM product_option_types
        WHERE product_id=$1 AND is_active ORDER BY display_order,id`,
      [productId]
    ),
    values = await client.query(
      `SELECT value.id,value.option_type_id,value.value,value.is_active
         FROM product_option_values value
         JOIN product_option_types type ON type.id=value.option_type_id
        WHERE type.product_id=$1`,
      [productId]
    );
  return {
    optionTypes: types.rows.map((type) => ({
      id: type.id,
      name: type.name,
      isActive: true,
    })),
    valuesById: new Map(
      values.rows.map((value) => [
        value.id,
        {
          id: value.id,
          value: value.value,
          optionTypeId: value.option_type_id,
          isActive: value.is_active,
        },
      ])
    ),
  };
}

function priceVariant(variant, basePriceCents, assignments) {
  const calculatedRegularPriceCents =
    basePriceCents === null
      ? null
      : calculateVariantRegularPriceCents(
          basePriceCents,
          assignments.map((assignment) => assignment.price_adjustment_cents)
        );
  if (!variant.isRegularPriceOverridden && calculatedRegularPriceCents === null)
    throw missingBasePriceError();
  const regularPriceCents = variant.isRegularPriceOverridden
    ? variant.regularPriceCents
    : calculatedRegularPriceCents;
  assertSalePrice(
    {
      id: variant.id,
      sku: variant.sku,
      sale_price_cents: variant.salePriceCents,
    },
    regularPriceCents
  );
  return { calculatedRegularPriceCents, regularPriceCents };
}

async function recalculateStoredVariants(
  client,
  productId,
  basePriceCents,
  actorUserId
) {
  const variants = await client.query(
    `SELECT id,sku,regular_price_cents,sale_price_cents,
            regular_price_is_overridden
       FROM product_variants
      WHERE product_id=$1
      ORDER BY id
      FOR UPDATE`,
    [productId]
  );
  if (!variants.rowCount) return;
  if (
    basePriceCents === null &&
    variants.rows.some((variant) => !variant.regular_price_is_overridden)
  )
    throw missingBasePriceError();
  const adjustments = await client.query(
    `SELECT assignment.variant_id,value.price_adjustment_cents
       FROM variant_option_values assignment
       JOIN product_option_values value ON value.id=assignment.option_value_id
       JOIN product_variants variant ON variant.id=assignment.variant_id
      WHERE variant.product_id=$1`,
    [productId]
  );
  for (const variant of variants.rows) {
    const calculatedRegularPriceCents = variant.regular_price_is_overridden
      ? null
      : calculateVariantRegularPriceCents(
          basePriceCents,
          adjustments.rows
            .filter((adjustment) => adjustment.variant_id === variant.id)
            .map((adjustment) => adjustment.price_adjustment_cents)
        );
    const effectiveRegularPriceCents = variant.regular_price_is_overridden
      ? variant.regular_price_cents
      : calculatedRegularPriceCents;
    assertSalePrice(variant, effectiveRegularPriceCents);
    if (
      !variant.regular_price_is_overridden &&
      variant.regular_price_cents !== calculatedRegularPriceCents
    )
      await client.query(
        `UPDATE product_variants
            SET regular_price_cents=$2,version=version+1,
                updated_at=now(),updated_by_user_id=$3
          WHERE id=$1`,
        [variant.id, calculatedRegularPriceCents, actorUserId]
      );
  }
}

async function generateAvailableSlug(client, name) {
  const base = slugify(name);
  if (!base)
    throw fieldError(
      422,
      "Product name must contain letters or numbers for its website URL.",
      "PRODUCT_NAME_SLUG_INVALID",
      {
        field: "name",
        entity: "product",
        message:
          "Product name must contain letters or numbers for its website URL.",
      }
    );
  await client.query("SELECT pg_advisory_xact_lock(2026082301)");
  const reserved = await client.query(
    `SELECT normalized_slug slug FROM catalog_products
     UNION
     SELECT normalized_slug slug FROM product_slug_history`
  );
  const used = new Set(reserved.rows.map((row) => row.slug));
  if (!used.has(base)) return base;
  for (let number = 2; ; number += 1) {
    const suffix = `-${number}`,
      candidateBase = base.slice(0, 200 - suffix.length).replace(/-+$/g, ""),
      candidate = `${candidateBase}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}

async function loadVariantPublicAssignments(client, variantId) {
  const result = await client.query(
    `SELECT assignment.variant_id,assignment.option_value_id,
            value.price_adjustment_cents
       FROM variant_option_values assignment
       JOIN product_option_values value ON value.id=assignment.option_value_id
      WHERE assignment.variant_id=$1`,
    [variantId]
  );
  return result.rows;
}

async function insertVariantAssignments(client, variantId, assignments) {
  for (const assignment of assignments)
    await client.query(
      `INSERT INTO variant_option_values
        (variant_id,option_type_id,option_value_id)
       VALUES ($1,$2,$3)`,
      [variantId, assignment.option_type_id, assignment.option_value_id]
    );
}

export function createCatalogProductService({
  pool,
  realtimePublisher = null,
}) {
  async function loadCustomSetGroups(queryable, productId) {
    let result;
    try {
      result = await queryable.query(
        `SELECT group_row.id group_id,group_row.name group_name,
              group_row.required_quantity,group_row.display_order group_order,
              choice.component_sku,choice.display_order choice_order,
              registry.product_id component_product_id,registry.variant_id,
              COALESCE(simple_product.id,variant_product.id) product_id,
              COALESCE(simple_product.name,variant_product.name) product_name,
              COALESCE(simple_product.status,variant_product.status) product_status,
              COALESCE(simple_product.set_type,variant_product.set_type) component_set_type,
              COALESCE(simple_product.sellable_mode,variant_product.sellable_mode) component_sellable_mode,
              variant.is_active variant_is_active,
              CASE WHEN registry.product_id IS NOT NULL THEN simple_product.base_price_cents ELSE variant.regular_price_cents END regular_price_cents,
              CASE WHEN registry.product_id IS NOT NULL THEN simple_product.simple_sale_price_cents ELSE variant.sale_price_cents END sale_price_cents,
              CASE WHEN registry.product_id IS NOT NULL THEN simple_level.available_quantity ELSE variant_level.available_quantity END available_quantity,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('optionName',type.name,'value',value.value) ORDER BY type.display_order)
                FROM variant_option_values assignment JOIN product_option_types type ON type.id=assignment.option_type_id
                JOIN product_option_values value ON value.id=assignment.option_value_id
                WHERE assignment.variant_id=variant.id),'[]'::jsonb) option_values,
              primary_image.id primary_image_id,primary_image.alt_text primary_image_alt_text,primary_image.version primary_image_version
         FROM custom_set_component_groups group_row
         LEFT JOIN custom_set_group_choices choice ON choice.group_id=group_row.id
         LEFT JOIN catalog_skus registry ON registry.sku=choice.component_sku
         LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
         LEFT JOIN simple_inventory_levels simple_level ON simple_level.product_id=simple_product.id
         LEFT JOIN product_variants variant ON variant.id=registry.variant_id
         LEFT JOIN inventory_levels variant_level ON variant_level.variant_id=variant.id
         LEFT JOIN catalog_products variant_product ON variant_product.id=variant.product_id
         LEFT JOIN LATERAL (SELECT image.id,image.alt_text,image.version FROM product_images image
           WHERE image.product_id=COALESCE(simple_product.id,variant_product.id) AND image.archived_at IS NULL AND image.purged_at IS NULL
           ORDER BY image.display_order,image.created_at LIMIT 1) primary_image ON true
          WHERE group_row.custom_set_product_id=$1 ORDER BY group_row.display_order,choice.display_order`,
        [productId]
      );
    } catch (error) {
      if (error?.code !== "42P01") throw error;
      result = await queryable.query(
        `SELECT ('legacy-' || relation.display_order::text) group_id,
                COALESCE(simple_product.name,variant_product.name,relation.component_sku) group_name,
                relation.required_quantity,relation.display_order group_order,
                relation.component_sku,0 choice_order,
                registry.product_id component_product_id,registry.variant_id,
                COALESCE(simple_product.id,variant_product.id) product_id,
                COALESCE(simple_product.name,variant_product.name) product_name,
                COALESCE(simple_product.status,variant_product.status) product_status,
                COALESCE(simple_product.set_type,variant_product.set_type) component_set_type,
                COALESCE(simple_product.sellable_mode,variant_product.sellable_mode) component_sellable_mode,
                variant.is_active variant_is_active,
                CASE WHEN registry.product_id IS NOT NULL THEN simple_product.base_price_cents ELSE variant.regular_price_cents END regular_price_cents,
                CASE WHEN registry.product_id IS NOT NULL THEN simple_product.simple_sale_price_cents ELSE variant.sale_price_cents END sale_price_cents,
                CASE WHEN registry.product_id IS NOT NULL THEN simple_level.available_quantity ELSE variant_level.available_quantity END available_quantity,
                '[]'::jsonb option_values,NULL::uuid primary_image_id,
                NULL::varchar primary_image_alt_text,NULL::integer primary_image_version
           FROM product_set_components relation
           JOIN catalog_skus registry ON registry.sku=relation.component_sku
           LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
           LEFT JOIN simple_inventory_levels simple_level ON simple_level.product_id=simple_product.id
           LEFT JOIN product_variants variant ON variant.id=registry.variant_id
           LEFT JOIN inventory_levels variant_level ON variant_level.variant_id=variant.id
           LEFT JOIN catalog_products variant_product ON variant_product.id=variant.product_id
          WHERE relation.set_product_id=$1 ORDER BY relation.display_order`,
        [productId]
      );
    }
    const groups = new Map();
    for (const row of result.rows) {
      if (!groups.has(row.group_id))
        groups.set(row.group_id, {
          id: row.group_id,
          name: row.group_name,
          requiredQuantity: row.required_quantity,
          displayOrder: row.group_order,
          choices: [],
        });
      if (!row.component_sku) continue;
      const eligible = row.component_product_id
        ? row.product_status === "active" &&
          row.component_sellable_mode === "simple" &&
          row.component_set_type !== "custom"
        : row.product_status === "active" &&
          row.component_sellable_mode === "configurable" &&
          row.variant_is_active === true;
      groups.get(row.group_id).choices.push({
        sku: row.component_sku,
        productId: row.product_id,
        variantId: row.variant_id,
        productName: row.product_name,
        optionValues: row.option_values ?? [],
        regularPriceCents: row.regular_price_cents,
        salePriceCents: row.sale_price_cents,
        effectivePriceCents: row.sale_price_cents ?? row.regular_price_cents,
        availableQuantity: Number(row.available_quantity ?? 0),
        available: eligible && Number(row.available_quantity ?? 0) > 0,
        eligible,
        displayOrder: row.choice_order,
        primaryImage: row.primary_image_id
          ? {
              id: row.primary_image_id,
              altText: row.primary_image_alt_text,
              version: row.primary_image_version,
            }
          : null,
      });
    }
    return [...groups.values()];
  }
  async function activeSetUsing(client, { productId, variantId }) {
    const result = await client.query(
      `SELECT set_product.name,set_product.id
         FROM product_set_components relation
         JOIN catalog_skus registry ON registry.sku=relation.component_sku
         LEFT JOIN product_variants component_variant ON component_variant.id=registry.variant_id
         JOIN catalog_products set_product ON set_product.id=relation.set_product_id
        WHERE set_product.status='active' AND set_product.set_type='custom'
          AND ($1::uuid IS NOT NULL AND (registry.product_id=$1 OR component_variant.product_id=$1) OR
               $2::uuid IS NOT NULL AND registry.variant_id=$2)
        ORDER BY set_product.name LIMIT 1 FOR SHARE OF set_product`,
      [productId ?? null, variantId ?? null]
    );
    return result.rows[0] ?? null;
  }

  async function collectActivationErrors(
    queryable,
    product,
    { requireCurrentStock = false } = {}
  ) {
    const errors = [];
    if (
      product.sellable_mode === "simple" &&
      product.set_type !== "custom" &&
      !product.base_price_cents
    )
      errors.push({
        field: "basePriceCents",
        message: "Add a positive base price.",
      });
    if (!product.brand_id)
      errors.push({ field: "brandId", message: "Select a brand." });
    if (!product.category_id)
      errors.push({ field: "categoryId", message: "Select a category." });
    if (!product.description?.trim())
      errors.push({ field: "description", message: "Add a description." });

    if (product.brand_id) {
      const brand = await queryable.query(
        "SELECT is_active FROM catalog_brands WHERE id=$1 FOR SHARE",
        [product.brand_id]
      );
      if (brand.rows[0]?.is_active !== true)
        errors.push({ field: "brandId", message: "Select an active brand." });
    }
    if (product.category_id) {
      const category = await queryable.query(
        `SELECT category.is_active,
                category.parent_id,
                COALESCE(parent.is_active,true) parent_is_active
           FROM catalog_categories category
           LEFT JOIN catalog_categories parent ON parent.id=category.parent_id
          WHERE category.id=$1
          FOR SHARE OF category`,
        [product.category_id]
      );
      if (
        category.rows[0]?.is_active !== true ||
        category.rows[0]?.parent_is_active !== true
      )
        errors.push({
          field: "categoryId",
          message: "Select an active category with an active parent.",
        });
    }

    const images = await queryable.query(
        `SELECT count(*)::integer count FROM product_images
          WHERE product_id=$1 AND archived_at IS NULL AND purged_at IS NULL`,
        [product.id]
      ),
      optionTypes = await queryable.query(
        `SELECT count(*)::integer count FROM product_option_types
          WHERE product_id=$1 AND is_active`,
        [product.id]
      ),
      variants = await queryable.query(
        `SELECT variant.id,variant.is_default,variant.combination_key,
                count(assignment.option_type_id)::integer assignment_count,
                count(assignment.option_type_id) FILTER (
                  WHERE type.is_active AND value.is_active
                )::integer active_assignment_count
           FROM product_variants variant
           LEFT JOIN variant_option_values assignment ON assignment.variant_id=variant.id
           LEFT JOIN product_option_types type ON type.id=assignment.option_type_id
           LEFT JOIN product_option_values value
             ON value.id=assignment.option_value_id
            AND value.option_type_id=assignment.option_type_id
          WHERE variant.product_id=$1 AND variant.is_active
          GROUP BY variant.id`,
        [product.id]
      );
    if (images.rows[0].count < 1)
      errors.push({
        field: "images",
        message: "Add at least one active product image.",
      });

    const activeTypeCount = optionTypes.rows[0].count;
    if (product.set_type === "custom") {
      if (
        product.base_price_cents !== null ||
        product.simple_sku !== null ||
        product.simple_sale_price_cents !== null ||
        product.simple_low_stock_threshold !== null
      )
        errors.push({
          field: "setType",
          message:
            "Custom Sets cannot have a parent price, SKU, sale price, or threshold.",
        });
      const groups = await loadCustomSetGroups(queryable, product.id);
      if (groups.length < 2 || groups.length > 20)
        errors.push({
          field: "setComponents",
          entity: "set",
          message: "A Custom Set requires between 2 and 20 groups.",
        });
      if (
        groups.some((group) => !group.choices.some((choice) => choice.eligible))
      )
        errors.push({
          field: "setComponents",
          entity: "set",
          message: "Every Custom Set group requires an eligible choice.",
        });
      // Stock gates publication, not continued publication: an already-Active
      // Set stays Active if component inventory later falls.
      if (requireCurrentStock) {
        for (const group of groups) {
          const eligibleChoices = group.choices.filter(
            (choice) => choice.eligible
          );
          if (
            !eligibleChoices.length ||
            eligibleChoices.some(
              (choice) => choice.availableQuantity >= group.requiredQuantity
            )
          )
            continue;
          const availableQuantity = Math.max(
            0,
            ...eligibleChoices.map((choice) => choice.availableQuantity)
          );
          const label =
            group.choices.length === 1
              ? (group.choices[0].productName ?? group.name)
              : group.name;
          errors.push({
            field: "setComponents",
            entity: "set",
            message: `${label} requires ${group.requiredQuantity} ${group.requiredQuantity === 1 ? "unit" : "units"} per set, but only ${availableQuantity} ${availableQuantity === 1 ? "is" : "are"} currently available.`,
          });
        }
      }
      return errors;
    }
    if (product.sellable_mode === "simple") {
      if (!product.simple_sku)
        errors.push({
          field: "simpleSku",
          message: "Add a product SKU.",
        });
      const simpleInventory = await queryable.query(
        "SELECT 1 FROM simple_inventory_levels WHERE product_id=$1",
        [product.id]
      );
      if (!simpleInventory.rowCount)
        errors.push({
          field: "inventory",
          message: "Product inventory is missing.",
        });
      if (activeTypeCount || variants.rowCount)
        errors.push({
          field: "variants",
          message:
            product.set_type === "none"
              ? "Add at least one variant for the active Options, or archive the Options."
              : "Ready and Custom Sets require one Product SKU with no active Options or Variations.",
        });
      return errors;
    }
    if (activeTypeCount === 0) {
      if (
        variants.rowCount !== 1 ||
        variants.rows[0]?.is_default !== true ||
        variants.rows[0]?.assignment_count !== 0
      )
        errors.push({
          field: "variants",
          message:
            "Reactivate the retained no-Option variant, or return to Draft and use Remove all variants.",
        });
    } else {
      if (!variants.rowCount)
        errors.push({
          field: "variants",
          message: "Add at least one active variant.",
        });
      if (variants.rows.some((variant) => variant.is_default))
        errors.push({
          field: "variants",
          message:
            "A retained legacy no-Option variant cannot be active with Options.",
        });
      if (
        variants.rows.some(
          (variant) =>
            variant.assignment_count !== activeTypeCount ||
            variant.active_assignment_count !== activeTypeCount
        )
      )
        errors.push({
          field: "variants",
          message:
            "Every active variant must select one active value for every active option type.",
        });
    }
    return errors;
  }

  function throwActivationErrors(errors) {
    if (!errors.length) return;
    const error = new AppError(
      409,
      errors.map(({ message }) => message).join(" "),
      "PRODUCT_ACTIVATION_INCOMPLETE"
    );
    error.details = { fields: errors };
    throw error;
  }

  async function listProducts(filters = {}) {
    const page = positiveInteger(filters.page, 1);
    const pageSize = positiveInteger(filters.pageSize, 25, 100);
    const offset = (page - 1) * pageSize;
    const values = [];
    const where = [];
    const status = String(filters.status ?? "")
      .trim()
      .toLowerCase();
    if (status && status !== "all") {
      if (!PRODUCT_STATUSES.has(status))
        throw validationError("Product status filter is invalid");
      values.push(status);
      where.push(`product.status=$${values.length}`);
    } else if (!status) {
      where.push("product.status<>'archived'");
    }
    const search = String(filters.search ?? "").trim();
    if (search) {
      values.push(`%${search}%`);
      where.push(
        `(product.name ILIKE $${values.length} OR product.slug ILIKE $${values.length} OR product.id::text ILIKE $${values.length} OR product.simple_sku ILIKE $${values.length} OR EXISTS (
          SELECT 1 FROM product_variants searched_variant
           WHERE searched_variant.product_id=product.id AND searched_variant.sku ILIKE $${values.length}
        ))`
      );
    }
    if (filters.categoryId) {
      values.push(validateUuid(filters.categoryId, "Category"));
      where.push(
        `product.category_id IN (${categoryDescendantIdsSql(`$${values.length}`)})`
      );
    }
    if (filters.brandId) {
      values.push(validateUuid(filters.brandId, "Brand"));
      where.push(`product.brand_id=$${values.length}`);
    }
    const featured = parseBooleanFilter(filters.featured, "Featured");
    if (featured !== null) {
      values.push(featured);
      where.push(`product.is_featured=$${values.length}`);
    }
    const stockState = String(filters.stockState ?? "")
      .trim()
      .toLowerCase();
    if (stockState) {
      if (!STOCK_STATES.has(stockState))
        throw validationError("Stock-state filter is invalid");
      if (stockState === "sold_out")
        where.push("COALESCE(stock.available_quantity,0)<=0");
      else if (stockState === "low_stock")
        where.push(
          "COALESCE(stock.available_quantity,0)>0 AND COALESCE(stock.has_low_stock,false)"
        );
      else
        where.push(
          "COALESCE(stock.available_quantity,0)>0 AND NOT COALESCE(stock.has_low_stock,false)"
        );
    }
    values.push(pageSize, offset);
    const result = await pool.query(
      `SELECT product.*,brand.name brand_name,category.name category_name,
              image_summary.image_count,image_summary.primary_image_id,
              image_summary.primary_image_version,image_summary.primary_image_alt_text,
              stock.variant_count,stock.minimum_price_cents,stock.maximum_price_cents,
              stock.on_hand_quantity,stock.reserved_quantity,stock.available_quantity,
              stock.has_low_stock,
              count(*) OVER()::integer total_count
         FROM catalog_products product
         LEFT JOIN catalog_brands brand ON brand.id=product.brand_id
         LEFT JOIN catalog_categories category ON category.id=product.category_id
         LEFT JOIN LATERAL (
           SELECT count(*)::integer image_count,
                  (array_agg(image.id ORDER BY image.display_order,image.created_at))[1] primary_image_id,
                  (array_agg(image.version ORDER BY image.display_order,image.created_at))[1] primary_image_version,
                  (array_agg(image.alt_text ORDER BY image.display_order,image.created_at))[1] primary_image_alt_text
             FROM product_images image
            WHERE image.product_id=product.id AND image.archived_at IS NULL
         ) image_summary ON true
         ${PUBLIC_PRICING_JOIN_SQL}
         LEFT JOIN LATERAL (
           SELECT 0::integer variant_count,
                  ${PUBLIC_MINIMUM_PRICE_SQL} minimum_price_cents,
                  ${PUBLIC_MAXIMUM_PRICE_SQL} maximum_price_cents,
                  0::integer on_hand_quantity,0::integer reserved_quantity,
                  (${PUBLIC_AVAILABLE_QUANTITY_SQL})::integer available_quantity,
                  (${PUBLIC_AVAILABLE_QUANTITY_SQL})>0 AND product.simple_low_stock_threshold IS NOT NULL AND (${PUBLIC_AVAILABLE_QUANTITY_SQL})<=product.simple_low_stock_threshold has_low_stock
            WHERE product.set_type='custom'
           UNION ALL
           SELECT 0::integer variant_count,
                  COALESCE(product.simple_sale_price_cents,product.base_price_cents) minimum_price_cents,
                  COALESCE(product.simple_sale_price_cents,product.base_price_cents) maximum_price_cents,
                  COALESCE(simple_level.on_hand_quantity,0)::integer on_hand_quantity,
                  COALESCE(simple_level.reserved_quantity,0)::integer reserved_quantity,
                  COALESCE(simple_level.available_quantity,0)::integer available_quantity,
                  COALESCE(simple_level.available_quantity>0 AND product.simple_low_stock_threshold IS NOT NULL AND simple_level.available_quantity<=product.simple_low_stock_threshold,false) has_low_stock
             FROM simple_inventory_levels simple_level
            WHERE simple_level.product_id=product.id AND product.sellable_mode='simple' AND product.set_type<>'custom'
           UNION ALL
           SELECT count(*)::integer variant_count,
                  min(COALESCE(variant.sale_price_cents,variant.regular_price_cents)) minimum_price_cents,
                  max(COALESCE(variant.sale_price_cents,variant.regular_price_cents)) maximum_price_cents,
                  COALESCE(sum(level.on_hand_quantity),0)::integer on_hand_quantity,
                  COALESCE(sum(level.reserved_quantity),0)::integer reserved_quantity,
                  COALESCE(sum(level.available_quantity),0)::integer available_quantity,
                  COALESCE(bool_or(level.available_quantity>0 AND variant.low_stock_threshold IS NOT NULL AND level.available_quantity<=variant.low_stock_threshold),false) has_low_stock
             FROM product_variants variant
             LEFT JOIN inventory_levels level ON level.variant_id=variant.id
            WHERE variant.product_id=product.id AND variant.is_active AND product.sellable_mode='configurable'
            HAVING product.sellable_mode='configurable'
         ) stock ON true
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY product.updated_at DESC,product.normalized_slug,product.id
         LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values
    );
    let total = Number(result.rows[0]?.total_count ?? 0);
    if (result.rowCount === 0 && page > 1) {
      const count = await pool.query(
        `SELECT count(*)::integer total
           FROM catalog_products product
           LEFT JOIN LATERAL (
             SELECT (${PUBLIC_AVAILABLE_QUANTITY_SQL})::integer available_quantity,
                    (${PUBLIC_AVAILABLE_QUANTITY_SQL})>0 AND product.simple_low_stock_threshold IS NOT NULL AND (${PUBLIC_AVAILABLE_QUANTITY_SQL})<=product.simple_low_stock_threshold has_low_stock
              WHERE product.set_type='custom'
             UNION ALL
             SELECT COALESCE(simple_level.available_quantity,0)::integer available_quantity,
                    COALESCE(simple_level.available_quantity>0 AND product.simple_low_stock_threshold IS NOT NULL AND simple_level.available_quantity<=product.simple_low_stock_threshold,false) has_low_stock
               FROM simple_inventory_levels simple_level
              WHERE simple_level.product_id=product.id AND product.sellable_mode='simple' AND product.set_type<>'custom'
             UNION ALL
             SELECT COALESCE(sum(level.available_quantity),0)::integer available_quantity,
                    COALESCE(bool_or(level.available_quantity>0 AND variant.low_stock_threshold IS NOT NULL AND level.available_quantity<=variant.low_stock_threshold),false) has_low_stock
               FROM product_variants variant
               LEFT JOIN inventory_levels level ON level.variant_id=variant.id
              WHERE variant.product_id=product.id AND variant.is_active AND product.sellable_mode='configurable'
              HAVING product.sellable_mode='configurable'
           ) stock ON true
           ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`,
        values.slice(0, -2)
      );
      total = Number(count.rows[0].total);
    }
    return {
      products: result.rows.map(publicProduct),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: total ? Math.ceil(total / pageSize) : 0,
      },
    };
  }

  async function getProduct(id) {
    validateUuid(id, "Product");
    const result = await pool.query(
      `SELECT product.*,brand.name brand_name,category.name category_name
         FROM catalog_products product
         LEFT JOIN catalog_brands brand ON brand.id=product.brand_id
         LEFT JOIN catalog_categories category ON category.id=product.category_id
        WHERE product.id=$1`,
      [id]
    );
    if (!result.rowCount)
      throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
    const [
      facts,
      types,
      values,
      variants,
      assignments,
      images,
      completeLook,
      simpleInventory,
      customSetGroups,
    ] = await Promise.all([
      pool.query(
        "SELECT id,label,value,display_order FROM product_quick_facts WHERE product_id=$1 ORDER BY display_order",
        [id]
      ),
      pool.query(
        `SELECT id,name,display_order,is_active,archived_at,created_at,updated_at
             FROM product_option_types WHERE product_id=$1
            ORDER BY is_active DESC,display_order,normalized_name`,
        [id]
      ),
      pool.query(
        `SELECT value.id,value.option_type_id,value.value,value.display_order,
                  value.price_adjustment_cents,
                  value.is_active,value.archived_at,value.created_at,value.updated_at
             FROM product_option_values value
             JOIN product_option_types type ON type.id=value.option_type_id
            WHERE type.product_id=$1
            ORDER BY type.is_active DESC,type.display_order,value.is_active DESC,value.display_order,value.normalized_value`,
        [id]
      ),
      pool.query(
        `SELECT variant.*,
                  EXISTS(SELECT 1 FROM inventory_history history
                          WHERE history.variant_id=variant.id) has_inventory_history,
                  COALESCE(level.on_hand_quantity,0) on_hand_quantity,
                  COALESCE(level.reserved_quantity,0) reserved_quantity,
                  COALESCE(level.available_quantity,0) available_quantity
             FROM product_variants variant
             LEFT JOIN inventory_levels level ON level.variant_id=variant.id
            WHERE variant.product_id=$1
            ORDER BY variant.is_active DESC,variant.created_at,variant.sku`,
        [id]
      ),
      pool.query(
        `SELECT assignment.variant_id,assignment.option_type_id,assignment.option_value_id,
                  value.price_adjustment_cents
             FROM variant_option_values assignment
             JOIN product_variants variant ON variant.id=assignment.variant_id
             JOIN product_option_values value ON value.id=assignment.option_value_id
            WHERE variant.product_id=$1`,
        [id]
      ),
      pool.query(
        `SELECT * FROM product_images WHERE product_id=$1
            ORDER BY (archived_at IS NULL) DESC,display_order,created_at`,
        [id]
      ),
      pool.query(
        `SELECT relation.related_product_id id,product.name,product.status,relation.display_order,
                primary_image.id primary_image_id,primary_image.alt_text primary_image_alt_text,
                primary_image.version primary_image_version
             FROM product_complete_look relation
             JOIN catalog_products product ON product.id=relation.related_product_id
             LEFT JOIN LATERAL (
               SELECT image.id,image.alt_text,image.version
                 FROM product_images image
                WHERE image.product_id=product.id AND image.archived_at IS NULL
                  AND image.purged_at IS NULL
                ORDER BY image.display_order,image.created_at LIMIT 1
             ) primary_image ON true
            WHERE relation.product_id=$1
            ORDER BY relation.display_order`,
        [id]
      ),
      pool.query(
        `SELECT version simple_inventory_version,on_hand_quantity,reserved_quantity,available_quantity
             FROM simple_inventory_levels WHERE product_id=$1`,
        [id]
      ),
      loadCustomSetGroups(pool, id),
    ]);
    const derivedSetAvailability = customSetGroups.length
      ? Math.min(
          ...customSetGroups.map((group) =>
            Math.max(
              0,
              ...group.choices
                .filter((choice) => choice.eligible)
                .map((choice) =>
                  Math.floor(choice.availableQuantity / group.requiredQuantity)
                )
            )
          )
        )
      : 0;
    const productRow = {
      ...result.rows[0],
      ...(simpleInventory.rows[0] ?? {}),
      ...(result.rows[0].set_type === "custom"
        ? {
            on_hand_quantity: 0,
            reserved_quantity: 0,
            available_quantity: derivedSetAvailability,
            has_low_stock:
              derivedSetAvailability > 0 &&
              derivedSetAvailability <=
                result.rows[0].simple_low_stock_threshold,
          }
        : {}),
    };
    return {
      ...publicProduct(productRow),
      quickFacts: facts.rows.map((row) => ({
        id: row.id,
        label: row.label,
        value: row.value,
        displayOrder: row.display_order,
      })),
      optionTypes: types.rows.map((type) => ({
        id: type.id,
        name: type.name,
        displayOrder: type.display_order,
        isActive: type.is_active,
        archivedAt: type.archived_at,
        createdAt: type.created_at,
        updatedAt: type.updated_at,
        values: values.rows
          .filter((value) => value.option_type_id === type.id)
          .map((value) => ({
            id: value.id,
            value: value.value,
            priceAdjustmentCents: value.price_adjustment_cents,
            displayOrder: value.display_order,
            isActive: value.is_active,
            archivedAt: value.archived_at,
            createdAt: value.created_at,
            updatedAt: value.updated_at,
          })),
      })),
      variants: variants.rows.map((variant) =>
        publicVariant(variant, assignments.rows, productRow.base_price_cents)
      ),
      images: images.rows.map((image) => ({
        id: image.id,
        altText: image.alt_text,
        displayOrder: image.display_order,
        version: image.version,
        mediaType: image.media_type,
        mainWidth: image.main_width,
        mainHeight: image.main_height,
        mainByteSize: image.main_byte_size,
        thumbnailWidth: image.thumbnail_width,
        thumbnailHeight: image.thumbnail_height,
        thumbnailByteSize: image.thumbnail_byte_size,
        archivedAt: image.archived_at,
        restoredAt: image.restored_at,
        purgeAfter: image.purge_after,
        purgedAt: image.purged_at,
        createdAt: image.created_at,
        updatedAt: image.updated_at,
      })),
      completeLook: completeLook.rows.map((item) => ({
        id: item.id,
        name: item.name,
        status: item.status,
        displayOrder: item.display_order,
        primaryImage: item.primary_image_id
          ? {
              id: item.primary_image_id,
              altText: item.primary_image_alt_text,
              version: item.primary_image_version,
            }
          : null,
      })),
      customSetGroups,
      customSetPriceRange:
        result.rows[0].set_type === "custom" &&
        customSetGroups.length >= 2 &&
        customSetGroups.every((group) => group.choices.length)
          ? customSetPriceRange(customSetGroups, {
              mode: result.rows[0].custom_set_pricing_mode,
              discountBasisPoints:
                result.rows[0].custom_set_discount_basis_points,
              manualPriceCents: result.rows[0].custom_set_manual_price_cents,
            })
          : null,
      setComponents: [],
    };
  }

  async function createProduct(input, actorUserId) {
    const generatedSlug = slugify(
        typeof input?.name === "string" ? input.name : ""
      ),
      value = validateProduct({ ...input, slug: generatedSlug });
    const id = createId();
    const client = await pool.connect();
    let conflictContext = null;
    try {
      await client.query("BEGIN");
      value.slug = await generateAvailableSlug(client, value.name);
      conflictContext = {
        sku: value.simpleSku,
        entity: "product",
        entityId: id,
      };
      const result = await client.query(
        `INSERT INTO catalog_products
          (id,name,slug,brand_id,category_id,description,ingredients,how_to_use,warnings,
           is_featured,base_price_cents,sellable_mode,set_type,simple_sku,simple_sale_price_cents,
           simple_low_stock_threshold,custom_set_pricing_mode,created_by_user_id,updated_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18)
         RETURNING *`,
        [
          id,
          value.name,
          value.slug,
          value.brandId,
          value.categoryId,
          value.description,
          value.ingredients,
          value.howToUse,
          value.warnings,
          value.isFeatured,
          value.setType === "custom" ? null : (value.basePriceCents ?? null),
          value.sellableMode ?? "configurable",
          value.setType ?? "none",
          value.setType === "custom" ? null : (value.simpleSku ?? null),
          value.setType === "custom"
            ? null
            : (value.simpleSalePriceCents ?? null),
          value.setType === "custom"
            ? null
            : (value.simpleLowStockThreshold ?? null),
          value.setType === "custom" ? "automatic" : null,
          actorUserId,
        ]
      );
      if (
        result.rows[0].sellable_mode === "simple" &&
        result.rows[0].set_type !== "custom"
      )
        await client.query(
          `INSERT INTO simple_inventory_levels(product_id,updated_by_user_id)
           VALUES ($1,$2)`,
          [id, actorUserId]
        );
      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.created",
        targetType: "catalog_product",
        targetId: id,
      });
      await client.query("COMMIT");
      return publicProduct(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error, conflictContext);
    } finally {
      client.release();
    }
  }

  async function updateProduct(id, input, actorUserId) {
    validateUuid(id, "Product");
    const value = validateProduct(input);
    validateVersion(value.version);
    const client = await pool.connect();
    let conflictContext = null;
    try {
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT * FROM catalog_products WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!current.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      if (current.rows[0].version !== value.version)
        throw productVersionConflict();
      if (
        value.setType !== undefined &&
        value.setType !== current.rows[0].set_type
      )
        throw new AppError(
          409,
          "Save Set & Bundles configuration with the Product Editor.",
          "SET_CONFIGURATION_REQUIRED"
        );
      const retainedVariants = await client.query(
        "SELECT count(*)::integer count FROM product_variants WHERE product_id=$1",
        [id]
      );
      const reconcileToProductInventory =
        current.rows[0].sellable_mode === "configurable" &&
        retainedVariants.rows[0].count === 0;
      const basePriceCents =
        value.basePriceCents === undefined
          ? current.rows[0].base_price_cents
          : value.basePriceCents;
      const sellableMode = reconcileToProductInventory
        ? "simple"
        : current.rows[0].sellable_mode;
      if (
        value.sellableMode !== undefined &&
        value.sellableMode !== current.rows[0].sellable_mode &&
        value.sellableMode !== sellableMode
      )
        throw new AppError(
          409,
          "The product inventory state changed. Reload and try again.",
          "SELLABLE_MODE_CONVERSION_REQUIRED"
        );
      const simpleSku =
          value.simpleSku === undefined
            ? current.rows[0].simple_sku
            : value.simpleSku,
        simpleSalePriceCents =
          value.simpleSalePriceCents === undefined
            ? current.rows[0].simple_sale_price_cents
            : value.simpleSalePriceCents,
        simpleLowStockThreshold =
          value.simpleLowStockThreshold === undefined
            ? current.rows[0].simple_low_stock_threshold
            : value.simpleLowStockThreshold;
      conflictContext = {
        sku: simpleSku,
        entity: "product",
        entityId: id,
      };
      if (
        simpleSalePriceCents !== null &&
        (basePriceCents === null || simpleSalePriceCents >= basePriceCents)
      )
        throw basePriceCents === null
          ? validationError(
              "A positive Base price is required before setting a sale price."
            )
          : productSalePriceError(basePriceCents);
      const result = await client.query(
        `UPDATE catalog_products
            SET name=$2,brand_id=$3,category_id=$4,description=$5,
                ingredients=$6,how_to_use=$7,warnings=$8,is_featured=$9,
                base_price_cents=$10,sellable_mode=$11,simple_sku=$12,simple_sale_price_cents=$13,
                simple_low_stock_threshold=$14,
                version=version+1,updated_at=now(),updated_by_user_id=$15
          WHERE id=$1 AND version=$16
          RETURNING *`,
        [
          id,
          value.name,
          value.brandId,
          value.categoryId,
          value.description,
          value.ingredients,
          value.howToUse,
          value.warnings,
          value.isFeatured,
          basePriceCents,
          sellableMode,
          simpleSku,
          simpleSalePriceCents,
          simpleLowStockThreshold,
          actorUserId,
          value.version,
        ]
      );
      if (!result.rowCount) throw productVersionConflict();
      if (
        current.rows[0].sellable_mode === "configurable" &&
        current.rows[0].base_price_cents !== null &&
        basePriceCents === null
      )
        await client.query(
          `UPDATE product_variants SET regular_price_is_overridden=true,
             version=version+1,updated_at=now(),updated_by_user_id=$2
           WHERE product_id=$1 AND NOT regular_price_is_overridden`,
          [id, actorUserId]
        );
      if (reconcileToProductInventory)
        await client.query(
          `INSERT INTO simple_inventory_levels(product_id,updated_by_user_id)
           VALUES ($1,$2) ON CONFLICT (product_id) DO NOTHING`,
          [id, actorUserId]
        );
      await recalculateStoredVariants(client, id, basePriceCents, actorUserId);
      if (result.rows[0].status === "active")
        throwActivationErrors(
          await collectActivationErrors(client, result.rows[0])
        );
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.updated",
        targetType: "catalog_product",
        targetId: id,
        metadata: {},
      });
      await client.query("COMMIT");
      return publicProduct(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      conflictContext = conflictContext ?? {
        sku: value.simpleSku,
        entity: "product",
        entityId: id,
      };
      translate(error, conflictContext);
    } finally {
      client.release();
    }
  }

  async function replaceQuickFacts(id, input, actorUserId) {
    validateUuid(id, "Product");
    const facts = validateQuickFacts(input?.quickFacts);
    validateVersion(input?.version);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `UPDATE catalog_products
            SET version=version+1,updated_at=now(),updated_by_user_id=$3
          WHERE id=$1 AND version=$2
          RETURNING version`,
        [id, input.version, actorUserId]
      );
      if (!updated.rowCount) throw productVersionConflict();
      await client.query(
        "DELETE FROM product_quick_facts WHERE product_id=$1",
        [id]
      );
      for (const [order, fact] of facts.entries())
        await client.query(
          `INSERT INTO product_quick_facts
            (id,product_id,label,value,display_order)
           VALUES ($1,$2,$3,$4,$5)`,
          [createId(), id, fact.label, fact.value, order]
        );
      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.quick_facts_updated",
        targetType: "catalog_product",
        targetId: id,
      });
      await client.query("COMMIT");
      return { version: updated.rows[0].version };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function replaceConfiguration(id, input, actorUserId) {
    validateUuid(id, "Product");
    validateVersion(input?.version);
    if (!Array.isArray(input?.optionTypes) || !Array.isArray(input?.variants))
      throw validationError("Option types and variants must be arrays");
    const optionTypes = input.optionTypes.map((type) => {
      const value = validateOptionType(type);
      return {
        ...value,
        id: value.id ?? createId(),
        values: value.values.map((optionValue) => ({
          ...optionValue,
          id: optionValue.id ?? createId(),
        })),
      };
    });
    if (optionTypes.filter((type) => type.isActive).length > 5)
      throw validationError(
        "A product may have at most five active option types"
      );
    if (new Set(optionTypes.map((type) => type.id)).size !== optionTypes.length)
      throw validationError("Option type identifiers must be unique");
    const allValues = optionTypes.flatMap((type) =>
      type.values.map((value) => ({ ...value, optionTypeId: type.id }))
    );
    if (new Set(allValues.map((value) => value.id)).size !== allValues.length)
      throw validationError("Option value identifiers must be unique");
    if (
      optionTypes.some(
        (type) => !type.isActive && type.values.some((value) => value.isActive)
      )
    )
      throw validationError("Archived option types cannot have active values");

    const variants = input.variants.map((variant) => {
      const value = validateVariant(variant);
      return { ...value, id: value.id ?? createId() };
    });
    if (
      variants.filter((variant) => variant.isActive).length >
      MAX_ACTIVE_VARIANTS
    )
      throw validationError("A product may have at most 500 active variants");
    if (new Set(variants.map((variant) => variant.id)).size !== variants.length)
      throw validationError("Variant identifiers must be unique");

    const activeTypeNames = new Map(),
      valuesById = new Map(allValues.map((value) => [value.id, value]));
    for (const type of optionTypes.filter((item) => item.isActive)) {
      const normalizedName = type.name.trim().toLowerCase();
      if (activeTypeNames.has(normalizedName))
        throw fieldError(
          409,
          `An Option named ‘${type.name}’ already exists.`,
          "OPTION_NAME_CONFLICT",
          {
            field: "name",
            entity: "option",
            entityId: type.id,
            message: `An Option named ‘${type.name}’ already exists.`,
          }
        );
      activeTypeNames.set(normalizedName, type.id);
      const activeValues = new Set();
      for (const value of type.values.filter((item) => item.isActive)) {
        const normalizedValue = value.value.trim().toLowerCase();
        if (activeValues.has(normalizedValue))
          throw fieldError(
            409,
            `‘${value.value}’ already exists under ${type.name}.`,
            "OPTION_VALUE_CONFLICT",
            {
              field: "value",
              entity: "optionValue",
              entityId: value.id,
              optionTypeId: type.id,
              message: `‘${value.value}’ already exists under ${type.name}.`,
            }
          );
        activeValues.add(normalizedValue);
      }
    }
    const activeCombinations = new Map();
    for (const variant of variants.filter((item) => item.isActive)) {
      assertCompleteVariationSelections(variant, optionTypes, valuesById);
      if (activeCombinations.has(variant.combinationKey)) {
        const combination = combinationDescription(
          variant,
          optionTypes,
          valuesById
        );
        throw variationFieldError(
          `A Variation with ${combination} already exists.`,
          "VARIATION_COMBINATION_CONFLICT",
          variant,
          "optionValueIds"
        );
      }
      activeCombinations.set(variant.combinationKey, variant.id);
    }

    const client = await pool.connect();
    let conflictContext = null;
    try {
      await client.query("BEGIN");
      const product = await client.query(
        "SELECT * FROM catalog_products WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      if ((product.rows[0].set_type ?? "none") !== "none")
        throw new AppError(
          409,
          "Ready and Custom Sets cannot have active Options or Variations.",
          "SET_CONFIGURATION_CONFLICT"
        );
      if (product.rows[0].status !== "draft")
        throw new AppError(
          409,
          "Option structure can be changed only while the product is Draft",
          "PRODUCT_NOT_DRAFT"
        );
      if (product.rows[0].version !== input.version)
        throw productVersionConflict();

      const existingTypesResult = await client.query(
          "SELECT * FROM product_option_types WHERE product_id=$1 FOR UPDATE",
          [id]
        ),
        existingValuesResult = await client.query(
          `SELECT value.* FROM product_option_values value
              JOIN product_option_types type ON type.id=value.option_type_id
             WHERE type.product_id=$1 FOR UPDATE OF value`,
          [id]
        ),
        existingVariantsResult = await client.query(
          "SELECT * FROM product_variants WHERE product_id=$1 FOR UPDATE",
          [id]
        );
      const existingTypes = new Map(
        existingTypesResult.rows.map((row) => [row.id, row])
      );
      const existingValues = new Map(
        existingValuesResult.rows.map((row) => [row.id, row])
      );
      const existingVariants = new Map(
        existingVariantsResult.rows.map((row) => [row.id, row])
      );
      if (existingVariants.size > 0 && variants.length === 0)
        throw new AppError(
          409,
          "Use Remove all variants to combine stock and remove the final retained variants safely.",
          "REMOVE_ALL_VARIANTS_REQUIRED"
        );
      const beginsVariantSelling =
        product.rows[0].sellable_mode === "simple" &&
        existingVariants.size === 0 &&
        variants.length > 0;
      let sourceInventory = null,
        stockAllocations = null;
      if (beginsVariantSelling) {
        const activeOptionCount = optionTypes.filter(
            (type) => type.isActive
          ).length,
          activeVariants = variants.filter((variant) => variant.isActive);
        if (!activeOptionCount)
          throw validationError(
            "Add at least one active Option before creating variants"
          );
        if (!activeVariants.length)
          throw validationError("Create at least one active variant");
        if (!Array.isArray(input.stockAllocations))
          throw validationError(
            "Allocate all product stock across the active variants"
          );
        stockAllocations = new Map();
        for (const allocation of input.stockAllocations) {
          const variantId = validateUuid(allocation?.variantId, "Variant"),
            quantity = Number(allocation?.quantity);
          if (!Number.isSafeInteger(quantity) || quantity < 0)
            throw validationError(
              "Stock allocations must be nonnegative integers"
            );
          if (stockAllocations.has(variantId))
            throw validationError("Each variant may be allocated once");
          stockAllocations.set(variantId, quantity);
        }
        if (
          stockAllocations.size !== activeVariants.length ||
          activeVariants.some((variant) => !stockAllocations.has(variant.id))
        )
          throw validationError("Allocate stock to every active variant");
        sourceInventory = await client.query(
          "SELECT * FROM simple_inventory_levels WHERE product_id=$1 FOR UPDATE",
          [id]
        );
        if (!sourceInventory.rowCount)
          throw new AppError(
            409,
            "Product inventory is missing",
            "SIMPLE_INVENTORY_MISSING"
          );
        if (sourceInventory.rows[0].reserved_quantity)
          throw new AppError(
            409,
            "Release all reservations before creating the first variants",
            "VARIANT_STOCK_ALLOCATION_RESERVED"
          );
        const allocated = [...stockAllocations.values()].reduce(
          (sum, quantity) => sum + quantity,
          0
        );
        /* A conversion must conserve the Simple product's stock exactly. A
           product that never held stock has nothing to conserve, so each new
           variant may take its own starting stock. */
        if (
          sourceInventory.rows[0].on_hand_quantity > 0 &&
          allocated !== sourceInventory.rows[0].on_hand_quantity
        )
          throw fieldError(
            422,
            `Variation stock must total ${sourceInventory.rows[0].on_hand_quantity} units. Currently assigned: ${allocated}.`,
            "STOCK_ALLOCATION_TOTAL_MISMATCH",
            {
              field: "stockAllocations",
              entity: "variations",
              expectedQuantity: sourceInventory.rows[0].on_hand_quantity,
              assignedQuantity: allocated,
              message: `Variation stock must total ${sourceInventory.rows[0].on_hand_quantity} units. Currently assigned: ${allocated}.`,
            }
          );
      }

      for (const type of optionTypes) {
        const prior = existingTypes.get(type.id);
        if (prior && prior.product_id !== id)
          throw validationError("Option type does not belong to this product");
      }
      for (const value of allValues) {
        const prior = existingValues.get(value.id);
        if (prior && prior.option_type_id !== value.optionTypeId)
          throw validationError(
            "Option values cannot move between option types"
          );
      }
      for (const variant of variants) {
        const prior = existingVariants.get(variant.id);
        if (prior && prior.version !== variant.version)
          throw variantVersionConflict();
        if (prior && variant.version === undefined)
          throw validationError("Existing variants require a version");
      }

      await client.query(
        `UPDATE product_variants
            SET is_active=false,archived_at=COALESCE(archived_at,now()),
                archived_by_user_id=COALESCE(archived_by_user_id,$2),
                version=version+1,updated_at=now(),updated_by_user_id=$2
          WHERE product_id=$1 AND is_active`,
        [id, actorUserId]
      );
      await client.query(
        `UPDATE product_option_values value
            SET is_active=false,archived_at=COALESCE(value.archived_at,now()),
                archived_by_user_id=COALESCE(value.archived_by_user_id,$2),
                updated_at=now(),updated_by_user_id=$2
           FROM product_option_types type
          WHERE value.option_type_id=type.id AND type.product_id=$1
            AND value.is_active`,
        [id, actorUserId]
      );
      await client.query(
        `UPDATE product_option_types
            SET is_active=false,archived_at=COALESCE(archived_at,now()),
                archived_by_user_id=COALESCE(archived_by_user_id,$2),
                updated_at=now(),updated_by_user_id=$2
          WHERE product_id=$1 AND is_active`,
        [id, actorUserId]
      );

      for (const [typeOrder, type] of optionTypes.entries()) {
        conflictContext = {
          optionName: type.name,
          optionTypeId: type.id,
        };
        if (existingTypes.has(type.id))
          await client.query(
            `UPDATE product_option_types
                SET name=$3,display_order=$4,is_active=$5,
                    archived_at=CASE WHEN $5 THEN NULL ELSE COALESCE(archived_at,now()) END,
                    archived_by_user_id=CASE WHEN $5 THEN NULL::uuid ELSE COALESCE(archived_by_user_id,$6) END,
                    updated_at=now(),updated_by_user_id=$6
              WHERE id=$1 AND product_id=$2`,
            [type.id, id, type.name, typeOrder, type.isActive, actorUserId]
          );
        else
          await client.query(
            `INSERT INTO product_option_types
              (id,product_id,name,display_order,is_active,archived_at,archived_by_user_id,
               created_by_user_id,updated_by_user_id)
             VALUES ($1,$2,$3,$4,$5,CASE WHEN $5 THEN NULL ELSE now() END,
                     CASE WHEN $5 THEN NULL::uuid ELSE $6 END,$6,$6)`,
            [type.id, id, type.name, typeOrder, type.isActive, actorUserId]
          );
        for (const [valueOrder, value] of type.values.entries()) {
          conflictContext = {
            optionName: type.name,
            optionTypeId: type.id,
            optionValue: value.value,
            optionValueId: value.id,
          };
          if (existingValues.has(value.id))
            await client.query(
              `UPDATE product_option_values
                  SET value=$3,display_order=$4,price_adjustment_cents=$5,is_active=$6,
                      archived_at=CASE WHEN $6 THEN NULL ELSE COALESCE(archived_at,now()) END,
                      archived_by_user_id=CASE WHEN $6 THEN NULL::uuid ELSE COALESCE(archived_by_user_id,$7) END,
                      updated_at=now(),updated_by_user_id=$7
                WHERE id=$1 AND option_type_id=$2`,
              [
                value.id,
                type.id,
                value.value,
                valueOrder,
                value.priceAdjustmentCents,
                type.isActive && value.isActive,
                actorUserId,
              ]
            );
          else
            await client.query(
              `INSERT INTO product_option_values
                (id,option_type_id,value,display_order,price_adjustment_cents,is_active,archived_at,
                 archived_by_user_id,created_by_user_id,updated_by_user_id)
               VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $6 THEN NULL ELSE now() END,
                       CASE WHEN $6 THEN NULL::uuid ELSE $7 END,$7,$7)`,
              [
                value.id,
                type.id,
                value.value,
                valueOrder,
                value.priceAdjustmentCents,
                type.isActive && value.isActive,
                actorUserId,
              ]
            );
        }
      }

      const availableValueIds = new Set(allValues.map((value) => value.id));
      for (const variant of variants) {
        conflictContext = {
          sku: variant.sku,
          entity: "variation",
          entityId: variant.id,
          combination: combinationDescription(variant, optionTypes, valuesById),
        };
        if (
          variant.optionValueIds.some(
            (optionValueId) => !availableValueIds.has(optionValueId)
          )
        )
          throw validationError(
            "Variant option values must be present in this configuration"
          );
        const assignments = await loadVariantAssignments(
          client,
          id,
          variant.optionValueIds
        );
        const { regularPriceCents } = priceVariant(
          variant,
          product.rows[0].base_price_cents,
          assignments
        );
        const prior = existingVariants.get(variant.id);
        if (prior) {
          await client.query(
            `UPDATE product_variants
                SET sku=$3,regular_price_cents=$4,sale_price_cents=$5,
                    low_stock_threshold=$6,is_default=$7,is_active=$8,
                    combination_key=$9,gallery_image_id=$10,
                    regular_price_is_overridden=$11,
                    archived_at=CASE WHEN $8 THEN NULL ELSE COALESCE(archived_at,now()) END,
                    archived_by_user_id=CASE WHEN $8 THEN NULL::uuid ELSE COALESCE(archived_by_user_id,$12) END,
                    version=version+1,updated_at=now(),updated_by_user_id=$12
              WHERE id=$1 AND product_id=$2`,
            [
              variant.id,
              id,
              variant.sku,
              regularPriceCents,
              variant.salePriceCents,
              variant.lowStockThreshold,
              variant.isDefault,
              variant.isActive,
              variant.combinationKey,
              variant.galleryImageId,
              variant.isRegularPriceOverridden,
              actorUserId,
            ]
          );
          await client.query(
            "DELETE FROM variant_option_values WHERE variant_id=$1",
            [variant.id]
          );
        } else {
          await client.query(
            `INSERT INTO product_variants
              (id,product_id,sku,regular_price_cents,sale_price_cents,
               low_stock_threshold,is_default,is_active,combination_key,gallery_image_id,
               regular_price_is_overridden,archived_at,archived_by_user_id,
               created_by_user_id,updated_by_user_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
                     CASE WHEN $8 THEN NULL ELSE now() END,
                     CASE WHEN $8 THEN NULL::uuid ELSE $12 END,$12,$12)`,
            [
              variant.id,
              id,
              variant.sku,
              regularPriceCents,
              variant.salePriceCents,
              variant.lowStockThreshold,
              variant.isDefault,
              variant.isActive,
              variant.combinationKey,
              variant.galleryImageId,
              variant.isRegularPriceOverridden,
              actorUserId,
            ]
          );
        }
        await insertVariantAssignments(client, variant.id, assignments);
      }

      await recalculateStoredVariants(
        client,
        id,
        product.rows[0].base_price_cents,
        actorUserId
      );

      let transferId = null,
        transferredQuantity = 0;
      if (beginsVariantSelling) {
        transferId = createId();
        await client.query(
          "SELECT set_config('cosmic_beauty.catalog_delete_scope','mode_conversion',true)"
        );
        const targetLevels = await client.query(
          `SELECT variant.id,level.on_hand_quantity,level.reserved_quantity
             FROM product_variants variant
             JOIN inventory_levels level ON level.variant_id=variant.id
            WHERE variant.product_id=$1 AND variant.is_active
            ORDER BY variant.id FOR UPDATE OF variant,level`,
          [id]
        );
        if (
          targetLevels.rowCount !== stockAllocations.size ||
          targetLevels.rows.some(
            (row) => row.on_hand_quantity || row.reserved_quantity
          )
        )
          throw new AppError(
            409,
            "New variant inventory must be empty before stock is allocated",
            "VARIANT_STOCK_ALLOCATION_TARGET_NOT_EMPTY"
          );
        transferredQuantity = sourceInventory.rows[0].on_hand_quantity;
        if (transferredQuantity > 0) {
          const historyId = createId();
          await client.query(
            `INSERT INTO inventory_history
              (id,request_id,product_id,on_hand_before,on_hand_change,on_hand_after,
               reserved_before,reserved_change,reserved_after,available_before,
               available_after,source,reason,source_reference_type,
               source_reference_id,actor_user_id)
             VALUES ($1,$2,$3,$4,$5,0,0,0,0,$4,0,'catalog_mode_transfer',
                     'catalog_mode_transfer','catalog_mode_transfer',$6,$7)`,
            [
              historyId,
              createId(),
              id,
              transferredQuantity,
              -transferredQuantity,
              transferId,
              actorUserId,
            ]
          );
          await client.query(
            `UPDATE simple_inventory_levels SET on_hand_quantity=0,last_history_id=$2,
               version=version+1,updated_at=now(),updated_by_user_id=$3
             WHERE product_id=$1`,
            [id, historyId, actorUserId]
          );
        }
        await client.query(
          `UPDATE catalog_products
              SET sellable_mode='configurable',simple_sku=NULL,
                  simple_sale_price_cents=NULL,simple_low_stock_threshold=NULL,
                  updated_at=now(),updated_by_user_id=$2
            WHERE id=$1`,
          [id, actorUserId]
        );
        await client.query(
          "DELETE FROM simple_inventory_levels WHERE product_id=$1",
          [id]
        );
        for (const row of targetLevels.rows) {
          const quantity = stockAllocations.get(row.id);
          if (!quantity) continue;
          const historyId = createId();
          await client.query(
            `INSERT INTO inventory_history
              (id,request_id,variant_id,on_hand_before,on_hand_change,on_hand_after,
               reserved_before,reserved_change,reserved_after,available_before,
               available_after,source,reason,source_reference_type,
               source_reference_id,actor_user_id)
             VALUES ($1,$2,$3,0,$4,$4,0,0,0,0,$4,'catalog_mode_transfer',
                     'catalog_mode_transfer','catalog_mode_transfer',$5,$6)`,
            [historyId, createId(), row.id, quantity, transferId, actorUserId]
          );
          await client.query(
            `UPDATE inventory_levels SET on_hand_quantity=$2,last_history_id=$3,
               version=version+1,updated_at=now(),updated_by_user_id=$4
             WHERE variant_id=$1`,
            [row.id, quantity, historyId, actorUserId]
          );
        }
      }

      const updated = await client.query(
        `UPDATE catalog_products
            SET version=version+1,updated_at=now(),updated_by_user_id=$2
          WHERE id=$1 AND version=$3
          RETURNING version`,
        [id, actorUserId, input.version]
      );
      if (!updated.rowCount) throw productVersionConflict();
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.configuration_updated",
        targetType: "catalog_product",
        targetId: id,
        metadata: transferId ? { transferId } : {},
      });
      await client.query("COMMIT");
      return {
        version: updated.rows[0].version,
        transferId,
        transferredQuantity,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error, conflictContext);
    } finally {
      client.release();
    }
  }

  async function createVariant(productId, input, actorUserId) {
    validateUuid(productId, "Product");
    const variant = validateVariant(input);
    validateVersion(variant.productVersion);
    const variantId = variant.id ?? createId();
    const client = await pool.connect();
    let conflictContext = {
      sku: variant.sku,
      entity: "variation",
      entityId: variantId,
    };
    try {
      await client.query("BEGIN");
      const product = await client.query(
        "SELECT status,version,base_price_cents,sellable_mode,set_type FROM catalog_products WHERE id=$1 FOR UPDATE",
        [productId]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      if ((product.rows[0].set_type ?? "none") !== "none")
        throw new AppError(
          409,
          "Ready and Custom Sets cannot have Variations.",
          "SET_CONFIGURATION_CONFLICT"
        );
      if (product.rows[0].status === "archived")
        throw new AppError(
          409,
          "Variants cannot be added to an Archived product",
          "PRODUCT_ARCHIVED"
        );
      if (product.rows[0].version !== variant.productVersion)
        throw productVersionConflict();
      const retainedVariants = await client.query(
        "SELECT count(*)::integer count FROM product_variants WHERE product_id=$1",
        [productId]
      );
      if (
        product.rows[0].sellable_mode === "simple" &&
        retainedVariants.rows[0].count === 0
      )
        throw new AppError(
          409,
          "Create the first variants through the product configuration so all product stock can be allocated atomically.",
          "FIRST_VARIANT_CONFIGURATION_REQUIRED"
        );
      if (variant.isActive) {
        const activeCount = await client.query(
          `SELECT count(*)::integer count FROM product_variants
            WHERE product_id=$1 AND is_active`,
          [productId]
        );
        if (activeCount.rows[0].count >= MAX_ACTIVE_VARIANTS)
          throw new AppError(
            409,
            "A product may have at most 500 active variants",
            "PRODUCT_VARIANT_LIMIT"
          );
      }
      const assignments = await loadVariantAssignments(
        client,
        productId,
        variant.optionValueIds
      );
      const metadata = await loadActiveOptionMetadata(client, productId);
      assertCompleteVariationSelections(
        { ...variant, id: variantId },
        metadata.optionTypes,
        metadata.valuesById
      );
      conflictContext = {
        ...conflictContext,
        combination: combinationDescription(
          variant,
          metadata.optionTypes,
          metadata.valuesById
        ),
      };
      const { regularPriceCents } = priceVariant(
        { ...variant, id: variantId },
        product.rows[0].base_price_cents,
        assignments
      );
      const inserted = await client.query(
        `INSERT INTO product_variants
          (id,product_id,sku,regular_price_cents,sale_price_cents,low_stock_threshold,
           is_default,is_active,combination_key,gallery_image_id,
           regular_price_is_overridden,archived_at,archived_by_user_id,
           created_by_user_id,updated_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
                 CASE WHEN $8 THEN NULL ELSE now() END,
                 CASE WHEN $8 THEN NULL::uuid ELSE $12 END,$12,$12)
         RETURNING *`,
        [
          variantId,
          productId,
          variant.sku,
          regularPriceCents,
          variant.salePriceCents,
          variant.lowStockThreshold,
          variant.isDefault,
          variant.isActive,
          variant.combinationKey,
          variant.galleryImageId,
          variant.isRegularPriceOverridden,
          actorUserId,
        ]
      );
      await insertVariantAssignments(client, variantId, assignments);
      const updatedProduct = await client.query(
        `UPDATE catalog_products SET version=version+1,updated_at=now(),updated_by_user_id=$2
          WHERE id=$1 AND version=$3 RETURNING version`,
        [productId, actorUserId, variant.productVersion]
      );
      if (!updatedProduct.rowCount) throw productVersionConflict();
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await recordAudit(client, {
        actorUserId,
        action: "catalog.variant.created",
        targetType: "product_variant",
        targetId: variantId,
      });
      await client.query("COMMIT");
      return {
        variant: publicVariant(
          inserted.rows[0],
          assignments.map((assignment) => ({
            variant_id: variantId,
            option_value_id: assignment.option_value_id,
            price_adjustment_cents: assignment.price_adjustment_cents,
          })),
          product.rows[0].base_price_cents
        ),
        productVersion: updatedProduct.rows[0].version,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error, conflictContext);
    } finally {
      client.release();
    }
  }

  async function updateVariant(productId, variantId, input, actorUserId) {
    validateUuid(productId, "Product");
    validateUuid(variantId, "Variant");
    const variant = validateVariant({ ...input, id: variantId });
    validateVersion(variant.version);
    validateVersion(variant.productVersion);
    const client = await pool.connect();
    let conflictContext = {
      sku: variant.sku,
      entity: "variation",
      entityId: variantId,
    };
    try {
      await client.query("BEGIN");
      const product = await client.query(
        "SELECT status,version,base_price_cents FROM catalog_products WHERE id=$1 FOR UPDATE",
        [productId]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      if (product.rows[0].status === "archived")
        throw new AppError(
          409,
          "Variants cannot be changed on an Archived product",
          "PRODUCT_ARCHIVED"
        );
      if (product.rows[0].version !== variant.productVersion)
        throw productVersionConflict();
      const current = await client.query(
        `SELECT * FROM product_variants
          WHERE id=$1 AND product_id=$2 FOR UPDATE`,
        [variantId, productId]
      );
      if (!current.rowCount)
        throw new AppError(404, "Variant not found", "VARIANT_NOT_FOUND");
      if (current.rows[0].version !== variant.version)
        throw variantVersionConflict();
      const assignments = await loadVariantAssignments(
        client,
        productId,
        variant.optionValueIds
      );
      const metadata = await loadActiveOptionMetadata(client, productId);
      assertCompleteVariationSelections(
        variant,
        metadata.optionTypes,
        metadata.valuesById
      );
      conflictContext = {
        ...conflictContext,
        combination: combinationDescription(
          variant,
          metadata.optionTypes,
          metadata.valuesById
        ),
      };
      const { regularPriceCents } = priceVariant(
        variant,
        product.rows[0].base_price_cents,
        assignments
      );
      const updatedVariant = await client.query(
        `UPDATE product_variants
            SET sku=$3,regular_price_cents=$4,sale_price_cents=$5,
                low_stock_threshold=$6,is_default=$7,combination_key=$8,
                gallery_image_id=$9,regular_price_is_overridden=$10,
                version=version+1,updated_at=now(),updated_by_user_id=$11
          WHERE id=$1 AND product_id=$2 AND version=$12
          RETURNING *`,
        [
          variantId,
          productId,
          variant.sku,
          regularPriceCents,
          variant.salePriceCents,
          variant.lowStockThreshold,
          variant.isDefault,
          variant.combinationKey,
          variant.galleryImageId,
          variant.isRegularPriceOverridden,
          actorUserId,
          variant.version,
        ]
      );
      if (!updatedVariant.rowCount) throw variantVersionConflict();
      await client.query(
        "DELETE FROM variant_option_values WHERE variant_id=$1",
        [variantId]
      );
      await insertVariantAssignments(client, variantId, assignments);
      const updatedProduct = await client.query(
        `UPDATE catalog_products SET version=version+1,updated_at=now(),updated_by_user_id=$2
          WHERE id=$1 AND version=$3 RETURNING version`,
        [productId, actorUserId, variant.productVersion]
      );
      if (!updatedProduct.rowCount) throw productVersionConflict();
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await recordAudit(client, {
        actorUserId,
        action: "catalog.variant.updated",
        targetType: "product_variant",
        targetId: variantId,
      });
      await client.query("COMMIT");
      return {
        variant: publicVariant(
          updatedVariant.rows[0],
          assignments.map((assignment) => ({
            variant_id: variantId,
            option_value_id: assignment.option_value_id,
            price_adjustment_cents: assignment.price_adjustment_cents,
          })),
          product.rows[0].base_price_cents
        ),
        productVersion: updatedProduct.rows[0].version,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error, conflictContext);
    } finally {
      client.release();
    }
  }

  async function setVariantActive(
    productId,
    variantId,
    active,
    input,
    actorUserId
  ) {
    validateUuid(productId, "Product");
    validateUuid(variantId, "Variant");
    const version = validateVersion(input?.version);
    const productVersion = validateVersion(input?.productVersion);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const product = await client.query(
        "SELECT status,version,base_price_cents FROM catalog_products WHERE id=$1 FOR UPDATE",
        [productId]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      if (product.rows[0].status === "archived")
        throw new AppError(
          409,
          "Variants cannot be changed on an Archived product",
          "PRODUCT_ARCHIVED"
        );
      if (product.rows[0].version !== productVersion)
        throw productVersionConflict();
      if (active && product.rows[0].base_price_cents === null)
        throw missingBasePriceError();
      const currentVariant = await client.query(
        `SELECT is_active FROM product_variants
          WHERE id=$1 AND product_id=$2 FOR UPDATE`,
        [variantId, productId]
      );
      if (!currentVariant.rowCount)
        throw new AppError(404, "Variant not found", "VARIANT_NOT_FOUND");
      if (!active) {
        const set = await activeSetUsing(client, { variantId });
        if (set)
          throw new AppError(
            409,
            `Variation SKU is required by Active Custom Set '${set.name}'. Return that Set to Draft or remove the item first.`,
            "ACTIVE_SET_COMPONENT_CONFLICT"
          );
      }
      if (active && !currentVariant.rows[0].is_active) {
        const activeCount = await client.query(
          `SELECT count(*)::integer count FROM product_variants
            WHERE product_id=$1 AND is_active`,
          [productId]
        );
        if (activeCount.rows[0].count >= MAX_ACTIVE_VARIANTS)
          throw new AppError(
            409,
            "Reactivating this variant would exceed the 500-active-variant limit",
            "PRODUCT_VARIANT_LIMIT"
          );
      }
      const updatedVariant = await client.query(
        `UPDATE product_variants
            SET is_active=$3,
                archived_at=CASE WHEN $3 THEN NULL ELSE now() END,
                archived_by_user_id=CASE WHEN $3 THEN NULL::uuid ELSE $4 END,
                version=version+1,updated_at=now(),updated_by_user_id=$4
          WHERE id=$1 AND product_id=$2 AND version=$5
          RETURNING *`,
        [variantId, productId, active, actorUserId, version]
      );
      if (!updatedVariant.rowCount) {
        const exists = await client.query(
          "SELECT 1 FROM product_variants WHERE id=$1 AND product_id=$2",
          [variantId, productId]
        );
        if (!exists.rowCount)
          throw new AppError(404, "Variant not found", "VARIANT_NOT_FOUND");
        throw variantVersionConflict();
      }
      const updatedProduct = await client.query(
        `UPDATE catalog_products SET version=version+1,updated_at=now(),updated_by_user_id=$2
          WHERE id=$1 AND version=$3 RETURNING version`,
        [productId, actorUserId, productVersion]
      );
      if (!updatedProduct.rowCount) throw productVersionConflict();
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await recordAudit(client, {
        actorUserId,
        action: active
          ? "catalog.variant.reactivated"
          : "catalog.variant.archived",
        targetType: "product_variant",
        targetId: variantId,
      });
      const publicAssignments = await loadVariantPublicAssignments(
        client,
        variantId
      );
      await client.query("COMMIT");
      return {
        variant: publicVariant(
          updatedVariant.rows[0],
          publicAssignments,
          product.rows[0].base_price_cents
        ),
        productVersion: updatedProduct.rows[0].version,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function deleteVariant(productId, variantId, input, actorUserId) {
    validateUuid(productId, "Product");
    validateUuid(variantId, "Variant");
    const productVersion = validateVersion(input?.productVersion),
      version = validateVersion(input?.version),
      client = await pool.connect();
    try {
      await client.query("BEGIN");
      const product = await client.query(
        "SELECT status,version,name FROM catalog_products WHERE id=$1 FOR UPDATE",
        [productId]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      if (product.rows[0].version !== productVersion)
        throw productVersionConflict();
      const referencedSet = await client.query(
        `SELECT set_product.name FROM product_set_components relation
          JOIN catalog_skus registry ON registry.sku=relation.component_sku
          JOIN catalog_products set_product ON set_product.id=relation.set_product_id
         WHERE registry.variant_id=$1 ORDER BY set_product.name LIMIT 1 FOR SHARE OF set_product`,
        [variantId]
      );
      if (referencedSet.rowCount)
        throw deleteBlocked(
          "variation",
          `This Variation is used by Custom Set '${referencedSet.rows[0].name}'. Remove it from the Set first.`
        );
      const variant = await client.query(
        `SELECT * FROM product_variants
          WHERE id=$1 AND product_id=$2 FOR UPDATE`,
        [variantId, productId]
      );
      if (!variant.rowCount)
        throw new AppError(404, "Variant not found", "VARIANT_NOT_FOUND");
      if (variant.rows[0].version !== version) throw variantVersionConflict();
      const retainedVariants = await client.query(
        "SELECT count(*)::integer count FROM product_variants WHERE product_id=$1",
        [productId]
      );
      if (retainedVariants.rows[0].count === 1)
        throw new AppError(
          409,
          "Use Remove all variants to combine stock and remove the final variant safely.",
          "REMOVE_ALL_VARIANTS_REQUIRED"
        );
      const productStatus = product.rows[0].status;
      if (
        !["draft", "archived"].includes(productStatus) &&
        !(productStatus === "active" && !variant.rows[0].is_active)
      )
        throw deleteBlocked(
          "variant",
          "Active variants must be archived before permanent deletion."
        );

      const inventory = await client.query(
        "SELECT * FROM inventory_levels WHERE variant_id=$1 FOR UPDATE",
        [variantId]
      );
      const level = inventory.rows[0];
      if (!level)
        throw deleteBlocked(
          "variant",
          "This variant does not have a valid live inventory level."
        );

      await client.query(
        "SELECT set_config('cosmic_beauty.catalog_delete_scope','variant',true)"
      );
      const writtenOffInventoryQuantity = await writeOffDeletionInventory(
        client,
        inventory.rows,
        variant.rows,
        actorUserId,
        "variant"
      );
      await client.query(
        "DELETE FROM variant_option_values WHERE variant_id=$1",
        [variantId]
      );
      await client.query("DELETE FROM inventory_levels WHERE variant_id=$1", [
        variantId,
      ]);
      await client.query(
        "DELETE FROM product_variants WHERE id=$1 AND product_id=$2",
        [variantId, productId]
      );
      const updatedProduct = await client.query(
        `UPDATE catalog_products
            SET version=version+1,updated_at=now(),updated_by_user_id=$2
          WHERE id=$1 AND version=$3 RETURNING version`,
        [productId, actorUserId, productVersion]
      );
      if (!updatedProduct.rowCount) throw productVersionConflict();
      await recordAudit(client, {
        actorUserId,
        action: "catalog.variant.deleted",
        targetType: "product_variant",
        targetId: variantId,
        metadata: {
          productId,
          sku: variant.rows[0].sku,
          combinationKey: variant.rows[0].combination_key,
          writtenOffInventoryQuantity,
        },
      });
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await client.query("COMMIT");
      return {
        deletedVariantId: variantId,
        productVersion: updatedProduct.rows[0].version,
        writtenOffInventoryQuantity,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      if (["23001", "23503", "23514"].includes(error.code))
        throw deleteBlocked(
          "variant",
          "This variant has protected dependencies. Archive this variant instead."
        );
      translate(error);
    } finally {
      client.release();
    }
  }

  async function removeAllVariants(productId, input, actorUserId) {
    validateUuid(productId, "Product");
    const version = validateVersion(input?.version);
    if (input?.confirmRemoval !== true)
      throw validationError("Explicit removal confirmation is required");
    const productSku = validateSku(input?.productSku, "Product SKU"),
      productSalePriceCents = input?.productSalePriceCents ?? null,
      productLowStockThreshold = input?.productLowStockThreshold ?? null;
    if (
      productSalePriceCents !== null &&
      (!Number.isInteger(productSalePriceCents) ||
        productSalePriceCents <= 0 ||
        productSalePriceCents > MAX_INVENTORY_QUANTITY)
    )
      throw validationError("Product sale price is invalid");
    if (
      productLowStockThreshold !== null &&
      (!Number.isInteger(productLowStockThreshold) ||
        productLowStockThreshold < 0 ||
        productLowStockThreshold > MAX_INVENTORY_QUANTITY)
    )
      throw validationError("Product low-stock threshold is invalid");

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const productResult = await client.query(
        "SELECT * FROM catalog_products WHERE id=$1 FOR UPDATE",
        [productId]
      );
      if (!productResult.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      const product = productResult.rows[0];
      if (product.version !== version) throw productVersionConflict();
      if (product.status !== "draft")
        throw new AppError(
          409,
          "Remove all variants is available only while the product is Draft.",
          "REMOVE_ALL_VARIANTS_DRAFT_ONLY"
        );
      if (
        productSalePriceCents !== null &&
        (product.base_price_cents === null ||
          productSalePriceCents >= product.base_price_cents)
      )
        throw product.base_price_cents === null
          ? validationError(
              "A positive Base price is required before setting a sale price."
            )
          : productSalePriceError(product.base_price_cents);
      const existingProductInventory = await client.query(
        "SELECT * FROM simple_inventory_levels WHERE product_id=$1 FOR UPDATE",
        [productId]
      );
      if (existingProductInventory.rows[0]?.reserved_quantity)
        throw new AppError(
          409,
          "Release product reservations before removing all variants.",
          "REMOVE_ALL_VARIANTS_RESERVED"
        );
      const variants = await client.query(
        "SELECT * FROM product_variants WHERE product_id=$1 ORDER BY id FOR UPDATE",
        [productId]
      );
      if (!variants.rowCount)
        throw new AppError(
          409,
          "This product has no variants to remove.",
          "NO_VARIANTS_TO_REMOVE"
        );
      const variantIds = variants.rows.map((variant) => variant.id),
        levels = await client.query(
          `SELECT * FROM inventory_levels
            WHERE variant_id=ANY($1::uuid[]) ORDER BY variant_id FOR UPDATE`,
          [variantIds]
        );
      if (levels.rowCount !== variants.rowCount)
        throw new AppError(
          409,
          "Variant inventory is incomplete. No changes were made.",
          "VARIANT_INVENTORY_MISSING"
        );
      const reserved = levels.rows.find((level) => level.reserved_quantity);
      if (reserved) {
        const owner = variants.rows.find(
          (variant) => variant.id === reserved.variant_id
        );
        throw new AppError(
          409,
          `Release reservations for variant ${owner?.sku || "unavailable"} before removing all variants.`,
          "REMOVE_ALL_VARIANTS_RESERVED"
        );
      }
      const transferredQuantity = levels.rows.reduce(
          (sum, level) => sum + level.on_hand_quantity,
          0
        ),
        existingProductQuantity =
          existingProductInventory.rows[0]?.on_hand_quantity ?? 0,
        finalProductQuantity = existingProductQuantity + transferredQuantity;
      if (finalProductQuantity > MAX_INVENTORY_QUANTITY)
        throw new AppError(
          409,
          "Combined variant stock exceeds the product inventory limit.",
          "REMOVE_ALL_VARIANTS_STOCK_OVERFLOW"
        );
      const transferId = createId();
      await client.query(
        "SELECT set_config('cosmic_beauty.catalog_delete_scope','mode_conversion',true)"
      );
      for (const level of levels.rows) {
        if (!level.on_hand_quantity) continue;
        const historyId = createId();
        await client.query(
          `INSERT INTO inventory_history
            (id,request_id,variant_id,on_hand_before,on_hand_change,on_hand_after,
             reserved_before,reserved_change,reserved_after,available_before,
             available_after,source,reason,source_reference_type,
             source_reference_id,actor_user_id)
           VALUES ($1,$2,$3,$4,$5,0,0,0,0,$4,0,'catalog_mode_transfer',
                   'catalog_mode_transfer','catalog_mode_transfer',$6,$7)`,
          [
            historyId,
            createId(),
            level.variant_id,
            level.on_hand_quantity,
            -level.on_hand_quantity,
            transferId,
            actorUserId,
          ]
        );
        await client.query(
          `UPDATE inventory_levels SET on_hand_quantity=0,last_history_id=$2,
             version=version+1,updated_at=now(),updated_by_user_id=$3
           WHERE variant_id=$1`,
          [level.variant_id, historyId, actorUserId]
        );
      }

      await client.query(
        "SELECT set_config('cosmic_beauty.catalog_delete_scope','variant',true)"
      );
      await client.query(
        "DELETE FROM variant_option_values WHERE variant_id=ANY($1::uuid[])",
        [variantIds]
      );
      await client.query(
        "DELETE FROM inventory_levels WHERE variant_id=ANY($1::uuid[])",
        [variantIds]
      );
      await client.query("DELETE FROM product_variants WHERE product_id=$1", [
        productId,
      ]);
      const updated = await client.query(
        `UPDATE catalog_products
            SET sellable_mode='simple',simple_sku=$2,simple_sale_price_cents=$3,
                simple_low_stock_threshold=$4,version=version+1,
                updated_at=now(),updated_by_user_id=$5
          WHERE id=$1 AND version=$6 RETURNING version`,
        [
          productId,
          productSku,
          productSalePriceCents,
          productLowStockThreshold,
          actorUserId,
          version,
        ]
      );
      if (!updated.rowCount) throw productVersionConflict();
      if (!existingProductInventory.rowCount)
        await client.query(
          `INSERT INTO simple_inventory_levels(product_id,updated_by_user_id)
           VALUES ($1,$2)`,
          [productId, actorUserId]
        );
      if (transferredQuantity > 0) {
        await client.query(
          "SELECT set_config('cosmic_beauty.catalog_delete_scope','mode_conversion',true)"
        );
        const historyId = createId();
        await client.query(
          `INSERT INTO inventory_history
            (id,request_id,product_id,on_hand_before,on_hand_change,on_hand_after,
             reserved_before,reserved_change,reserved_after,available_before,
             available_after,source,reason,source_reference_type,
             source_reference_id,actor_user_id)
           VALUES ($1,$2,$3,$4,$5,$6,0,0,0,$4,$6,'catalog_mode_transfer',
                   'catalog_mode_transfer','catalog_mode_transfer',$7,$8)`,
          [
            historyId,
            createId(),
            productId,
            existingProductQuantity,
            transferredQuantity,
            finalProductQuantity,
            transferId,
            actorUserId,
          ]
        );
        await client.query(
          `UPDATE simple_inventory_levels SET on_hand_quantity=$2,last_history_id=$3,
             version=version+1,updated_at=now(),updated_by_user_id=$4
           WHERE product_id=$1`,
          [productId, finalProductQuantity, historyId, actorUserId]
        );
      }
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.all_variants_removed",
        targetType: "catalog_product",
        targetId: productId,
        metadata: {
          transferId,
          transferredQuantity,
          removedVariantCount: variants.rowCount,
          removedSkus: variants.rows.map((variant) => variant.sku),
        },
      });
      await client.query("COMMIT");
      return {
        version: updated.rows[0].version,
        transferredQuantity,
        removedVariantCount: variants.rowCount,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function deleteProduct(id, input, actorUserId) {
    validateUuid(id, "Product");
    const version = validateVersion(input?.version),
      client = await pool.connect();
    try {
      await client.query("BEGIN");
      const product = await client.query(
        "SELECT * FROM catalog_products WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      const row = product.rows[0];
      if (row.version !== version) throw productVersionConflict();
      if (row.status === "active")
        throw deleteBlocked(
          "product",
          "Active products must be archived before permanent deletion."
        );
      const referencedSet = await client.query(
        `SELECT set_product.name FROM product_set_components relation
          JOIN catalog_skus registry ON registry.sku=relation.component_sku
          LEFT JOIN product_variants variant ON variant.id=registry.variant_id
          JOIN catalog_products set_product ON set_product.id=relation.set_product_id
         WHERE registry.product_id=$1 OR variant.product_id=$1
         ORDER BY set_product.name LIMIT 1 FOR SHARE OF set_product`,
        [id]
      );
      if (referencedSet.rowCount)
        throw deleteBlocked(
          "product",
          `This product supplies Custom Set '${referencedSet.rows[0].name}'. Remove its SKU from the Set first.`
        );

      const variants = await client.query(
        "SELECT * FROM product_variants WHERE product_id=$1 ORDER BY id FOR UPDATE",
        [id]
      );
      const simpleInventory = await client.query(
        "SELECT * FROM simple_inventory_levels WHERE product_id=$1 FOR UPDATE",
        [id]
      );
      if (simpleInventory.rows[0]?.reserved_quantity > 0)
        throw deleteBlocked(
          "product",
          "The product has active reservations. Resolve them before permanent deletion."
        );

      const variantIds = variants.rows.map((variant) => variant.id);
      let inventoryRows = [];
      if (variantIds.length) {
        const inventory = await client.query(
          `SELECT * FROM inventory_levels
            WHERE variant_id=ANY($1::uuid[]) ORDER BY variant_id FOR UPDATE`,
          [variantIds]
        );
        if (inventory.rowCount !== variantIds.length)
          throw deleteBlocked(
            "product",
            "A product variant does not have a valid live inventory level."
          );
        inventoryRows = inventory.rows;
      }
      const images = await client.query(
        "SELECT * FROM product_images WHERE product_id=$1 ORDER BY id FOR UPDATE",
        [id]
      );

      await client.query(
        "SELECT set_config('cosmic_beauty.catalog_delete_scope','product',true)"
      );
      const writtenOffInventoryQuantity = await writeOffDeletionInventory(
        client,
        inventoryRows,
        variants.rows,
        actorUserId,
        "product"
      );
      let simpleWrittenOffQuantity = 0;
      if (simpleInventory.rows[0]?.on_hand_quantity > 0) {
        const level = simpleInventory.rows[0],
          historyId = createId();
        await client.query(
          `INSERT INTO inventory_history
            (id,request_id,product_id,on_hand_before,on_hand_change,on_hand_after,
             reserved_before,reserved_change,reserved_after,available_before,
             available_after,source,reason,source_reference_type,
             source_reference_id,actor_user_id)
           VALUES ($1,$2,$3,$4,$5,0,0,0,0,$4,0,'catalog_deletion',
                   'catalog_deletion','catalog_product',$3::uuid::text,$6)`,
          [
            historyId,
            createId(),
            id,
            level.on_hand_quantity,
            -level.on_hand_quantity,
            actorUserId,
          ]
        );
        await client.query(
          `UPDATE simple_inventory_levels SET on_hand_quantity=0,last_history_id=$2,
             version=version+1,updated_at=now(),updated_by_user_id=$3 WHERE product_id=$1`,
          [id, historyId, actorUserId]
        );
        simpleWrittenOffQuantity = level.on_hand_quantity;
      }
      const storageKeys = images.rows.flatMap((image) =>
        [image.main_storage_key, image.thumbnail_storage_key].filter(Boolean)
      );
      if (storageKeys.length)
        await client.query(
          `INSERT INTO catalog_image_cleanup_queue (storage_key)
           SELECT key FROM unnest($1::text[]) key
           ON CONFLICT (storage_key) DO UPDATE
           SET next_attempt_at=LEAST(catalog_image_cleanup_queue.next_attempt_at,now())`,
          [storageKeys]
        );

      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.deleted",
        targetType: "catalog_product",
        targetId: id,
        metadata: {
          name: row.name,
          slug: row.slug,
          status: row.status,
          writtenOffInventoryQuantity:
            writtenOffInventoryQuantity + simpleWrittenOffQuantity,
        },
      });
      await client.query(
        "DELETE FROM product_complete_look WHERE product_id=$1 OR related_product_id=$1",
        [id]
      );
      await client.query(
        "DELETE FROM custom_set_group_choices WHERE group_id IN (SELECT id FROM custom_set_component_groups WHERE custom_set_product_id=$1)",
        [id]
      );
      await client.query(
        "DELETE FROM custom_set_component_groups WHERE custom_set_product_id=$1",
        [id]
      );
      await client.query(
        "DELETE FROM product_slug_history WHERE product_id=$1",
        [id]
      );
      await client.query(
        "DELETE FROM product_quick_facts WHERE product_id=$1",
        [id]
      );
      if (variantIds.length) {
        await client.query(
          "DELETE FROM variant_option_values WHERE variant_id=ANY($1::uuid[])",
          [variantIds]
        );
        await client.query(
          "DELETE FROM inventory_levels WHERE variant_id=ANY($1::uuid[])",
          [variantIds]
        );
        await client.query("DELETE FROM product_variants WHERE product_id=$1", [
          id,
        ]);
      }
      if (simpleInventory.rowCount)
        await client.query(
          "DELETE FROM simple_inventory_levels WHERE product_id=$1",
          [id]
        );
      await client.query(
        `DELETE FROM product_option_values
          WHERE option_type_id IN (SELECT id FROM product_option_types WHERE product_id=$1)`,
        [id]
      );
      await client.query(
        "DELETE FROM product_option_types WHERE product_id=$1",
        [id]
      );
      await client.query("DELETE FROM product_images WHERE product_id=$1", [
        id,
      ]);
      const deletedProduct = await client.query(
        "DELETE FROM catalog_products WHERE id=$1 AND version=$2",
        [id, version]
      );
      if (!deletedProduct.rowCount) throw productVersionConflict();
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await client.query("COMMIT");
      return {
        deletedProductId: id,
        writtenOffInventoryQuantity:
          writtenOffInventoryQuantity + simpleWrittenOffQuantity,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      if (["23001", "23503", "23514"].includes(error.code))
        throw deleteBlocked(
          "product",
          "This product has protected dependencies. Archive this product instead."
        );
      translate(error);
    } finally {
      client.release();
    }
  }

  async function deleteOptionValue(
    productId,
    optionTypeId,
    optionValueId,
    input,
    actorUserId
  ) {
    validateUuid(productId, "Product");
    validateUuid(optionTypeId, "Option type");
    validateUuid(optionValueId, "Option value");
    const version = validateVersion(input?.version),
      client = await pool.connect();
    try {
      await client.query("BEGIN");
      const product = await client.query(
        "SELECT version FROM catalog_products WHERE id=$1 FOR UPDATE",
        [productId]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      if (product.rows[0].version !== version) throw productVersionConflict();
      const value = await client.query(
        `SELECT value.* FROM product_option_values value
          JOIN product_option_types type ON type.id=value.option_type_id
         WHERE value.id=$1 AND type.id=$2 AND type.product_id=$3 FOR UPDATE OF value`,
        [optionValueId, optionTypeId, productId]
      );
      if (!value.rowCount)
        throw new AppError(
          404,
          "Option value not found",
          "OPTION_VALUE_NOT_FOUND"
        );
      if (value.rows[0].is_active)
        throw deleteBlocked(
          "option_value",
          "Archive this option value before permanent deletion."
        );
      const assigned = await client.query(
        `SELECT variant.sku
           FROM variant_option_values assignment
           JOIN product_variants variant ON variant.id=assignment.variant_id
          WHERE assignment.option_value_id=$1
          ORDER BY variant.sku LIMIT 1`,
        [optionValueId]
      );
      if (assigned.rowCount)
        throw deleteBlocked(
          "option_value",
          `This option value is assigned to retained variant ${assigned.rows[0].sku}. Remove that assignment or use Remove all variants first.`
        );
      await client.query(
        "SELECT set_config('cosmic_beauty.catalog_delete_scope','option_value',true)"
      );
      await client.query("DELETE FROM product_option_values WHERE id=$1", [
        optionValueId,
      ]);
      const updated = await client.query(
        `UPDATE catalog_products SET version=version+1,updated_at=now(),updated_by_user_id=$2
          WHERE id=$1 AND version=$3 RETURNING version`,
        [productId, actorUserId, version]
      );
      if (!updated.rowCount) throw productVersionConflict();
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await recordAudit(client, {
        actorUserId,
        action: "catalog.option_value.deleted",
        targetType: "product_option_value",
        targetId: optionValueId,
        metadata: { productId, optionTypeId, value: value.rows[0].value },
      });
      await client.query("COMMIT");
      return {
        deletedOptionValueId: optionValueId,
        productVersion: updated.rows[0].version,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      if (["23503", "23514"].includes(error.code))
        throw deleteBlocked(
          "option_value",
          "This option value is still required by retained catalog data."
        );
      translate(error);
    } finally {
      client.release();
    }
  }

  async function deleteOptionType(productId, optionTypeId, input, actorUserId) {
    validateUuid(productId, "Product");
    validateUuid(optionTypeId, "Option type");
    const version = validateVersion(input?.version),
      client = await pool.connect();
    try {
      await client.query("BEGIN");
      const product = await client.query(
        "SELECT version FROM catalog_products WHERE id=$1 FOR UPDATE",
        [productId]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      if (product.rows[0].version !== version) throw productVersionConflict();
      const type = await client.query(
        "SELECT * FROM product_option_types WHERE id=$1 AND product_id=$2 FOR UPDATE",
        [optionTypeId, productId]
      );
      if (!type.rowCount)
        throw new AppError(
          404,
          "Option type not found",
          "OPTION_TYPE_NOT_FOUND"
        );
      if (type.rows[0].is_active)
        throw deleteBlocked(
          "option_type",
          "Archive this option type before permanent deletion."
        );
      const values = await client.query(
        "SELECT id,is_active FROM product_option_values WHERE option_type_id=$1 FOR UPDATE",
        [optionTypeId]
      );
      if (values.rows.some((value) => value.is_active))
        throw deleteBlocked(
          "option_type",
          "Archive every value in this option type before permanent deletion."
        );
      const assigned = await client.query(
        `SELECT variant.sku
           FROM variant_option_values assignment
           JOIN product_variants variant ON variant.id=assignment.variant_id
          WHERE assignment.option_type_id=$1
          ORDER BY variant.sku LIMIT 1`,
        [optionTypeId]
      );
      if (assigned.rowCount)
        throw deleteBlocked(
          "option_type",
          `This option is assigned to retained variant ${assigned.rows[0].sku}. Remove that assignment or use Remove all variants first.`
        );
      await client.query(
        "SELECT set_config('cosmic_beauty.catalog_delete_scope','option_type',true)"
      );
      await client.query(
        "DELETE FROM product_option_values WHERE option_type_id=$1",
        [optionTypeId]
      );
      await client.query("DELETE FROM product_option_types WHERE id=$1", [
        optionTypeId,
      ]);
      const updated = await client.query(
        `UPDATE catalog_products SET version=version+1,updated_at=now(),updated_by_user_id=$2 WHERE id=$1 AND version=$3 RETURNING version`,
        [productId, actorUserId, version]
      );
      if (!updated.rowCount) throw productVersionConflict();
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await recordAudit(client, {
        actorUserId,
        action: "catalog.option_type.deleted",
        targetType: "product_option_type",
        targetId: optionTypeId,
        metadata: { productId, name: type.rows[0].name },
      });
      await client.query("COMMIT");
      return {
        deletedOptionTypeId: optionTypeId,
        productVersion: updated.rows[0].version,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      if (["23503", "23514"].includes(error.code))
        throw deleteBlocked(
          "option_type",
          "This option type is still required by retained catalog data."
        );
      translate(error);
    } finally {
      client.release();
    }
  }

  async function updateVariantSku(productId, variantId, input, actorUserId) {
    validateUuid(productId, "Product");
    validateUuid(variantId, "Variant");
    const sku = validateSku(input?.sku),
      productVersion = validateVersion(input?.productVersion),
      version = validateVersion(input?.version),
      client = await pool.connect();
    try {
      await client.query("BEGIN");
      const product = await client.query(
        "SELECT status,version FROM catalog_products WHERE id=$1 FOR UPDATE",
        [productId]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      if (product.rows[0].status === "archived")
        throw new AppError(
          409,
          "Restore this product before editing a live SKU",
          "PRODUCT_ARCHIVED"
        );
      if (product.rows[0].version !== productVersion)
        throw productVersionConflict();
      const updatedVariant = await client.query(
        `UPDATE product_variants SET sku=$3,version=version+1,updated_at=now(),updated_by_user_id=$4 WHERE id=$1 AND product_id=$2 AND version=$5 RETURNING *`,
        [variantId, productId, sku, actorUserId, version]
      );
      if (!updatedVariant.rowCount) throw variantVersionConflict();
      const updatedProduct = await client.query(
        `UPDATE catalog_products SET version=version+1,updated_at=now(),updated_by_user_id=$2 WHERE id=$1 AND version=$3 RETURNING version`,
        [productId, actorUserId, productVersion]
      );
      if (!updatedProduct.rowCount) throw productVersionConflict();
      await recordAudit(client, {
        actorUserId,
        action: "catalog.variant.sku_updated",
        targetType: "product_variant",
        targetId: variantId,
        metadata: { sku },
      });
      await client.query("COMMIT");
      return {
        variant: publicVariant(updatedVariant.rows[0]),
        productVersion: updatedProduct.rows[0].version,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function convertSellableMode(productId, input, actorUserId) {
    validateUuid(productId, "Product");
    const productVersion = validateVersion(input?.version),
      targetMode = String(input?.targetMode ?? "")
        .trim()
        .toLowerCase();
    if (!new Set(["simple", "configurable"]).has(targetMode))
      throw validationError("Target selling mode is invalid");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT set_config('cosmic_beauty.catalog_delete_scope','mode_conversion',true)"
      );
      const productResult = await client.query(
        "SELECT * FROM catalog_products WHERE id=$1 FOR UPDATE",
        [productId]
      );
      if (!productResult.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      const product = productResult.rows[0];
      if (product.version !== productVersion) throw productVersionConflict();
      if (product.status !== "draft")
        throw new AppError(
          409,
          "Selling-mode conversion is Draft-only",
          "MODE_CONVERSION_DRAFT_ONLY"
        );
      if (product.sellable_mode === targetMode)
        throw validationError("Product already uses this selling mode");
      const transferId = createId();
      let transferredQuantity = 0;
      if (targetMode === "configurable") {
        if (!Array.isArray(input.allocations))
          throw validationError("Variant stock allocations are required");
        const source = await client.query(
          "SELECT * FROM simple_inventory_levels WHERE product_id=$1 FOR UPDATE",
          [productId]
        );
        if (!source.rowCount)
          throw new AppError(
            409,
            "Simple inventory is missing",
            "SIMPLE_INVENTORY_MISSING"
          );
        if (source.rows[0].reserved_quantity)
          throw new AppError(
            409,
            "Release all reservations before conversion",
            "MODE_CONVERSION_RESERVED"
          );
        const variants = await client.query(
          `SELECT variant.id,variant.sku,level.on_hand_quantity,level.reserved_quantity,level.version FROM product_variants variant JOIN inventory_levels level ON level.variant_id=variant.id WHERE variant.product_id=$1 AND variant.is_active ORDER BY variant.id FOR UPDATE OF variant,level`,
          [productId]
        );
        if (!variants.rowCount)
          throw validationError(
            "Create at least one active target variant before conversion"
          );
        const allocations = new Map();
        for (const allocation of input.allocations) {
          const id = validateUuid(allocation?.variantId, "Variant"),
            quantity = Number(allocation?.quantity);
          if (!Number.isSafeInteger(quantity) || quantity < 0)
            throw validationError(
              "Stock allocations must be nonnegative integers"
            );
          if (allocations.has(id))
            throw validationError("Each target variant may be allocated once");
          allocations.set(id, quantity);
        }
        if (
          allocations.size !== variants.rowCount ||
          variants.rows.some((row) => !allocations.has(row.id))
        )
          throw validationError(
            "Allocate stock to every active target variant"
          );
        if (
          variants.rows.some(
            (row) => row.on_hand_quantity || row.reserved_quantity
          )
        )
          throw new AppError(
            409,
            "Target variant inventory must be empty",
            "MODE_CONVERSION_TARGET_NOT_EMPTY"
          );
        transferredQuantity = [...allocations.values()].reduce(
          (sum, value) => sum + value,
          0
        );
        if (transferredQuantity !== source.rows[0].on_hand_quantity)
          throw validationError(
            "Allocated stock must exactly equal Simple on-hand stock"
          );
        if (transferredQuantity > 0) {
          const historyId = createId(),
            before = source.rows[0].on_hand_quantity;
          await client.query(
            `INSERT INTO inventory_history(id,request_id,product_id,on_hand_before,on_hand_change,on_hand_after,reserved_before,reserved_change,reserved_after,available_before,available_after,source,reason,source_reference_type,source_reference_id,actor_user_id) VALUES($1,$2,$3,$4,$5,0,0,0,0,$4,0,'catalog_mode_transfer','catalog_mode_transfer','catalog_mode_transfer',$6,$7)`,
            [
              historyId,
              createId(),
              productId,
              before,
              -before,
              transferId,
              actorUserId,
            ]
          );
          await client.query(
            `UPDATE simple_inventory_levels SET on_hand_quantity=0,last_history_id=$2,version=version+1,updated_at=now(),updated_by_user_id=$3 WHERE product_id=$1`,
            [productId, historyId, actorUserId]
          );
        }
        await client.query(
          `UPDATE catalog_products SET sellable_mode='configurable',simple_sku=NULL,simple_sale_price_cents=NULL,simple_low_stock_threshold=NULL,version=version+1,updated_at=now(),updated_by_user_id=$2 WHERE id=$1`,
          [productId, actorUserId]
        );
        await client.query(
          "DELETE FROM simple_inventory_levels WHERE product_id=$1",
          [productId]
        );
        for (const variant of variants.rows) {
          const quantity = allocations.get(variant.id);
          if (!quantity) continue;
          const historyId = createId();
          await client.query(
            `INSERT INTO inventory_history(id,request_id,variant_id,on_hand_before,on_hand_change,on_hand_after,reserved_before,reserved_change,reserved_after,available_before,available_after,source,reason,source_reference_type,source_reference_id,actor_user_id) VALUES($1,$2,$3,0,$4,$4,0,0,0,0,$4,'catalog_mode_transfer','catalog_mode_transfer','catalog_mode_transfer',$5,$6)`,
            [
              historyId,
              createId(),
              variant.id,
              quantity,
              transferId,
              actorUserId,
            ]
          );
          await client.query(
            `UPDATE inventory_levels SET on_hand_quantity=$2,last_history_id=$3,version=version+1,updated_at=now(),updated_by_user_id=$4 WHERE variant_id=$1`,
            [variant.id, quantity, historyId, actorUserId]
          );
        }
      } else {
        if (input.confirmAggregation !== true)
          throw validationError(
            "Explicit stock aggregation confirmation is required"
          );
        const simpleSku = validateSku(input.simpleSku),
          sale = input.simpleSalePriceCents ?? null,
          threshold = input.simpleLowStockThreshold ?? null;
        if (sale !== null && (!Number.isInteger(sale) || sale <= 0))
          throw fieldError(
            422,
            "Sale price must be a positive USD amount.",
            "SALE_PRICE_INVALID",
            {
              field: "simpleSalePriceCents",
              entity: "product",
              message: "Sale price must be a positive USD amount.",
            }
          );
        if (sale !== null && sale >= product.base_price_cents)
          throw productSalePriceError(product.base_price_cents);
        if (
          threshold !== null &&
          (!Number.isInteger(threshold) ||
            threshold < 0 ||
            threshold > 2147483647)
        )
          throw validationError("Simple low-stock threshold is invalid");
        const variants = await client.query(
          `SELECT variant.id,variant.sku,level.on_hand_quantity,level.reserved_quantity FROM product_variants variant JOIN inventory_levels level ON level.variant_id=variant.id WHERE variant.product_id=$1 AND variant.is_active ORDER BY variant.id FOR UPDATE OF variant,level`,
          [productId]
        );
        if (!variants.rowCount)
          throw validationError(
            "Configurable conversion requires at least one active source variant"
          );
        if (variants.rows.some((row) => row.reserved_quantity))
          throw new AppError(
            409,
            "Release all reservations before conversion",
            "MODE_CONVERSION_RESERVED"
          );
        transferredQuantity = variants.rows.reduce(
          (sum, row) => sum + row.on_hand_quantity,
          0
        );
        if (transferredQuantity > MAX_INVENTORY_QUANTITY)
          throw new AppError(
            409,
            "Combined variant stock exceeds the Simple inventory limit",
            "MODE_CONVERSION_STOCK_OVERFLOW"
          );
        for (const variant of variants.rows) {
          if (!variant.on_hand_quantity) continue;
          const historyId = createId();
          await client.query(
            `INSERT INTO inventory_history(id,request_id,variant_id,on_hand_before,on_hand_change,on_hand_after,reserved_before,reserved_change,reserved_after,available_before,available_after,source,reason,source_reference_type,source_reference_id,actor_user_id) VALUES($1,$2,$3,$4,$5,0,0,0,0,$4,0,'catalog_mode_transfer','catalog_mode_transfer','catalog_mode_transfer',$6,$7)`,
            [
              historyId,
              createId(),
              variant.id,
              variant.on_hand_quantity,
              -variant.on_hand_quantity,
              transferId,
              actorUserId,
            ]
          );
          await client.query(
            `UPDATE inventory_levels SET on_hand_quantity=0,last_history_id=$2,version=version+1,updated_at=now(),updated_by_user_id=$3 WHERE variant_id=$1`,
            [variant.id, historyId, actorUserId]
          );
        }
        await client.query(
          "UPDATE product_variants SET is_active=false,archived_at=COALESCE(archived_at,now()),archived_by_user_id=$2,version=version+1,updated_at=now(),updated_by_user_id=$2 WHERE product_id=$1 AND is_active",
          [productId, actorUserId]
        );
        await client.query(
          "UPDATE product_option_types SET is_active=false,archived_at=COALESCE(archived_at,now()),archived_by_user_id=$2,updated_at=now(),updated_by_user_id=$2 WHERE product_id=$1 AND is_active",
          [productId, actorUserId]
        );
        await client.query(
          "UPDATE product_option_values SET is_active=false,archived_at=COALESCE(archived_at,now()),archived_by_user_id=$2,updated_at=now(),updated_by_user_id=$2 WHERE option_type_id IN(SELECT id FROM product_option_types WHERE product_id=$1) AND is_active",
          [productId, actorUserId]
        );
        await client.query(
          `UPDATE catalog_products SET sellable_mode='simple',simple_sku=$2,simple_sale_price_cents=$3,simple_low_stock_threshold=$4,version=version+1,updated_at=now(),updated_by_user_id=$5 WHERE id=$1`,
          [productId, simpleSku, sale, threshold, actorUserId]
        );
        await client.query(
          "INSERT INTO simple_inventory_levels(product_id,updated_by_user_id) VALUES($1,$2)",
          [productId, actorUserId]
        );
        if (transferredQuantity > 0) {
          const historyId = createId();
          await client.query(
            `INSERT INTO inventory_history(id,request_id,product_id,on_hand_before,on_hand_change,on_hand_after,reserved_before,reserved_change,reserved_after,available_before,available_after,source,reason,source_reference_type,source_reference_id,actor_user_id) VALUES($1,$2,$3,0,$4,$4,0,0,0,0,$4,'catalog_mode_transfer','catalog_mode_transfer','catalog_mode_transfer',$5,$6)`,
            [
              historyId,
              createId(),
              productId,
              transferredQuantity,
              transferId,
              actorUserId,
            ]
          );
          await client.query(
            `UPDATE simple_inventory_levels SET on_hand_quantity=$2,last_history_id=$3,version=version+1,updated_at=now(),updated_by_user_id=$4 WHERE product_id=$1`,
            [productId, transferredQuantity, historyId, actorUserId]
          );
        }
      }
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.sellable_mode_converted",
        targetType: "catalog_product",
        targetId: productId,
        metadata: {
          from: product.sellable_mode,
          to: targetMode,
          transferId,
          transferredQuantity,
        },
      });
      await client.query("COMMIT");
      return {
        product: await getProduct(productId),
        transferId,
        transferredQuantity,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function searchSetComponentSkus(productId, filters = {}) {
    validateUuid(productId, "Product");
    const search = String(filters.search ?? "").trim();
    if (!search) return { items: [] };
    if (search.length > 160)
      throw validationError(
        "Product or SKU search must be at most 160 characters"
      );
    const result = await pool.query(
      `SELECT registry.sku,registry.product_id component_product_id,registry.variant_id,
              COALESCE(simple_product.id,variant_product.id) product_id,
              COALESCE(simple_product.name,variant_product.name) product_name,
              COALESCE(simple_product.sellable_mode,variant_product.sellable_mode) sellable_mode,
              brand.name brand_name,
              CASE WHEN registry.product_id IS NOT NULL THEN simple_product.base_price_cents ELSE variant.regular_price_cents END regular_price_cents,
              CASE WHEN registry.product_id IS NOT NULL THEN simple_product.simple_sale_price_cents ELSE variant.sale_price_cents END sale_price_cents,
              CASE WHEN registry.product_id IS NOT NULL THEN simple_level.available_quantity
                   ELSE variant_level.available_quantity END available_quantity,
              COALESCE((SELECT json_agg(json_build_object('optionName',type.name,'value',value.value)
                ORDER BY type.display_order) FROM variant_option_values assignment
                JOIN product_option_types type ON type.id=assignment.option_type_id
                JOIN product_option_values value ON value.id=assignment.option_value_id
                WHERE assignment.variant_id=variant.id),'[]'::json) options,
              primary_image.id primary_image_id,primary_image.alt_text primary_image_alt_text,
              primary_image.version primary_image_version
         FROM catalog_skus registry
         LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
         LEFT JOIN simple_inventory_levels simple_level ON simple_level.product_id=simple_product.id
         LEFT JOIN product_variants variant ON variant.id=registry.variant_id
         LEFT JOIN inventory_levels variant_level ON variant_level.variant_id=variant.id
         LEFT JOIN catalog_products variant_product ON variant_product.id=variant.product_id
         LEFT JOIN catalog_brands brand
           ON brand.id=COALESCE(simple_product.brand_id,variant_product.brand_id)
         LEFT JOIN LATERAL (
           SELECT image.id,image.alt_text,image.version FROM product_images image
            WHERE image.product_id=COALESCE(simple_product.id,variant_product.id)
              AND image.archived_at IS NULL AND image.purged_at IS NULL
            ORDER BY image.display_order,image.created_at LIMIT 1
         ) primary_image ON true
        WHERE (registry.sku ILIKE '%' || $2 || '%' OR COALESCE(simple_product.name,variant_product.name) ILIKE '%' || $2 || '%')
          AND COALESCE(simple_product.id,variant_product.id)<>$1
          AND COALESCE(simple_product.set_type,variant_product.set_type)<>'custom'
          AND CASE WHEN registry.product_id IS NOT NULL THEN
            simple_product.status='active' AND simple_product.sellable_mode='simple'
          ELSE variant.is_active AND variant_product.status='active' AND variant_product.sellable_mode='configurable' END
        ORDER BY (upper(registry.sku)=upper($2)) DESC,
                 (lower(COALESCE(simple_product.name,variant_product.name))=lower($2)) DESC,
                 COALESCE(simple_product.name,variant_product.name),registry.sku LIMIT 60`,
      [productId, search]
    );
    const products = new Map();
    for (const item of result.rows) {
      if (!products.has(item.product_id))
        products.set(item.product_id, {
          productId: item.product_id,
          productName: item.product_name,
          sellableMode: item.sellable_mode,
          brandName: item.brand_name ?? null,
          primaryImage: item.primary_image_id
            ? {
                id: item.primary_image_id,
                altText: item.primary_image_alt_text,
                version: item.primary_image_version,
              }
            : null,
          choices: [],
        });
      products.get(item.product_id).choices.push({
        sku: item.sku,
        variantId: item.variant_id,
        options: item.options,
        availableQuantity: Number(item.available_quantity ?? 0),
        regularPriceCents: item.regular_price_cents,
        salePriceCents: item.sale_price_cents,
        effectivePriceCents: item.sale_price_cents ?? item.regular_price_cents,
      });
    }
    return {
      items: [...products.values()].map((product) =>
        product.choices.length === 1
          ? { ...product, ...product.choices[0] }
          : product
      ),
      exactMatchSku:
        result.rows.find(
          (row) => row.sku.toUpperCase() === search.toUpperCase()
        )?.sku ?? null,
    };
  }

  async function replaceSetConfiguration(id, input, actorUserId) {
    validateUuid(id, "Product");
    validateVersion(input?.version);
    const setType = String(input?.setType ?? "")
      .trim()
      .toLowerCase();
    if (!SET_TYPES.has(setType))
      throw validationError("Set & Bundles selection is invalid");
    const legacyComponents =
      !Array.isArray(input?.groups) && Array.isArray(input?.components)
        ? input.components
        : null;
    if (!Array.isArray(input?.groups) && !legacyComponents)
      throw validationError("Custom Set groups must be an array");
    if (legacyComponents) {
      const skus = legacyComponents.map((component) =>
        validateSku(component?.sku, "Set item SKU")
      );
      if (new Set(skus).size !== skus.length)
        throw validationError("Each Set item SKU may be selected only once");
      if (
        legacyComponents.some(
          (component) =>
            !Number.isInteger(component?.requiredQuantity) ||
            component.requiredQuantity < 1 ||
            component.requiredQuantity > 99
        )
      )
        throw validationError(
          "Every Set item quantity must be at least 1 and at most 99"
        );
    }
    const requestedGroups =
      input.groups ??
      legacyComponents.map((component, index) => ({
        name: `Included item ${index + 1}`,
        requiredQuantity: component.requiredQuantity,
        choices: [{ sku: component.sku }],
      }));
    const groups = requestedGroups.map((group, displayOrder) => {
      const name = String(group?.name ?? "").trim();
      if (!name || name.length > 160)
        throw validationError(
          "Every Custom Set group needs a name of at most 160 characters"
        );
      if (group.id) validateUuid(group.id, "Custom Set group");
      if (
        !Number.isInteger(group.requiredQuantity) ||
        group.requiredQuantity < 1 ||
        group.requiredQuantity > 99
      )
        throw validationError(
          "Every Custom Set group quantity must be between 1 and 99"
        );
      if (
        !Array.isArray(group.choices) ||
        group.choices.length < 1 ||
        group.choices.length > 20
      )
        throw validationError(
          "Every Custom Set group must have between 1 and 20 choices"
        );
      const choices = group.choices.map((choice) =>
        validateSku(choice?.sku, "Custom Set choice SKU")
      );
      if (new Set(choices).size !== choices.length)
        throw validationError(
          "A SKU may appear only once in the same Custom Set group"
        );
      return {
        id: group.id ?? createId(),
        name,
        requiredQuantity: group.requiredQuantity,
        displayOrder,
        choices,
      };
    });
    if (setType === "custom" && (groups.length < 2 || groups.length > 20)) {
      const message = legacyComponents
        ? "A Custom Set must contain at least 2 different items."
        : "A Custom Set must contain between 2 and 20 choice groups.";
      throw fieldError(
        422,
        message,
        legacyComponents
          ? "CUSTOM_SET_MINIMUM_ITEMS"
          : "CUSTOM_SET_GROUP_COUNT",
        {
          field: "setComponents",
          entity: "set",
          message,
        }
      );
    }
    if (setType !== "custom" && groups.length)
      throw validationError("Only a Custom Set can contain choice groups");
    const pricing =
      setType === "custom" ? validateCustomSetPricing(input?.pricing) : null;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const product = await client.query(
        "SELECT * FROM catalog_products WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      if (product.rows[0].version !== input.version)
        throw productVersionConflict();
      if (product.rows[0].status !== "draft")
        throw new AppError(
          409,
          "Return the product to Draft before changing Set & Bundles.",
          "SET_CONFIGURATION_DRAFT_ONLY"
        );
      if (setType !== "none" && product.rows[0].sellable_mode !== "simple")
        throw fieldError(
          409,
          "Ready and Custom Sets require one Product SKU. Remove all Variations first.",
          "SET_SINGLE_SKU_REQUIRED",
          {
            field: "setType",
            entity: "product",
            message: "Remove all Variations before selecting a Set type.",
          }
        );
      if (setType !== "none") {
        const activeConfiguration = await client.query(
          `SELECT EXISTS(SELECT 1 FROM product_option_types WHERE product_id=$1 AND is_active) OR
                  EXISTS(SELECT 1 FROM product_variants WHERE product_id=$1 AND is_active) invalid`,
          [id]
        );
        if (activeConfiguration.rows[0].invalid)
          throw fieldError(
            409,
            "Ready and Custom Sets cannot have active Options or Variations.",
            "SET_CONFIGURATION_CONFLICT",
            {
              field: "setType",
              entity: "product",
              message: "Archive or remove active Options and Variations first.",
            }
          );
      }
      const inventory = await client.query(
        "SELECT on_hand_quantity,reserved_quantity FROM simple_inventory_levels WHERE product_id=$1 FOR UPDATE",
        [id]
      );
      if (
        setType === "custom" &&
        inventory.rowCount > 0 &&
        (inventory.rows[0]?.on_hand_quantity !== 0 ||
          inventory.rows[0]?.reserved_quantity !== 0)
      )
        throw fieldError(
          409,
          "Custom Sets cannot have independent stock. Reduce Product inventory and reservations to zero first.",
          "CUSTOM_SET_INVENTORY_CONFLICT",
          {
            field: "setType",
            entity: "product",
            message: "Product stock and reservations must both be zero.",
          }
        );
      const requestedSkus = [
        ...new Set(groups.flatMap((group) => group.choices)),
      ];
      if (requestedSkus.length) {
        const found = await client.query(
          `SELECT registry.sku component_sku,registry.product_id,registry.variant_id,
                  COALESCE(simple_product.name,variant_product.name) product_name,
                  COALESCE(simple_product.set_type,variant_product.set_type) component_set_type,
                  CASE WHEN registry.product_id IS NOT NULL THEN
                    simple_product.status='active' AND simple_product.sellable_mode='simple' AND simple_product.set_type<>'custom'
                  ELSE variant.is_active AND variant_product.status='active' AND variant_product.sellable_mode='configurable' END eligible
             FROM catalog_skus registry
             LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
             LEFT JOIN product_variants variant ON variant.id=registry.variant_id
             LEFT JOIN catalog_products variant_product ON variant_product.id=variant.product_id
            WHERE registry.sku=ANY($1::varchar[]) FOR SHARE OF registry`,
          [requestedSkus]
        );
        if (found.rowCount !== requestedSkus.length)
          throw validationError(
            "Every Custom Set choice must be an existing catalog SKU"
          );
        const invalid = found.rows.find(
          (item) =>
            item.product_id === id ||
            item.component_set_type === "custom" ||
            !item.eligible
        );
        if (invalid)
          throw fieldError(
            422,
            invalid.product_id === id
              ? "A Custom Set cannot contain itself."
              : "Custom Set choices must be active sellable products or Variations, and cannot be Custom Sets.",
            invalid.product_id === id
              ? "CUSTOM_SET_SELF"
              : "CUSTOM_SET_NESTING",
            {
              field: "setComponents",
              entity: "set",
              message:
                invalid.product_id === id
                  ? "Remove the Set's own SKU."
                  : `Remove Custom Set SKU '${invalid.component_sku}'.`,
            }
          );
      }
      await client.query(
        "DELETE FROM custom_set_group_choices WHERE group_id IN (SELECT id FROM custom_set_component_groups WHERE custom_set_product_id=$1)",
        [id]
      );
      await client.query(
        "DELETE FROM custom_set_component_groups WHERE custom_set_product_id=$1",
        [id]
      );
      for (const group of groups) {
        await client.query(
          `INSERT INTO custom_set_component_groups
          (id,custom_set_product_id,name,required_quantity,display_order,created_by_user_id)
          VALUES($1,$2,$3,$4,$5,$6)`,
          [
            group.id,
            id,
            group.name,
            group.requiredQuantity,
            group.displayOrder,
            actorUserId,
          ]
        );
        for (const [displayOrder, sku] of group.choices.entries())
          await client.query(
            `INSERT INTO custom_set_group_choices(group_id,component_sku,display_order,created_by_user_id)
            VALUES($1,$2,$3,$4)`,
            [group.id, sku, displayOrder, actorUserId]
          );
      }
      if (
        setType === "custom" &&
        !customSetPriceRange(await loadCustomSetGroups(client, id), pricing)
      )
        throw validationError(
          "Every Custom Set group requires a positive authoritative choice price"
        );
      if (setType === "custom" && inventory.rowCount) {
        await client.query(
          "SELECT set_config('cosmic_beauty.catalog_delete_scope','mode_conversion',true)"
        );
        await client.query(
          "DELETE FROM simple_inventory_levels WHERE product_id=$1",
          [id]
        );
      } else if (setType !== "custom" && !inventory.rowCount) {
        await client.query(
          "INSERT INTO simple_inventory_levels(product_id,updated_by_user_id) VALUES($1,$2)",
          [id, actorUserId]
        );
      }
      const updated = await client.query(
        `UPDATE catalog_products SET set_type=$2::varchar,
           custom_set_pricing_mode=$3,custom_set_discount_basis_points=$4,custom_set_manual_price_cents=$5,
           base_price_cents=CASE WHEN $2::varchar='custom' THEN NULL ELSE base_price_cents END,
           simple_sku=CASE WHEN $2::varchar='custom' THEN NULL ELSE simple_sku END,
           simple_sale_price_cents=CASE WHEN $2::varchar='custom' THEN NULL ELSE simple_sale_price_cents END,
           simple_low_stock_threshold=CASE WHEN $2::varchar='custom' THEN NULL ELSE simple_low_stock_threshold END,
           version=version+1,updated_at=now(),updated_by_user_id=$6
          WHERE id=$1 AND version=$7 RETURNING version,set_type`,
        [
          id,
          setType,
          pricing?.mode ?? null,
          pricing?.discountBasisPoints ?? null,
          pricing?.manualPriceCents ?? null,
          actorUserId,
          input.version,
        ]
      );
      if (!updated.rowCount) throw productVersionConflict();
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.set_configuration_updated",
        targetType: "catalog_product",
        targetId: id,
        metadata: {
          setType,
          groupCount: groups.length,
          choiceCount: requestedSkus.length,
          pricingMode: pricing?.mode ?? null,
        },
      });
      await client.query("COMMIT");
      return { version: updated.rows[0].version, setType };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function replaceCompleteLook(id, input, actorUserId) {
    validateUuid(id, "Product");
    validateVersion(input?.version);
    if (!Array.isArray(input?.relatedProductIds))
      throw validationError("Related product identifiers must be an array");
    const related = uniqueIds(input.relatedProductIds, "Related product");
    if (related.length > 12)
      throw new AppError(
        422,
        "Complete the Look allows at most twelve products",
        "COMPLETE_LOOK_LIMIT"
      );
    if (related.includes(id))
      throw new AppError(
        422,
        "A product cannot recommend itself",
        "COMPLETE_LOOK_SELF"
      );
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const product = await client.query(
        "SELECT status,version FROM catalog_products WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      if (product.rows[0].status === "archived")
        throw new AppError(
          409,
          "Complete the Look cannot be edited on an Archived product",
          "PRODUCT_ARCHIVED"
        );
      if (product.rows[0].version !== input.version)
        throw productVersionConflict();
      const found = await client.query(
        `SELECT count(*)::integer count FROM catalog_products
          WHERE id=ANY($1::uuid[]) AND status<>'archived'`,
        [related]
      );
      if (found.rows[0].count !== related.length)
        throw new AppError(
          422,
          "Complete the Look selections must be non-Archived products",
          "INVALID_COMPLETE_LOOK"
        );
      await client.query(
        "DELETE FROM product_complete_look WHERE product_id=$1",
        [id]
      );
      for (const [order, relatedId] of related.entries())
        await client.query(
          `INSERT INTO product_complete_look
            (product_id,related_product_id,display_order,created_by_user_id)
           VALUES ($1,$2,$3,$4)`,
          [id, relatedId, order, actorUserId]
        );
      const updated = await client.query(
        `UPDATE catalog_products SET version=version+1,updated_at=now(),updated_by_user_id=$2
          WHERE id=$1 AND version=$3 RETURNING version`,
        [id, actorUserId, input.version]
      );
      if (!updated.rowCount) throw productVersionConflict();
      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.complete_look_updated",
        targetType: "catalog_product",
        targetId: id,
      });
      await client.query("COMMIT");
      return { version: updated.rows[0].version };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function transitionProduct(id, action, version, actorUserId) {
    validateUuid(id, "Product");
    validateVersion(version);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT * FROM catalog_products WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!current.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      if (current.rows[0].version !== version) throw productVersionConflict();
      if (["archive", "draft"].includes(action)) {
        const set = await activeSetUsing(client, { productId: id });
        if (set)
          throw new AppError(
            409,
            `This product is required by Active Custom Set '${set.name}'. Return that Set to Draft or remove the item first.`,
            "ACTIVE_SET_COMPONENT_CONFLICT"
          );
      }
      let status;
      if (action === "activate") {
        if (current.rows[0].status !== "draft")
          throw new AppError(
            409,
            "Only Draft products can be activated",
            "INVALID_PRODUCT_TRANSITION"
          );
        throwActivationErrors(
          await collectActivationErrors(client, current.rows[0], {
            requireCurrentStock: true,
          })
        );
        status = "active";
      } else if (action === "archive") {
        if (current.rows[0].status === "archived")
          throw new AppError(
            409,
            "Product is already Archived",
            "INVALID_PRODUCT_TRANSITION"
          );
        status = "archived";
      } else if (action === "restore") {
        if (current.rows[0].status !== "archived")
          throw new AppError(
            409,
            "Only Archived products can be restored",
            "INVALID_PRODUCT_TRANSITION"
          );
        status = "draft";
      } else if (action === "draft") {
        if (current.rows[0].status !== "active")
          throw new AppError(
            409,
            "Only Active products can return to Draft",
            "INVALID_PRODUCT_TRANSITION"
          );
        status = "draft";
      } else {
        throw new AppError(
          422,
          "Invalid product transition",
          "INVALID_PRODUCT_TRANSITION"
        );
      }
      const result = await client.query(
        `UPDATE catalog_products
            SET status=$2::varchar,
                first_published_at=CASE WHEN $2::varchar='active' THEN COALESCE(first_published_at,now()) ELSE first_published_at END,
                activated_at=CASE WHEN $2::varchar='active' THEN now() ELSE activated_at END,
                activated_by_user_id=CASE WHEN $2::varchar='active' THEN $3::uuid ELSE activated_by_user_id END,
                archived_at=CASE WHEN $2::varchar='archived' THEN now() ELSE NULL END,
                archived_by_user_id=CASE WHEN $2::varchar='archived' THEN $3::uuid ELSE NULL END,
                restored_at=CASE WHEN $4='restore' THEN now() ELSE restored_at END,
                restored_by_user_id=CASE WHEN $4='restore' THEN $3::uuid ELSE restored_by_user_id END,
                version=version+1,updated_at=now(),updated_by_user_id=$3::uuid
          WHERE id=$1 AND version=$5
          RETURNING *`,
        [id, status, actorUserId, action, version]
      );
      if (!result.rowCount) throw productVersionConflict();
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await recordAudit(client, {
        actorUserId,
        action:
          action === "draft"
            ? "catalog.product.returned_to_draft"
            : `catalog.product.${action}d`,
        targetType: "catalog_product",
        targetId: id,
      });
      await client.query("COMMIT");
      return publicProduct(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function activateProduct(id, input, actorUserId) {
    validateUuid(id, "Product");
    validateVersion(input?.version);
    const edits = input?.edits ?? {};
    if (typeof edits !== "object" || Array.isArray(edits))
      throw validationError("Activation edits are invalid");
    const allowedEdits = new Set([
      "basics",
      "quickFacts",
      "configuration",
      "setConfiguration",
      "imageIds",
      "completeLookIds",
    ]);
    if (Object.keys(edits).some((key) => !allowedEdits.has(key)))
      throw validationError("Activation edits contain an unsupported section");

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const initial = await client.query(
        "SELECT * FROM catalog_products WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!initial.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      if (initial.rows[0].version !== input.version)
        throw productVersionConflict();
      if (initial.rows[0].status !== "draft")
        throw new AppError(
          409,
          "Only Draft products can be activated",
          "INVALID_PRODUCT_TRANSITION"
        );

      let submittedConfiguration = edits.configuration;
      if (submittedConfiguration) {
        const existingVariants = await client.query(
          "SELECT id,version FROM product_variants WHERE product_id=$1 FOR UPDATE",
          [id]
        );
        const versions = new Map(
          existingVariants.rows.map((variant) => [variant.id, variant.version])
        );
        for (const variant of submittedConfiguration.variants ?? [])
          if (
            versions.has(variant.id) &&
            variant.version !== versions.get(variant.id)
          )
            throw variantVersionConflict();
      }

      // Reuse the established section validators and mutations while keeping
      // their BEGIN/COMMIT/ROLLBACK boundaries inside this outer transaction.
      const transactionClient = {
        query(sql, values) {
          if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql))
            return Promise.resolve({ rows: [], rowCount: 0 });
          return client.query(sql, values);
        },
        release() {},
      };
      const transactionService = createCatalogProductService({
        pool: { connect: async () => transactionClient },
      });
      let version = input.version;

      if (edits.basics) {
        const result = await transactionService.updateProduct(
          id,
          { ...edits.basics, version },
          actorUserId
        );
        version = result.version;
      }
      if (edits.quickFacts) {
        const result = await transactionService.replaceQuickFacts(
          id,
          { version, quickFacts: edits.quickFacts },
          actorUserId
        );
        version = result.version;
      }
      if (edits.configuration) {
        if (edits.basics) {
          const refreshedVersions = await client.query(
            "SELECT id,version FROM product_variants WHERE product_id=$1",
            [id]
          );
          const versions = new Map(
            refreshedVersions.rows.map((variant) => [
              variant.id,
              variant.version,
            ])
          );
          submittedConfiguration = {
            ...submittedConfiguration,
            variants: submittedConfiguration.variants.map((variant) =>
              versions.has(variant.id)
                ? { ...variant, version: versions.get(variant.id) }
                : variant
            ),
          };
        }
        const result = await transactionService.replaceConfiguration(
          id,
          { version, ...submittedConfiguration },
          actorUserId
        );
        version = result.version;
      }
      if (edits.setConfiguration) {
        const result = await transactionService.replaceSetConfiguration(
          id,
          { version, ...edits.setConfiguration },
          actorUserId
        );
        version = result.version;
      }
      if (edits.imageIds) {
        const imageIds = edits.imageIds;
        if (
          !Array.isArray(imageIds) ||
          imageIds.length < 1 ||
          imageIds.length > 6 ||
          new Set(imageIds).size !== imageIds.length
        )
          throw validationError("Provide each active product image once");
        imageIds.forEach((imageId) => validateUuid(imageId, "Image"));
        const existing = await client.query(
          `SELECT id FROM product_images
            WHERE product_id=$1 AND archived_at IS NULL FOR UPDATE`,
          [id]
        );
        if (
          existing.rowCount !== imageIds.length ||
          existing.rows.some((row) => !imageIds.includes(row.id))
        )
          throw validationError("Provide each active product image once");
        await client.query(
          `UPDATE product_images SET display_order=display_order+1000
            WHERE product_id=$1 AND archived_at IS NULL`,
          [id]
        );
        const orderCases = imageIds
          .map((_, index) => `WHEN $${index + 2}::uuid THEN ${index}`)
          .join(" ");
        await client.query(
          `UPDATE product_images
              SET display_order=CASE id ${orderCases} END,
                  version=version+1,updated_at=now(),updated_by_user_id=$${imageIds.length + 2}
            WHERE product_id=$1 AND archived_at IS NULL`,
          [id, ...imageIds, actorUserId]
        );
        const bumped = await client.query(
          `UPDATE catalog_products SET version=version+1,updated_at=now(),updated_by_user_id=$2
            WHERE id=$1 AND version=$3 RETURNING version`,
          [id, actorUserId, version]
        );
        if (!bumped.rowCount) throw productVersionConflict();
        version = bumped.rows[0].version;
        await recordAudit(client, {
          actorUserId,
          action: "catalog.product.images_reordered",
          targetType: "catalog_product",
          targetId: id,
        });
      }
      if (edits.completeLookIds) {
        const result = await transactionService.replaceCompleteLook(
          id,
          { version, relatedProductIds: edits.completeLookIds },
          actorUserId
        );
        version = result.version;
      }

      const current = await client.query(
        "SELECT * FROM catalog_products WHERE id=$1 FOR UPDATE",
        [id]
      );
      throwActivationErrors(
        await collectActivationErrors(client, current.rows[0], {
          requireCurrentStock: true,
        })
      );
      const activated = await client.query(
        `UPDATE catalog_products
            SET status='active',first_published_at=COALESCE(first_published_at,now()),
                activated_at=now(),activated_by_user_id=$2,
                version=version+1,updated_at=now(),updated_by_user_id=$2
          WHERE id=$1 AND version=$3 RETURNING *`,
        [id, actorUserId, version]
      );
      if (!activated.rowCount) throw productVersionConflict();
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.activated",
        targetType: "catalog_product",
        targetId: id,
      });
      await client.query("COMMIT");
      return publicProduct(activated.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function getActivationIssues(id) {
    validateUuid(id, "Product");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        "SELECT * FROM catalog_products WHERE id=$1 FOR SHARE",
        [id]
      );
      if (!result.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
      const issues = await collectActivationErrors(client, result.rows[0], {
        requireCurrentStock: true,
      });
      await client.query("COMMIT");
      return { issues };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  const inventoryAffectingMutations = new Set([
    "updateProduct",
    "replaceConfiguration",
    "createVariant",
    "updateVariant",
    "setVariantActive",
    "updateVariantSku",
    "deleteVariant",
    "removeAllVariants",
    "deleteOptionType",
    "deleteOptionValue",
    "convertSellableMode",
    "deleteProduct",
    "replaceSetConfiguration",
    "activateProduct",
    "transitionProduct",
  ]);

  function publishProductMutation(name, operation) {
    if (!realtimePublisher) return operation;
    return async (...args) => {
      const result = await operation(...args);
      const productId =
        name === "createProduct"
          ? result?.id
          : (result?.product?.id ?? result?.deletedProductId ?? args[0]);
      const version =
        result?.productVersion ??
        result?.product?.version ??
        result?.version ??
        (result?.id === productId ? result.version : undefined);
      try {
        realtimePublisher.publishAdmin("product.updated", {
          entityId: productId,
          version,
        });
        if (inventoryAffectingMutations.has(name)) {
          realtimePublisher.publishAdmin("inventory.updated", {
            entityId: productId,
          });
        }
        realtimePublisher.publishPublic("product.storefront_changed", {
          entityId: productId,
          version,
        });
      } catch (error) {
        console.error(
          "Failed to publish committed Product event:",
          error.message
        );
      }
      return result;
    };
  }

  return {
    listProducts,
    getProduct,
    createProduct: publishProductMutation("createProduct", createProduct),
    updateProduct: publishProductMutation("updateProduct", updateProduct),
    replaceQuickFacts: publishProductMutation(
      "replaceQuickFacts",
      replaceQuickFacts
    ),
    replaceConfiguration: publishProductMutation(
      "replaceConfiguration",
      replaceConfiguration
    ),
    createVariant: publishProductMutation("createVariant", createVariant),
    updateVariant: publishProductMutation("updateVariant", updateVariant),
    setVariantActive: publishProductMutation(
      "setVariantActive",
      setVariantActive
    ),
    updateVariantSku: publishProductMutation(
      "updateVariantSku",
      updateVariantSku
    ),
    deleteVariant: publishProductMutation("deleteVariant", deleteVariant),
    removeAllVariants: publishProductMutation(
      "removeAllVariants",
      removeAllVariants
    ),
    deleteOptionType: publishProductMutation(
      "deleteOptionType",
      deleteOptionType
    ),
    deleteOptionValue: publishProductMutation(
      "deleteOptionValue",
      deleteOptionValue
    ),
    convertSellableMode: publishProductMutation(
      "convertSellableMode",
      convertSellableMode
    ),
    deleteProduct: publishProductMutation("deleteProduct", deleteProduct),
    searchSetComponentSkus,
    replaceSetConfiguration: publishProductMutation(
      "replaceSetConfiguration",
      replaceSetConfiguration
    ),
    replaceCompleteLook: publishProductMutation(
      "replaceCompleteLook",
      replaceCompleteLook
    ),
    activateProduct: publishProductMutation(
      "activateProduct",
      activateProduct
    ),
    getActivationIssues,
    transitionProduct: publishProductMutation(
      "transitionProduct",
      transitionProduct
    ),
  };
}
