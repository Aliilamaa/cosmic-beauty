import { AppError } from "../utils/appError.js";
import {
  validateInventoryAdjustment,
  validateLowStockThresholdUpdate,
  validateUuid,
} from "../utils/catalogValidation.js";
import { createId } from "../utils/authTokens.js";
import { recordAudit } from "./auditService.js";

const STOCK_STATES = new Set(["in_stock", "low_stock", "sold_out"]);
const POSTGRES_INTEGER_MAX = 2_147_483_647;

function validationError(message) {
  return new AppError(422, message, "CATALOG_VALIDATION_ERROR");
}

function translateInventoryError(error) {
  if (error instanceof AppError) return error;
  if (["40P01", "40001"].includes(error.code))
    return new AppError(
      409,
      "Inventory changed concurrently. Retry the adjustment.",
      "INVENTORY_CONCURRENCY_CONFLICT"
    );
  return error;
}

function pageValue(value, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum)
    throw validationError("Pagination values are invalid");
  return parsed;
}

function publicInventory(row) {
  const effectiveThreshold = Number(row.effective_low_stock_threshold);
  const available = Number(row.available_quantity);
  return {
    variantId: row.variant_id,
    productId: row.product_id,
    productName: row.product_name,
    sku: row.sku,
    onHandQuantity: Number(row.on_hand_quantity),
    reservedQuantity: Number(row.reserved_quantity),
    availableQuantity: available,
    lowStockThreshold: row.low_stock_threshold,
    effectiveLowStockThreshold: effectiveThreshold,
    stockState:
      available === 0
        ? "sold_out"
        : available <= effectiveThreshold
          ? "low_stock"
          : "in_stock",
    isLowStock: available > 0 && available <= effectiveThreshold,
    inventoryVersion: row.inventory_version,
    variantVersion: row.variant_version,
    productVersion: row.product_version,
    updatedAt: row.updated_at,
  };
}

function thresholdResult({ product, variant, level, changed }) {
  const storedThreshold = variant.low_stock_threshold;
  const effectiveThreshold = storedThreshold ?? 5;
  const available = Number(level.available_quantity);
  return {
    variantId: variant.id,
    productId: variant.product_id,
    lowStockThreshold: storedThreshold,
    effectiveLowStockThreshold: effectiveThreshold,
    changed,
    version: variant.version,
    productVersion: product.version,
    onHandQuantity: Number(level.on_hand_quantity),
    reservedQuantity: Number(level.reserved_quantity),
    availableQuantity: available,
    stockState:
      available === 0
        ? "sold_out"
        : available <= effectiveThreshold
          ? "low_stock"
          : "in_stock",
    isLowStock: available > 0 && available <= effectiveThreshold,
  };
}

function publicHistory(row) {
  return {
    id: row.id,
    requestId: row.request_id,
    variantId: row.variant_id,
    quantityBefore: row.on_hand_before,
    quantityChange: row.on_hand_change,
    quantityAfter: row.on_hand_after,
    reservedBefore: row.reserved_before,
    reservedChange: row.reserved_change,
    reservedAfter: row.reserved_after,
    availableBefore: row.available_before,
    availableAfter: row.available_after,
    reason: row.reason,
    note: row.note,
    source: row.source,
    sourceReferenceType: row.source_reference_type,
    sourceReferenceId: row.source_reference_id,
    actorName: row.actor_name,
    occurredAt: row.occurred_at,
  };
}

function encodeCursor(row) {
  const occurredAt =
    row.occurred_at instanceof Date
      ? row.occurred_at.toISOString()
      : String(row.occurred_at);
  return Buffer.from(JSON.stringify([occurredAt, row.id])).toString(
    "base64url"
  );
}

function decodeCursor(value) {
  if (!value) return null;
  try {
    const [occurredAt, id] = JSON.parse(
      Buffer.from(String(value), "base64url").toString("utf8")
    );
    if (
      typeof occurredAt !== "string" ||
      !Number.isFinite(Date.parse(occurredAt))
    )
      throw new Error("invalid timestamp");
    return {
      occurredAt: new Date(occurredAt).toISOString(),
      id: validateUuid(id, "History cursor"),
    };
  } catch {
    throw validationError("Inventory-history cursor is invalid");
  }
}

export function createInventoryService({ pool }) {
  async function listInventory(filters = {}) {
    if (typeof filters === "string") filters = { search: filters };
    const page = pageValue(filters.page, 1);
    const pageSize = pageValue(filters.pageSize, 25, 100);
    const offset = (page - 1) * pageSize;
    const search = String(filters.search ?? "").trim();
    const stockState = String(filters.stockState ?? "")
      .trim()
      .toLowerCase();
    if (stockState && !STOCK_STATES.has(stockState))
      throw validationError("Stock-state filter is invalid");
    const values = [search];
    const where = [
      "product.status<>'archived'",
      "variant.is_active",
      "($1='' OR product.name ILIKE '%' || $1 || '%' OR variant.sku ILIKE '%' || $1 || '%' OR variant.id::text ILIKE '%' || $1 || '%')",
    ];
    if (stockState === "sold_out") where.push("level.available_quantity<=0");
    else if (stockState === "low_stock")
      where.push(
        "level.available_quantity>0 AND level.available_quantity<=COALESCE(variant.low_stock_threshold,5)"
      );
    else if (stockState === "in_stock")
      where.push(
        "level.available_quantity>COALESCE(variant.low_stock_threshold,5)"
      );
    values.push(pageSize, offset);
    const result = await pool.query(
      `SELECT level.*,level.version inventory_version,
              variant.product_id,variant.sku,variant.low_stock_threshold,
              COALESCE(variant.low_stock_threshold,5) effective_low_stock_threshold,
              variant.version variant_version,product.version product_version,
              product.name product_name,count(*) OVER()::integer total_count
         FROM inventory_levels level
         JOIN product_variants variant ON variant.id=level.variant_id
         JOIN catalog_products product ON product.id=variant.product_id
        WHERE ${where.join(" AND ")}
        ORDER BY product.normalized_slug,variant.sku,variant.id
        LIMIT $2 OFFSET $3`,
      values
    );
    let total = Number(result.rows[0]?.total_count ?? 0);
    if (result.rowCount === 0 && page > 1) {
      const count = await pool.query(
        `SELECT count(*)::integer total
           FROM inventory_levels level
           JOIN product_variants variant ON variant.id=level.variant_id
           JOIN catalog_products product ON product.id=variant.product_id
          WHERE ${where.join(" AND ")}`,
        values.slice(0, -2)
      );
      total = Number(count.rows[0].total);
    }
    return {
      inventory: result.rows.map(publicInventory),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: total ? Math.ceil(total / pageSize) : 0,
      },
    };
  }

  async function listHistory(variantId, filters = {}) {
    validateUuid(variantId, "Variant");
    const pageSize = pageValue(filters.pageSize, 50, 100);
    const cursor = decodeCursor(filters.cursor);
    const existence = await pool.query(
      "SELECT 1 FROM product_variants WHERE id=$1",
      [variantId]
    );
    if (!existence.rowCount)
      throw new AppError(
        404,
        "Variant inventory not found",
        "INVENTORY_NOT_FOUND"
      );
    const values = [variantId];
    let cursorClause = "";
    if (cursor) {
      values.push(cursor.occurredAt, cursor.id);
      cursorClause =
        "AND (history.occurred_at,history.id)<($2::timestamptz,$3::uuid)";
    }
    values.push(pageSize + 1);
    const result = await pool.query(
      `SELECT history.*,user_account.name actor_name
         FROM inventory_history history
         LEFT JOIN admin_users user_account ON user_account.id=history.actor_user_id
        WHERE history.variant_id=$1 ${cursorClause}
        ORDER BY history.occurred_at DESC,history.id DESC
        LIMIT $${values.length}`,
      values
    );
    const hasMore = result.rows.length > pageSize;
    const rows = result.rows.slice(0, pageSize);
    return {
      history: rows.map(publicHistory),
      nextCursor: hasMore && rows.length ? encodeCursor(rows.at(-1)) : null,
    };
  }

  async function adjustInventory(variantId, input, actorUserId) {
    validateUuid(variantId, "Variant");
    const value = validateInventoryAdjustment(input);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,20260824))",
        [value.requestId]
      );
      const prior = await client.query(
        "SELECT * FROM inventory_history WHERE request_id=$1",
        [value.requestId]
      );
      if (prior.rowCount) {
        const row = prior.rows[0];
        if (
          row.variant_id !== variantId ||
          row.on_hand_change !== value.quantityChange ||
          row.reserved_change !== 0 ||
          row.source !== "manual_adjustment" ||
          row.source_reference_type !== "inventory_adjustment" ||
          row.source_reference_id !== value.requestId ||
          row.reason !== value.reason ||
          (row.note ?? null) !== value.note ||
          row.actor_user_id !== actorUserId
        )
          throw new AppError(
            409,
            "Request UUID was already used for a different adjustment",
            "INVENTORY_IDEMPOTENCY_CONFLICT"
          );
        await client.query("COMMIT");
        return {
          replayed: true,
          historyId: row.id,
          quantityAfter: row.on_hand_after,
          availableQuantity: row.available_after,
        };
      }

      const variantIdentity = await client.query(
        "SELECT product_id FROM product_variants WHERE id=$1",
        [variantId]
      );
      if (!variantIdentity.rowCount)
        throw new AppError(404, "Variant not found", "INVENTORY_NOT_FOUND");
      const productId = variantIdentity.rows[0].product_id;
      const product = await client.query(
        "SELECT status FROM catalog_products WHERE id=$1 FOR UPDATE",
        [productId]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "INVENTORY_NOT_FOUND");
      const variant = await client.query(
        `SELECT is_active FROM product_variants
          WHERE id=$1 AND product_id=$2 FOR UPDATE`,
        [variantId, productId]
      );
      if (!variant.rowCount)
        throw new AppError(404, "Variant not found", "INVENTORY_NOT_FOUND");
      if (!variant.rows[0].is_active)
        throw new AppError(
          409,
          "Archived variants cannot be adjusted",
          "VARIANT_ARCHIVED"
        );
      if (product.rows[0].status === "archived")
        throw new AppError(
          409,
          "Inventory for Archived products cannot be adjusted",
          "PRODUCT_ARCHIVED"
        );

      const level = await client.query(
        "SELECT * FROM inventory_levels WHERE variant_id=$1 FOR UPDATE",
        [variantId]
      );
      if (!level.rowCount)
        throw new AppError(
          404,
          "Variant inventory not found",
          "INVENTORY_NOT_FOUND"
        );
      const before = level.rows[0];
      const after = before.on_hand_quantity + value.quantityChange;
      if (after > POSTGRES_INTEGER_MAX)
        throw new AppError(
          409,
          "Adjustment would exceed the supported stock quantity",
          "INVENTORY_QUANTITY_LIMIT"
        );
      if (after < before.reserved_quantity)
        throw new AppError(
          409,
          "Adjustment cannot reduce on-hand stock below reserved stock",
          "INSUFFICIENT_UNRESERVED_STOCK"
        );
      const historyId = createId();
      await client.query(
        `INSERT INTO inventory_history
          (id,request_id,variant_id,on_hand_before,on_hand_change,on_hand_after,
           reserved_before,reserved_change,reserved_after,available_before,available_after,
           source,reason,note,source_reference_type,source_reference_id,actor_user_id)
         VALUES ($1,$2::uuid,$3,$4,$5,$6,$7,0,$7,$8,$9,
                 'manual_adjustment',$10,$11,'inventory_adjustment',$2::uuid::text,$12)`,
        [
          historyId,
          value.requestId,
          variantId,
          before.on_hand_quantity,
          value.quantityChange,
          after,
          before.reserved_quantity,
          before.available_quantity,
          after - before.reserved_quantity,
          value.reason,
          value.note,
          actorUserId,
        ]
      );
      const updated = await client.query(
        `UPDATE inventory_levels
            SET on_hand_quantity=$2,last_history_id=$3,version=version+1,
                updated_at=now(),updated_by_user_id=$4
          WHERE variant_id=$1
          RETURNING *`,
        [variantId, after, historyId, actorUserId]
      );
      await recordAudit(client, {
        actorUserId,
        action: "inventory.adjusted",
        targetType: "product_variant",
        targetId: variantId,
        metadata: {
          historyId,
          requestId: value.requestId,
          quantityChange: value.quantityChange,
          reason: value.reason,
        },
      });
      await client.query("COMMIT");
      return {
        replayed: false,
        historyId,
        quantityAfter: updated.rows[0].on_hand_quantity,
        availableQuantity: updated.rows[0].available_quantity,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw translateInventoryError(error);
    } finally {
      client.release();
    }
  }

  async function updateLowStockThreshold(variantId, input, actorUserId) {
    validateUuid(variantId, "Variant");
    const value = validateLowStockThresholdUpdate(input);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const identity = await client.query(
        "SELECT product_id FROM product_variants WHERE id=$1",
        [variantId]
      );
      if (!identity.rowCount)
        throw new AppError(404, "Variant not found", "INVENTORY_NOT_FOUND");
      const product = await client.query(
        "SELECT id,status,version FROM catalog_products WHERE id=$1 FOR UPDATE",
        [identity.rows[0].product_id]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "INVENTORY_NOT_FOUND");
      const variant = await client.query(
        `SELECT id,product_id,is_active,low_stock_threshold,version
           FROM product_variants
          WHERE id=$1 AND product_id=$2 FOR UPDATE`,
        [variantId, product.rows[0].id]
      );
      if (!variant.rowCount)
        throw new AppError(404, "Variant not found", "INVENTORY_NOT_FOUND");
      const level = await client.query(
        "SELECT * FROM inventory_levels WHERE variant_id=$1 FOR UPDATE",
        [variantId]
      );
      if (!level.rowCount)
        throw new AppError(
          404,
          "Variant inventory not found",
          "INVENTORY_NOT_FOUND"
        );
      const productRow = product.rows[0];
      const variantRow = variant.rows[0];
      if (productRow.version !== value.productVersion)
        throw new AppError(
          409,
          "This product was changed by another user. Reload and try again.",
          "PRODUCT_VERSION_CONFLICT"
        );
      if (variantRow.version !== value.version)
        throw new AppError(
          409,
          "This variant was changed by another user. Reload and try again.",
          "VARIANT_VERSION_CONFLICT"
        );
      if (productRow.status === "archived")
        throw new AppError(
          409,
          "Low-stock thresholds for Archived products cannot be changed",
          "PRODUCT_ARCHIVED"
        );
      if (!variantRow.is_active)
        throw new AppError(
          409,
          "Low-stock thresholds for Archived variants cannot be changed",
          "VARIANT_ARCHIVED"
        );
      if (variantRow.low_stock_threshold === value.lowStockThreshold) {
        await client.query("COMMIT");
        return thresholdResult({
          product: productRow,
          variant: variantRow,
          level: level.rows[0],
          changed: false,
        });
      }
      const updatedVariant = await client.query(
        `UPDATE product_variants
            SET low_stock_threshold=$3,version=version+1,
                updated_at=now(),updated_by_user_id=$4
          WHERE id=$1 AND product_id=$2
          RETURNING id,product_id,low_stock_threshold,version`,
        [variantId, productRow.id, value.lowStockThreshold, actorUserId]
      );
      const updatedProduct = await client.query(
        `UPDATE catalog_products
            SET version=version+1,updated_at=now(),updated_by_user_id=$2
          WHERE id=$1 RETURNING version`,
        [productRow.id, actorUserId]
      );
      const previousEffective = variantRow.low_stock_threshold ?? 5;
      const nextEffective = value.lowStockThreshold ?? 5;
      await recordAudit(client, {
        actorUserId,
        action: "inventory.low_stock_threshold_updated",
        targetType: "product_variant",
        targetId: variantId,
        metadata: {
          previousLowStockThreshold: variantRow.low_stock_threshold,
          newLowStockThreshold: value.lowStockThreshold,
          previousEffectiveLowStockThreshold: previousEffective,
          newEffectiveLowStockThreshold: nextEffective,
        },
      });
      await client.query("COMMIT");
      return thresholdResult({
        product: { ...productRow, version: updatedProduct.rows[0].version },
        variant: updatedVariant.rows[0],
        level: level.rows[0],
        changed: true,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw translateInventoryError(error);
    } finally {
      client.release();
    }
  }

  return {
    listInventory,
    listHistory,
    adjustInventory,
    updateLowStockThreshold,
  };
}
