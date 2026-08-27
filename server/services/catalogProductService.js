import { createId } from "../utils/authTokens.js";
import { AppError } from "../utils/appError.js";
import {
  validateOptionType,
  validateProduct,
  validateQuickFacts,
  validateUuid,
  validateVariant,
  validateVersion,
} from "../utils/catalogValidation.js";
import { calculateVariantRegularPriceCents } from "../utils/pricing.js";
import { recordAudit } from "./auditService.js";

const PRODUCT_STATUSES = new Set(["draft", "active", "archived"]);
const STOCK_STATES = new Set(["in_stock", "low_stock", "sold_out"]);
const MAX_ACTIVE_VARIANTS = 500;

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

function translate(error) {
  if (error instanceof AppError) throw error;
  if (["40P01", "40001"].includes(error.code))
    throw new AppError(
      409,
      "Catalog data changed concurrently. Reload and try again.",
      "PRODUCT_CONCURRENCY_CONFLICT"
    );
  if (error.code === "23505")
    throw new AppError(
      409,
      "A product slug, SKU, option name, value, or variant combination is already in use",
      "PRODUCT_CONFLICT"
    );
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

function missingBasePriceError() {
  return validationError(
    "A positive product base price is required before saving variants"
  );
}

function assertSalePrice(variant, effectiveRegularPriceCents) {
  if (
    variant.sale_price_cents !== null &&
    variant.sale_price_cents >= effectiveRegularPriceCents
  ) {
    const error = new AppError(
      422,
      `Sale price for SKU ${variant.sku} must be lower than its effective regular price`,
      "VARIANT_SALE_PRICE_CONFLICT"
    );
    error.details = { variants: [{ id: variant.id, sku: variant.sku }] };
    throw error;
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

function priceVariant(variant, basePriceCents, assignments) {
  if (basePriceCents === null) throw missingBasePriceError();
  const calculatedRegularPriceCents = calculateVariantRegularPriceCents(
    basePriceCents,
    assignments.map((assignment) => assignment.price_adjustment_cents)
  );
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
  if (basePriceCents === null) throw missingBasePriceError();
  const adjustments = await client.query(
    `SELECT assignment.variant_id,value.price_adjustment_cents
       FROM variant_option_values assignment
       JOIN product_option_values value ON value.id=assignment.option_value_id
       JOIN product_variants variant ON variant.id=assignment.variant_id
      WHERE variant.product_id=$1`,
    [productId]
  );
  for (const variant of variants.rows) {
    const calculatedRegularPriceCents = calculateVariantRegularPriceCents(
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

export function createCatalogProductService({ pool }) {
  async function collectActivationErrors(queryable, product) {
    const errors = [];
    if (!product.base_price_cents)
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
    if (activeTypeCount === 0) {
      if (
        variants.rowCount !== 1 ||
        variants.rows[0]?.is_default !== true ||
        variants.rows[0]?.assignment_count !== 0
      )
        errors.push({
          field: "variants",
          message:
            "A product without visible options requires exactly one active, unassigned Default variant.",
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
          message: "Default variants are not allowed with visible options.",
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
        `(product.name ILIKE $${values.length} OR product.slug ILIKE $${values.length} OR product.id::text ILIKE $${values.length} OR EXISTS (
          SELECT 1 FROM product_variants searched_variant
           WHERE searched_variant.product_id=product.id AND searched_variant.sku ILIKE $${values.length}
        ))`
      );
    }
    if (filters.categoryId) {
      values.push(validateUuid(filters.categoryId, "Category"));
      where.push(`product.category_id=$${values.length}`);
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
              image_summary.image_count,
              stock.variant_count,stock.minimum_price_cents,stock.maximum_price_cents,
              stock.on_hand_quantity,stock.reserved_quantity,stock.available_quantity,
              stock.has_low_stock,
              count(*) OVER()::integer total_count
         FROM catalog_products product
         LEFT JOIN catalog_brands brand ON brand.id=product.brand_id
         LEFT JOIN catalog_categories category ON category.id=product.category_id
         LEFT JOIN LATERAL (
           SELECT count(*)::integer image_count
             FROM product_images image
            WHERE image.product_id=product.id AND image.archived_at IS NULL
         ) image_summary ON true
         LEFT JOIN LATERAL (
           SELECT count(*)::integer variant_count,
                  min(COALESCE(variant.sale_price_cents,variant.regular_price_cents)) minimum_price_cents,
                  max(COALESCE(variant.sale_price_cents,variant.regular_price_cents)) maximum_price_cents,
                  COALESCE(sum(level.on_hand_quantity),0)::integer on_hand_quantity,
                  COALESCE(sum(level.reserved_quantity),0)::integer reserved_quantity,
                  COALESCE(sum(level.available_quantity),0)::integer available_quantity,
                  COALESCE(bool_or(level.available_quantity>0 AND level.available_quantity<=COALESCE(variant.low_stock_threshold,5)),false) has_low_stock
             FROM product_variants variant
             LEFT JOIN inventory_levels level ON level.variant_id=variant.id
            WHERE variant.product_id=product.id AND variant.is_active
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
             SELECT COALESCE(sum(level.available_quantity),0)::integer available_quantity,
                    COALESCE(bool_or(level.available_quantity>0 AND level.available_quantity<=COALESCE(variant.low_stock_threshold,5)),false) has_low_stock
               FROM product_variants variant
               LEFT JOIN inventory_levels level ON level.variant_id=variant.id
              WHERE variant.product_id=product.id AND variant.is_active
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
    const [facts, types, values, variants, assignments, images, completeLook] =
      await Promise.all([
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
          `SELECT relation.related_product_id id,product.name,product.status,relation.display_order
             FROM product_complete_look relation
             JOIN catalog_products product ON product.id=relation.related_product_id
            WHERE relation.product_id=$1
            ORDER BY relation.display_order`,
          [id]
        ),
      ]);
    return {
      ...publicProduct(result.rows[0]),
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
        publicVariant(
          variant,
          assignments.rows,
          result.rows[0].base_price_cents
        )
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
      completeLook: completeLook.rows,
    };
  }

  async function createProduct(input, actorUserId) {
    const value = validateProduct(input);
    const id = createId();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `INSERT INTO catalog_products
          (id,name,slug,brand_id,category_id,description,ingredients,how_to_use,warnings,
           is_featured,base_price_cents,created_by_user_id,updated_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12)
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
          value.basePriceCents ?? null,
          actorUserId,
        ]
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
      translate(error);
    } finally {
      client.release();
    }
  }

  async function updateProduct(id, input, actorUserId) {
    validateUuid(id, "Product");
    const value = validateProduct(input);
    validateVersion(value.version);
    const client = await pool.connect();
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
      const slugChanged = current.rows[0].slug !== value.slug;
      const basePriceCents =
        value.basePriceCents === undefined
          ? current.rows[0].base_price_cents
          : value.basePriceCents;
      const result = await client.query(
        `UPDATE catalog_products
            SET name=$2,slug=$3,brand_id=$4,category_id=$5,description=$6,
                ingredients=$7,how_to_use=$8,warnings=$9,is_featured=$10,
                base_price_cents=$11,
                version=version+1,updated_at=now(),updated_by_user_id=$12
          WHERE id=$1 AND version=$13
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
          basePriceCents,
          actorUserId,
          value.version,
        ]
      );
      if (!result.rowCount) throw productVersionConflict();
      await recalculateStoredVariants(client, id, basePriceCents, actorUserId);
      if (slugChanged && current.rows[0].first_published_at)
        await client.query(
          `INSERT INTO product_slug_history
            (id,product_id,slug,replaced_by_user_id)
           VALUES ($1,$2,$3,$4)`,
          [createId(), id, current.rows[0].slug, actorUserId]
        );
      if (result.rows[0].status === "active")
        throwActivationErrors(
          await collectActivationErrors(client, result.rows[0])
        );
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await recordAudit(client, {
        actorUserId,
        action: slugChanged
          ? "catalog.product.slug_changed"
          : "catalog.product.updated",
        targetType: "catalog_product",
        targetId: id,
        metadata: slugChanged
          ? { previousSlug: current.rows[0].slug, newSlug: value.slug }
          : {},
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

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const product = await client.query(
        "SELECT status,version,base_price_cents FROM catalog_products WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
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

      const updated = await client.query(
        `UPDATE catalog_products
            SET version=version+1,updated_at=now(),updated_by_user_id=$2
          WHERE id=$1 AND version=$3
          RETURNING version`,
        [id, actorUserId, input.version]
      );
      if (!updated.rowCount) throw productVersionConflict();
      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.configuration_updated",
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

  async function createVariant(productId, input, actorUserId) {
    validateUuid(productId, "Product");
    const variant = validateVariant(input);
    validateVersion(variant.productVersion);
    const variantId = variant.id ?? createId();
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
          "Variants cannot be added to an Archived product",
          "PRODUCT_ARCHIVED"
        );
      if (product.rows[0].version !== variant.productVersion)
        throw productVersionConflict();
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
      translate(error);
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
      translate(error);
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
      let status;
      if (action === "activate") {
        if (current.rows[0].status !== "draft")
          throw new AppError(
            409,
            "Only Draft products can be activated",
            "INVALID_PRODUCT_TRANSITION"
          );
        throwActivationErrors(
          await collectActivationErrors(client, current.rows[0])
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
        action: `catalog.product.${action}d`,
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

  return {
    listProducts,
    getProduct,
    createProduct,
    updateProduct,
    replaceQuickFacts,
    replaceConfiguration,
    createVariant,
    updateVariant,
    setVariantActive,
    replaceCompleteLook,
    transitionProduct,
  };
}
