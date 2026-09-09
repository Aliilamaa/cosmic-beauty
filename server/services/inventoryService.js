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

// No fallback: a product with no explicitly saved threshold cannot be Low
// Stock, full stop. `null` is a real, permanent state ("Not set"), not a
// placeholder for some assumed number.
function numberOrNull(value) {
  return value === null || value === undefined ? null : Number(value);
}
function isLowStock(available, threshold) {
  return available > 0 && threshold !== null && available <= threshold;
}

function publicInventory(row) {
  const threshold = numberOrNull(row.effective_low_stock_threshold);
  const available = Number(row.available_quantity);
  const lowStock = isLowStock(available, threshold);
  return {
    sellableId: row.sellable_id ?? row.variant_id,
    sellableType: row.sellable_type ?? "variant",
    variantId: row.variant_id,
    productId: row.product_id,
    productName: row.product_name,
    primaryImage: row.primary_image_id
      ? {
          id: row.primary_image_id,
          altText: row.primary_image_alt_text,
          version: row.primary_image_version,
        }
      : null,
    sku: row.sku,
    onHandQuantity: Number(row.on_hand_quantity),
    reservedQuantity: Number(row.reserved_quantity),
    availableQuantity: available,
    lowStockThreshold: row.low_stock_threshold,
    effectiveLowStockThreshold: threshold,
    stockState: available === 0 ? "sold_out" : lowStock ? "low_stock" : "in_stock",
    isLowStock: lowStock,
    inventoryVersion: row.inventory_version,
    variantVersion: row.variant_version,
    productVersion: row.product_version,
    updatedAt: row.updated_at,
  };
}

function thresholdResult({ product, variant, level, changed }) {
  const threshold = numberOrNull(variant.low_stock_threshold);
  const available = Number(level.available_quantity);
  const lowStock = isLowStock(available, threshold);
  return {
    variantId: variant.id,
    productId: variant.product_id,
    lowStockThreshold: variant.low_stock_threshold,
    effectiveLowStockThreshold: threshold,
    changed,
    version: variant.version,
    productVersion: product.version,
    onHandQuantity: Number(level.on_hand_quantity),
    reservedQuantity: Number(level.reserved_quantity),
    availableQuantity: available,
    stockState: available === 0 ? "sold_out" : lowStock ? "low_stock" : "in_stock",
    isLowStock: lowStock,
  };
}

function publicHistory(row) {
  return {
    id: row.id,
    requestId: row.request_id,
    variantId: row.variant_id,
    sellableType: row.sellable_kind_snapshot,
    productIdSnapshot: row.product_id_snapshot,
    variantIdSnapshot: row.variant_id_snapshot,
    productNameSnapshot: row.product_name_snapshot,
    skuSnapshot: row.sku_snapshot,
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

export function createInventoryService({ pool, realtimePublisher = null }) {
  async function loadInventoryItem(queryable, sellableId) {
    const result = await queryable.query(
      `WITH sellable AS (
         SELECT variant.id sellable_id,'variant'::text sellable_type,
                variant.id variant_id,variant.product_id,variant.sku,
                variant.low_stock_threshold,
                variant.low_stock_threshold effective_low_stock_threshold,
                level.on_hand_quantity,level.reserved_quantity,
                level.available_quantity,level.version inventory_version,
                level.updated_at,variant.version variant_version,
                product.version product_version,product.name product_name,
                product.status product_status
           FROM product_variants variant
           JOIN inventory_levels level ON level.variant_id=variant.id
           JOIN catalog_products product ON product.id=variant.product_id
          WHERE variant.id=$1
         UNION ALL
         SELECT product.id,'simple'::text,NULL::uuid,product.id,
                product.simple_sku,product.simple_low_stock_threshold,
                product.simple_low_stock_threshold,level.on_hand_quantity,
                level.reserved_quantity,level.available_quantity,level.version,
                level.updated_at,NULL::integer,product.version,product.name,
                product.status
           FROM catalog_products product
           JOIN simple_inventory_levels level ON level.product_id=product.id
          WHERE product.id=$1 AND product.sellable_mode='simple'
            AND product.set_type<>'custom'
       )
       SELECT sellable.*,image.id primary_image_id,
              image.alt_text primary_image_alt_text,
              image.version primary_image_version
         FROM sellable
         LEFT JOIN LATERAL (
           SELECT id,alt_text,version FROM product_images
            WHERE product_id=sellable.product_id
              AND archived_at IS NULL AND purged_at IS NULL
            ORDER BY display_order,created_at,id LIMIT 1
         ) image ON true`,
      [sellableId]
    );
    return result.rowCount ? publicInventory(result.rows[0]) : null;
  }

  async function affectedProductIds(queryable, inventory) {
    const ids = new Set([inventory.productId]);
    if (!realtimePublisher || !inventory.sku) return [...ids];
    const related = await queryable.query(
      `SELECT DISTINCT group_row.custom_set_product_id product_id
         FROM custom_set_group_choices choice
         JOIN custom_set_component_groups group_row ON group_row.id=choice.group_id
        WHERE choice.component_sku=$1`,
      [inventory.sku]
    );
    for (const row of related.rows) ids.add(row.product_id);
    return [...ids];
  }

  function publishInventoryUpdate(inventory, productIds) {
    if (!realtimePublisher) return;
    try {
      realtimePublisher.publishAdmin("inventory.updated", {
        entityId: inventory.sellableId,
        version: inventory.inventoryVersion,
      });
      for (const productId of productIds) {
        realtimePublisher.publishAdmin("product.updated", {
          entityId: productId,
        });
        realtimePublisher.publishPublic("product.availability_changed", {
          entityId: productId,
        });
      }
    } catch (error) {
      console.error(
        "Failed to publish committed Inventory event:",
        error.message
      );
    }
  }

  function publishThresholdUpdate(sellableId, productId, productVersion) {
    if (!realtimePublisher) return;
    try {
      realtimePublisher.publishAdmin("inventory.updated", {
        entityId: sellableId,
      });
      realtimePublisher.publishAdmin("product.updated", {
        entityId: productId,
        version: productVersion,
      });
    } catch (error) {
      console.error(
        "Failed to publish committed Inventory threshold event:",
        error.message
      );
    }
  }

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
      "product_status<>'archived'",
      "($1='' OR product_name ILIKE '%' || $1 || '%' OR sku ILIKE '%' || $1 || '%' OR sellable_id::text ILIKE '%' || $1 || '%')",
    ];
    if (stockState === "sold_out") where.push("available_quantity<=0");
    else if (stockState === "low_stock")
      // A threshold must exist to count as Low Stock -- no default fills
      // in for a product that was never explicitly given one.
      where.push(
        "available_quantity>0 AND effective_low_stock_threshold IS NOT NULL AND available_quantity<=effective_low_stock_threshold"
      );
    else if (stockState === "in_stock")
      where.push(
        "available_quantity>0 AND (effective_low_stock_threshold IS NULL OR available_quantity>effective_low_stock_threshold)"
      );
    values.push(pageSize, offset);
    const result = await pool.query(
      `WITH sellables AS (
         SELECT variant.id sellable_id,'variant'::text sellable_type,variant.id variant_id,
                variant.product_id,variant.sku,variant.low_stock_threshold,
                variant.low_stock_threshold effective_low_stock_threshold,
                level.on_hand_quantity,level.reserved_quantity,level.available_quantity,
                level.version inventory_version,level.updated_at,variant.version variant_version,
                product.version product_version,product.name product_name,product.status product_status
           FROM inventory_levels level JOIN product_variants variant ON variant.id=level.variant_id
           JOIN catalog_products product ON product.id=variant.product_id
         WHERE variant.is_active AND product.sellable_mode='configurable'
         UNION ALL
         SELECT product.id,'custom_set'::text,NULL::uuid,product.id,product.simple_sku,
                product.simple_low_stock_threshold,product.simple_low_stock_threshold,
                0::integer,0::integer,custom_stock.available_quantity,
                NULL::integer,product.updated_at,NULL::integer,product.version,product.name,product.status
           FROM catalog_products product
           CROSS JOIN LATERAL (
             SELECT COALESCE(min(group_stock.available_quantity),0)::integer available_quantity FROM (
              SELECT group_row.id,max(CASE WHEN registry.product_id IS NOT NULL
               THEN CASE WHEN simple_product.status='active' AND simple_product.sellable_mode='simple' AND simple_product.set_type<>'custom'
                    THEN COALESCE(simple_level.available_quantity,0)/group_row.required_quantity ELSE 0 END
               ELSE CASE WHEN variant.is_active AND variant_product.status='active' AND variant_product.sellable_mode='configurable'
                    THEN COALESCE(variant_level.available_quantity,0)/group_row.required_quantity ELSE 0 END END)::integer available_quantity
               FROM custom_set_component_groups group_row
               LEFT JOIN custom_set_group_choices choice ON choice.group_id=group_row.id
               LEFT JOIN catalog_skus registry ON registry.sku=choice.component_sku
               LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
               LEFT JOIN simple_inventory_levels simple_level ON simple_level.product_id=registry.product_id
               LEFT JOIN product_variants variant ON variant.id=registry.variant_id
               LEFT JOIN catalog_products variant_product ON variant_product.id=variant.product_id
               LEFT JOIN inventory_levels variant_level ON variant_level.variant_id=registry.variant_id
              WHERE group_row.custom_set_product_id=product.id GROUP BY group_row.id
             ) group_stock
           ) custom_stock
          WHERE product.sellable_mode='simple' AND product.set_type='custom'
         UNION ALL
         SELECT product.id,'simple'::text,NULL::uuid,product.id,product.simple_sku,
                product.simple_low_stock_threshold,product.simple_low_stock_threshold,
                level.on_hand_quantity,level.reserved_quantity,level.available_quantity,
                level.version,level.updated_at,NULL::integer,product.version,product.name,product.status
           FROM simple_inventory_levels level JOIN catalog_products product ON product.id=level.product_id
          WHERE product.sellable_mode='simple' AND product.set_type<>'custom'
       )
       SELECT sellables.*,image.id primary_image_id,
              image.alt_text primary_image_alt_text,
              image.version primary_image_version,
              count(*) OVER()::integer total_count
         FROM sellables
         LEFT JOIN LATERAL (
           SELECT id,alt_text,version FROM product_images
            WHERE product_id=sellables.product_id AND archived_at IS NULL AND purged_at IS NULL
            ORDER BY display_order,created_at,id LIMIT 1
         ) image ON true
        WHERE ${where.join(" AND ")}
        ORDER BY lower(product_name),sku,sellable_id
        LIMIT $2 OFFSET $3`,
      values
    );
    let total = Number(result.rows[0]?.total_count ?? 0);
    if (result.rowCount === 0 && page > 1) {
      const count = await pool.query(
        `WITH sellables AS (
           SELECT variant.id sellable_id,variant.sku,level.available_quantity,
                  variant.low_stock_threshold effective_low_stock_threshold,
                  product.name product_name,product.status product_status
             FROM inventory_levels level JOIN product_variants variant ON variant.id=level.variant_id
             JOIN catalog_products product ON product.id=variant.product_id
           WHERE variant.is_active AND product.sellable_mode='configurable'
           UNION ALL
           SELECT product.id,product.simple_sku,custom_stock.available_quantity,
                  product.simple_low_stock_threshold,product.name,product.status
             FROM catalog_products product
             CROSS JOIN LATERAL (
               SELECT COALESCE(min(group_stock.available_quantity),0)::integer available_quantity FROM (
                SELECT group_row.id,max(CASE WHEN registry.product_id IS NOT NULL
                 THEN CASE WHEN simple_product.status='active' AND simple_product.sellable_mode='simple' AND simple_product.set_type<>'custom'
                      THEN COALESCE(simple_level.available_quantity,0)/group_row.required_quantity ELSE 0 END
                 ELSE CASE WHEN variant.is_active AND variant_product.status='active' AND variant_product.sellable_mode='configurable'
                      THEN COALESCE(variant_level.available_quantity,0)/group_row.required_quantity ELSE 0 END END)::integer available_quantity
                 FROM custom_set_component_groups group_row
                 LEFT JOIN custom_set_group_choices choice ON choice.group_id=group_row.id
                 LEFT JOIN catalog_skus registry ON registry.sku=choice.component_sku
                 LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
                 LEFT JOIN simple_inventory_levels simple_level ON simple_level.product_id=registry.product_id
                 LEFT JOIN product_variants variant ON variant.id=registry.variant_id
                 LEFT JOIN catalog_products variant_product ON variant_product.id=variant.product_id
                 LEFT JOIN inventory_levels variant_level ON variant_level.variant_id=registry.variant_id
                WHERE group_row.custom_set_product_id=product.id GROUP BY group_row.id
               ) group_stock
             ) custom_stock
            WHERE product.sellable_mode='simple' AND product.set_type='custom'
           UNION ALL
           SELECT product.id,product.simple_sku,level.available_quantity,
                  product.simple_low_stock_threshold,product.name,product.status
             FROM simple_inventory_levels level JOIN catalog_products product ON product.id=level.product_id
            WHERE product.sellable_mode='simple' AND product.set_type<>'custom'
         ) SELECT count(*)::integer total FROM sellables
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

  async function listHistory(sellableId, filters = {}) {
    validateUuid(sellableId, "Sellable item");
    const pageSize = pageValue(filters.pageSize, 50, 100);
    const cursor = decodeCursor(filters.cursor);
    const existence = await pool.query(
      `SELECT 'simple' kind FROM catalog_products WHERE id=$1 AND sellable_mode='simple'
       UNION ALL SELECT 'variant' kind FROM product_variants WHERE id=$1
       UNION ALL SELECT sellable_kind_snapshot kind FROM inventory_history
        WHERE variant_id_snapshot=$1 OR (sellable_kind_snapshot='simple' AND product_id_snapshot=$1)
       LIMIT 1`,
      [sellableId]
    );
    if (!existence.rowCount)
      throw new AppError(404, "Inventory not found", "INVENTORY_NOT_FOUND");
    const kind = existence.rows[0].kind,
      values = [sellableId];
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
        WHERE ${kind === "simple" ? "history.sellable_kind_snapshot='simple' AND history.product_id_snapshot=$1" : "history.sellable_kind_snapshot='variant' AND history.variant_id_snapshot=$1"} ${cursorClause}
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

  async function adjustInventory(sellableId, input, actorUserId) {
    validateUuid(sellableId, "Sellable item");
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
          (row.variant_id ?? row.product_id) !== sellableId ||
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
        const inventory = await loadInventoryItem(client, sellableId);
        await client.query("COMMIT");
        return {
          replayed: true,
          historyId: row.id,
          quantityAfter: row.on_hand_after,
          availableQuantity: row.available_after,
          inventory,
        };
      }

      let identity = await client.query(
        "SELECT product_id FROM product_variants WHERE id=$1",
        [sellableId]
      );
      if (identity.rowCount)
        identity = {
          rows: [{ ...identity.rows[0], kind: "variant" }],
          rowCount: 1,
        };
      else {
        const simpleIdentity = await client.query(
          "SELECT id product_id,set_type FROM catalog_products WHERE id=$1 AND sellable_mode='simple'",
          [sellableId]
        );
        identity = {
          rows: simpleIdentity.rows.map((row) => ({ ...row, kind: "simple" })),
          rowCount: simpleIdentity.rowCount,
        };
      }
      if (!identity.rowCount)
        throw new AppError(
          404,
          "Sellable item not found",
          "INVENTORY_NOT_FOUND"
        );
      const { product_id: productId, kind } = identity.rows[0];
      if (identity.rows[0].set_type === "custom")
        throw new AppError(
          409,
          "Custom Set inventory is derived from its component SKUs and cannot be adjusted directly.",
          "CUSTOM_SET_DERIVED_INVENTORY"
        );
      const product = await client.query(
        "SELECT status FROM catalog_products WHERE id=$1 FOR UPDATE",
        [productId]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "INVENTORY_NOT_FOUND");
      if (kind === "variant") {
        const variant = await client.query(
          `SELECT is_active FROM product_variants WHERE id=$1 AND product_id=$2 FOR UPDATE`,
          [sellableId, productId]
        );
        if (!variant.rowCount || !variant.rows[0].is_active)
          throw new AppError(
            409,
            "Archived variants cannot be adjusted",
            "VARIANT_ARCHIVED"
          );
      }
      if (product.rows[0].status === "archived")
        throw new AppError(
          409,
          "Inventory for Archived products cannot be adjusted",
          "PRODUCT_ARCHIVED"
        );

      const level = await client.query(
        kind === "simple"
          ? "SELECT * FROM simple_inventory_levels WHERE product_id=$1 FOR UPDATE"
          : "SELECT * FROM inventory_levels WHERE variant_id=$1 FOR UPDATE",
        [sellableId]
      );
      if (!level.rowCount)
        throw new AppError(404, "Inventory not found", "INVENTORY_NOT_FOUND");
      const before = level.rows[0];
      if (value.version !== undefined && before.version !== value.version)
        throw new AppError(
          409,
          "Inventory changed concurrently. Reload and try again.",
          "INVENTORY_VERSION_CONFLICT"
        );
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
          (id,request_id,${kind === "simple" ? "product_id" : "variant_id"},on_hand_before,on_hand_change,on_hand_after,
           reserved_before,reserved_change,reserved_after,available_before,available_after,
           source,reason,note,source_reference_type,source_reference_id,actor_user_id)
         VALUES ($1,$2::uuid,$3,$4,$5,$6,$7,0,$7,$8,$9,
                 'manual_adjustment',$10,$11,'inventory_adjustment',$2::uuid::text,$12)`,
        [
          historyId,
          value.requestId,
          sellableId,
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
        `UPDATE ${kind === "simple" ? "simple_inventory_levels" : "inventory_levels"}
            SET on_hand_quantity=$2,last_history_id=$3,version=version+1,
                updated_at=now(),updated_by_user_id=$4
          WHERE ${kind === "simple" ? "product_id" : "variant_id"}=$1
          RETURNING *`,
        [sellableId, after, historyId, actorUserId]
      );
      await recordAudit(client, {
        actorUserId,
        action: "inventory.adjusted",
        targetType: kind === "simple" ? "catalog_product" : "product_variant",
        targetId: sellableId,
        metadata: {
          historyId,
          requestId: value.requestId,
          quantityChange: value.quantityChange,
          reason: value.reason,
        },
      });
      const inventory = await loadInventoryItem(client, sellableId);
      const changedProductIds = await affectedProductIds(client, inventory);
      await client.query("COMMIT");
      publishInventoryUpdate(inventory, changedProductIds);
      return {
        replayed: false,
        historyId,
        quantityAfter: updated.rows[0].on_hand_quantity,
        availableQuantity: updated.rows[0].available_quantity,
        inventory,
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
      let identity = await client.query(
        "SELECT product_id FROM product_variants WHERE id=$1",
        [variantId]
      );
      if (identity.rowCount)
        identity = {
          rows: [{ ...identity.rows[0], kind: "variant" }],
          rowCount: 1,
        };
      else {
        const simpleIdentity = await client.query(
          "SELECT id product_id FROM catalog_products WHERE id=$1 AND sellable_mode='simple'",
          [variantId]
        );
        identity = {
          rows: simpleIdentity.rows.map((row) => ({ ...row, kind: "simple" })),
          rowCount: simpleIdentity.rowCount,
        };
      }
      if (!identity.rowCount)
        throw new AppError(404, "Variant not found", "INVENTORY_NOT_FOUND");
      const product = await client.query(
        "SELECT id,status,version FROM catalog_products WHERE id=$1 FOR UPDATE",
        [identity.rows[0].product_id]
      );
      if (!product.rowCount)
        throw new AppError(404, "Product not found", "INVENTORY_NOT_FOUND");
      if (identity.rows[0].kind === "simple") {
        const productRow = product.rows[0];
        if (
          productRow.version !== value.productVersion ||
          productRow.version !== value.version
        )
          throw new AppError(
            409,
            "This product was changed by another user. Reload and try again.",
            "PRODUCT_VERSION_CONFLICT"
          );
        if (productRow.status === "archived")
          throw new AppError(
            409,
            "Low-stock thresholds for Archived products cannot be changed",
            "PRODUCT_ARCHIVED"
          );
        const level = await client.query(
          "SELECT * FROM simple_inventory_levels WHERE product_id=$1 FOR UPDATE",
          [variantId]
        );
        if (!level.rowCount)
          throw new AppError(404, "Inventory not found", "INVENTORY_NOT_FOUND");
        const current = await client.query(
          "SELECT simple_low_stock_threshold FROM catalog_products WHERE id=$1",
          [variantId]
        );
        const changed =
          current.rows[0].simple_low_stock_threshold !==
          value.lowStockThreshold;
        let version = productRow.version;
        if (changed) {
          const updated = await client.query(
            `UPDATE catalog_products SET simple_low_stock_threshold=$2,version=version+1,updated_at=now(),updated_by_user_id=$3 WHERE id=$1 AND version=$4 RETURNING version`,
            [
              variantId,
              value.lowStockThreshold,
              actorUserId,
              productRow.version,
            ]
          );
          version = updated.rows[0].version;
          await recordAudit(client, {
            actorUserId,
            action: "inventory.low_stock_threshold_updated",
            targetType: "catalog_product",
            targetId: variantId,
            metadata: {
              previousLowStockThreshold:
                current.rows[0].simple_low_stock_threshold,
              newLowStockThreshold: value.lowStockThreshold,
            },
          });
        }
        const available = Number(level.rows[0].available_quantity),
          effective = numberOrNull(value.lowStockThreshold),
          lowStock = isLowStock(available, effective);
        const response = {
          sellableId: variantId,
          sellableType: "simple",
          variantId: null,
          productId: variantId,
          lowStockThreshold: value.lowStockThreshold,
          effectiveLowStockThreshold: effective,
          changed,
          version,
          productVersion: version,
          onHandQuantity: Number(level.rows[0].on_hand_quantity),
          reservedQuantity: Number(level.rows[0].reserved_quantity),
          availableQuantity: available,
          stockState: available === 0 ? "sold_out" : lowStock ? "low_stock" : "in_stock",
          isLowStock: lowStock,
        };
        await client.query("COMMIT");
        if (changed) publishThresholdUpdate(variantId, variantId, version);
        return response;
      }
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
      const previousEffective = numberOrNull(variantRow.low_stock_threshold);
      const nextEffective = numberOrNull(value.lowStockThreshold);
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
      const response = thresholdResult({
        product: { ...productRow, version: updatedProduct.rows[0].version },
        variant: updatedVariant.rows[0],
        level: level.rows[0],
        changed: true,
      });
      await client.query("COMMIT");
      publishThresholdUpdate(
        variantId,
        productRow.id,
        updatedProduct.rows[0].version
      );
      return response;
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
