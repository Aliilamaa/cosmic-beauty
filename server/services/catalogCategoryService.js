import { createId } from "../utils/authTokens.js";
import { AppError } from "../utils/appError.js";
import {
  validateCategory,
  validateUuid,
  validateVersion,
} from "../utils/catalogValidation.js";
import { recordAudit } from "./auditService.js";

const CATEGORY_LOCK_ID = 2026082300;

function publicCategory(row) {
  return {
    id: row.id,
    name: row.name,
    parentId: row.parent_id,
    displayOrder: row.display_order,
    isActive: row.is_active,
    version: row.version,
    draftProductCount:
      row.draft_product_count === undefined
        ? undefined
        : Number(row.draft_product_count ?? 0),
    activeProductCount:
      row.active_product_count === undefined
        ? undefined
        : Number(row.active_product_count ?? 0),
    archivedProductCount:
      row.archived_product_count === undefined
        ? undefined
        : Number(row.archived_product_count ?? 0),
    archivedAt: row.archived_at,
    updatedAt: row.updated_at,
    image: row.image_id ? { id: row.image_id } : null,
  };
}

function translate(error) {
  if (error instanceof AppError) throw error;
  if (["40P01", "40001"].includes(error.code))
    throw new AppError(
      409,
      "Categories changed concurrently. Reload and try again.",
      "CATEGORY_CONCURRENCY_CONFLICT"
    );
  if (error.code === "23505")
    throw new AppError(
      409,
      "That category name is already in use at this level",
      "CATEGORY_CONFLICT"
    );
  if (error.code === "23514")
    throw new AppError(
      409,
      "The category change conflicts with its hierarchy or Active products",
      "CATEGORY_INTEGRITY_CONFLICT"
    );
  if (error.code === "23503") {
    if (error.constraint?.includes("parent_id"))
      throw new AppError(
        409,
        "This Category can’t be deleted because it contains subcategories. Move or delete those subcategories first.",
        "CATEGORY_DELETE_HAS_CHILDREN"
      );
    if (error.constraint?.includes("category_id"))
      throw new AppError(
        409,
        "This Category can’t be deleted because products are assigned to it. Reassign or unassign those products first.",
        "CATEGORY_DELETE_HAS_PRODUCTS"
      );
    throw new AppError(
      409,
      "The selected parent category is unavailable",
      "CATEGORY_PARENT_CONFLICT"
    );
  }
  throw error;
}

function versionConflict() {
  return new AppError(
    409,
    "This category was changed by another user. Reload and try again.",
    "CATEGORY_VERSION_CONFLICT"
  );
}

/**
 * Rejects a move that would place a category inside its own subtree. Mirrors
 * the database trigger so the API answers with a readable conflict; the trigger
 * remains the authoritative guarantee and is never relaxed because this exists.
 */
async function assertMovable(client, id, parentId) {
  if (id === parentId)
    throw new AppError(
      409,
      "A category cannot be its own parent",
      "CATEGORY_CYCLE"
    );
  const descendant = await client.query(
    `WITH RECURSIVE subtree AS (
       SELECT id FROM catalog_categories WHERE id=$1
       UNION
       SELECT child.id FROM catalog_categories child
         JOIN subtree ON child.parent_id=subtree.id
     )
     SELECT 1 FROM subtree WHERE id=$2`,
    [id, parentId]
  );
  if (descendant.rowCount)
    throw new AppError(
      409,
      "A category cannot move beneath its own subcategory",
      "CATEGORY_CYCLE"
    );
}

export function createCatalogCategoryService({ pool, categoryImages = null }) {
  async function listCategories() {
    const result = await pool.query(`
      SELECT category.*,
        counts.draft_product_count,
        counts.active_product_count,
        counts.archived_product_count
      FROM catalog_categories category
      LEFT JOIN LATERAL (
        -- A category's counts cover its entire subtree at any depth, so the
        -- Admin figure agrees with what Shop filtering returns for the same
        -- category. A plain UNION -- never the ALL variant -- keeps the walk
        -- terminating even on corrupt data, without a depth cap that could
        -- silently truncate a real tree.
        WITH RECURSIVE subtree AS (
          SELECT category.id
          UNION
          SELECT child.id FROM catalog_categories child
            JOIN subtree ON child.parent_id = subtree.id
        )
        SELECT
          count(*) FILTER (WHERE product.status = 'draft')::integer AS draft_product_count,
          count(*) FILTER (WHERE product.status = 'active')::integer AS active_product_count,
          count(*) FILTER (WHERE product.status = 'archived')::integer AS archived_product_count
        FROM catalog_products product
        JOIN subtree ON subtree.id = product.category_id
      ) counts ON true
      ORDER BY category.parent_id NULLS FIRST, category.display_order, category.normalized_name
    `);
    return result.rows.map(publicCategory);
  }

  async function createCategory(input, actorUserId) {
    const value = validateCategory(input);
    const id = createId();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1)", [
        CATEGORY_LOCK_ID,
      ]);
      const result = await client.query(
        `INSERT INTO catalog_categories
          (id,name,parent_id,display_order,created_by_user_id,updated_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$5)
         RETURNING *`,
        [id, value.name, value.parentId, value.displayOrder, actorUserId]
      );
      await recordAudit(client, {
        actorUserId,
        action: "catalog.category.created",
        targetType: "catalog_category",
        targetId: id,
      });
      await client.query("COMMIT");
      return publicCategory(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function updateCategory(id, input, actorUserId) {
    validateUuid(id, "Category");
    const value = validateCategory(input);
    validateVersion(value.version);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1)", [
        CATEGORY_LOCK_ID,
      ]);
      // Readable conflict for the ordinary API caller. The database trigger is
      // still the authority -- this runs inside the same advisory lock and only
      // exists so a move under a descendant does not surface as a raw
      // constraint failure.
      if (value.parentId) await assertMovable(client, id, value.parentId);
      const result = await client.query(
        `UPDATE catalog_categories
            SET name=$2,parent_id=$3,display_order=$4,version=version+1,
                updated_at=now(),updated_by_user_id=$5
          WHERE id=$1 AND version=$6
          RETURNING *`,
        [
          id,
          value.name,
          value.parentId,
          value.displayOrder,
          actorUserId,
          value.version,
        ]
      );
      if (!result.rowCount) {
        const exists = await client.query(
          "SELECT 1 FROM catalog_categories WHERE id=$1",
          [id]
        );
        if (!exists.rowCount)
          throw new AppError(404, "Category not found", "CATEGORY_NOT_FOUND");
        throw versionConflict();
      }
      await recordAudit(client, {
        actorUserId,
        action: "catalog.category.updated",
        targetType: "catalog_category",
        targetId: id,
      });
      await client.query("COMMIT");
      return publicCategory(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function reorderCategories(input, actorUserId) {
    const parentId = input?.parentId
      ? validateUuid(input.parentId, "Parent category")
      : null;
    if (!Array.isArray(input?.categories) || input.categories.length === 0)
      throw new AppError(
        422,
        "Provide the complete category order",
        "CATALOG_VALIDATION_ERROR"
      );
    const order = input.categories.map((item) => ({
      id: validateUuid(item?.id, "Category"),
      version: validateVersion(item?.version),
    }));
    if (new Set(order.map(({ id }) => id)).size !== order.length)
      throw new AppError(
        422,
        "Category order contains duplicate identifiers",
        "CATALOG_VALIDATION_ERROR"
      );

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1)", [
        CATEGORY_LOCK_ID,
      ]);
      const siblings = await client.query(
        `SELECT id,version FROM catalog_categories
          WHERE parent_id IS NOT DISTINCT FROM $1::uuid
          ORDER BY id FOR UPDATE`,
        [parentId]
      );
      const versions = new Map(
        siblings.rows.map((row) => [row.id, row.version])
      );
      if (
        siblings.rowCount !== order.length ||
        order.some(({ id }) => !versions.has(id))
      )
        throw new AppError(
          409,
          "The category list changed. Reload before reordering.",
          "CATEGORY_VERSION_CONFLICT"
        );
      if (order.some(({ id, version }) => versions.get(id) !== version))
        throw versionConflict();
      for (const [displayOrder, item] of order.entries()) {
        const updated = await client.query(
          `UPDATE catalog_categories
              SET display_order=$2,version=version+1,updated_at=now(),
                  updated_by_user_id=$3
            WHERE id=$1 AND version=$4`,
          [item.id, displayOrder, actorUserId, item.version]
        );
        if (!updated.rowCount) throw versionConflict();
      }
      await recordAudit(client, {
        actorUserId,
        action: "catalog.category.reordered",
        targetType: "catalog_category_order",
        targetId: parentId,
        metadata: { orderedCategoryIds: order.map(({ id }) => id) },
      });
      await client.query("COMMIT");
      return { orderedCategoryIds: order.map(({ id }) => id) };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function setCategoryActive(id, active, { version } = {}, actorUserId) {
    validateUuid(id, "Category");
    validateVersion(version);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1)", [
        CATEGORY_LOCK_ID,
      ]);
      const locked = await client.query(
        "SELECT id,version FROM catalog_categories WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!locked.rowCount)
        throw new AppError(404, "Category not found", "CATEGORY_NOT_FOUND");
      if (locked.rows[0].version !== version) throw versionConflict();
      if (!active) {
        const dependencies = await client.query(
          `SELECT
             EXISTS(SELECT 1 FROM catalog_products WHERE category_id=$1 AND status='active') products,
             EXISTS(SELECT 1 FROM catalog_categories WHERE parent_id=$1 AND is_active) children`,
          [id]
        );
        if (dependencies.rows[0].products || dependencies.rows[0].children)
          throw new AppError(
            409,
            "Archive Active products and active subcategories first",
            "CATEGORY_HAS_DEPENDENCIES"
          );
      }
      const result = await client.query(
        `UPDATE catalog_categories
            SET is_active=$2,
                archived_at=CASE WHEN $2 THEN NULL ELSE now() END,
                archived_by_user_id=CASE WHEN $2 THEN NULL::uuid ELSE $3::uuid END,
                version=version+1,updated_at=now(),updated_by_user_id=$3
          WHERE id=$1 AND version=$4
          RETURNING *`,
        [id, active, actorUserId, version]
      );
      if (!result.rowCount) throw versionConflict();
      await recordAudit(client, {
        actorUserId,
        action: active
          ? "catalog.category.reactivated"
          : "catalog.category.archived",
        targetType: "catalog_category",
        targetId: id,
      });
      await client.query("COMMIT");
      return publicCategory(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function deleteCategory(id, { version } = {}, actorUserId) {
    validateUuid(id, "Category");
    validateVersion(version);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1)", [
        CATEGORY_LOCK_ID,
      ]);
      const locked = await client.query(
        "SELECT id,name,version,is_active FROM catalog_categories WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!locked.rowCount)
        throw new AppError(404, "Category not found", "CATEGORY_NOT_FOUND");
      const category = locked.rows[0];
      if (category.version !== version) throw versionConflict();
      if (category.is_active)
        throw new AppError(
          409,
          "Archive this Category before permanently deleting it.",
          "CATEGORY_DELETE_REQUIRES_ARCHIVE"
        );
      const products = await client.query(
        "SELECT EXISTS(SELECT 1 FROM catalog_products WHERE category_id=$1) value",
        [id]
      );
      if (products.rows[0].value)
        throw new AppError(
          409,
          "This Category can’t be deleted because products are assigned to it. Reassign or unassign those products first.",
          "CATEGORY_DELETE_HAS_PRODUCTS"
        );
      const children = await client.query(
        "SELECT EXISTS(SELECT 1 FROM catalog_categories WHERE parent_id=$1) value",
        [id]
      );
      if (children.rows[0].value)
        throw new AppError(
          409,
          "This Category can’t be deleted because it contains subcategories. Move or delete those subcategories first.",
          "CATEGORY_DELETE_HAS_CHILDREN"
        );
      const obsoleteImageKeys = categoryImages
        ? await categoryImages.releaseForCategoryDelete(client, id)
        : [];
      const removed = await client.query(
        "DELETE FROM catalog_categories WHERE id=$1 AND version=$2",
        [id, version]
      );
      if (!removed.rowCount) throw versionConflict();
      await recordAudit(client, {
        actorUserId,
        action: "catalog.category.deleted",
        targetType: "catalog_category",
        targetId: id,
        metadata: { name: category.name },
      });
      await client.query("COMMIT");
      if (obsoleteImageKeys.length)
        await categoryImages.cleanupNow(obsoleteImageKeys);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  return {
    listCategories,
    createCategory,
    updateCategory,
    reorderCategories,
    setCategoryActive,
    deleteCategory,
  };
}
