import { createId } from "../utils/authTokens.js";
import { AppError } from "../utils/appError.js";
import {
  validateBrand,
  validateUuid,
  validateVersion,
} from "../utils/catalogValidation.js";
import { recordAudit } from "./auditService.js";
import { publicBrandSlugs } from "../utils/storefrontProjections.js";

function publicBrand(row) {
  return {
    id: row.id,
    name: row.name,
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
  };
}

function translate(error) {
  if (error instanceof AppError) throw error;
  if (error.code === "23505")
    throw new AppError(
      409,
      "That brand name is already in use",
      "BRAND_CONFLICT"
    );
  if (error.code === "23514")
    throw new AppError(
      409,
      "A brand with Active products cannot be archived",
      "BRAND_INTEGRITY_CONFLICT"
    );
  if (error.code === "23503")
    throw new AppError(
      409,
      "This Brand can’t be deleted because products are assigned to it. Reassign or unassign those products first.",
      "BRAND_DELETE_HAS_PRODUCTS"
    );
  throw error;
}

function versionConflict() {
  return new AppError(
    409,
    "This brand was changed by another user. Reload and try again.",
    "BRAND_VERSION_CONFLICT"
  );
}

export function createCatalogBrandService({ pool }) {
  async function listBrands(filters = {}) {
    const search =
      typeof filters === "string"
        ? filters.trim()
        : String(filters.search ?? "").trim();
    const result = await pool.query(
      `SELECT brand.*,
         count(product.id) FILTER (WHERE product.status='draft')::integer draft_product_count,
         count(product.id) FILTER (WHERE product.status='active')::integer active_product_count,
         count(product.id) FILTER (WHERE product.status='archived')::integer archived_product_count
       FROM catalog_brands brand
       LEFT JOIN catalog_products product ON product.brand_id=brand.id
       WHERE ($1='' OR brand.name ILIKE '%' || $1 || '%')
       GROUP BY brand.id
       ORDER BY brand.normalized_name`,
      [search]
    );
    /* Slugs are derived over the whole set, the same way the storefront
       derives them, so Admin and Shop agree on the key the committed logo
       pack is filed under. No column, no migration -- this is the existing
       projection helper, reused. */
    const slugs = publicBrandSlugs(result.rows);
    return result.rows.map((row) => ({
      ...publicBrand(row),
      slug: slugs.get(row.id),
    }));
  }

  async function createBrand(input, actorUserId) {
    const value = validateBrand(input);
    const id = createId();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `INSERT INTO catalog_brands
          (id,name,created_by_user_id,updated_by_user_id)
         VALUES ($1,$2,$3,$3)
         RETURNING *`,
        [id, value.name, actorUserId]
      );
      await recordAudit(client, {
        actorUserId,
        action: "catalog.brand.created",
        targetType: "catalog_brand",
        targetId: id,
      });
      await client.query("COMMIT");
      return publicBrand(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function updateBrand(id, input, actorUserId) {
    validateUuid(id, "Brand");
    const value = validateBrand(input);
    validateVersion(value.version);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `UPDATE catalog_brands
            SET name=$2,version=version+1,updated_at=now(),updated_by_user_id=$3
          WHERE id=$1 AND version=$4
          RETURNING *`,
        [id, value.name, actorUserId, value.version]
      );
      if (!result.rowCount) {
        const exists = await client.query(
          "SELECT 1 FROM catalog_brands WHERE id=$1",
          [id]
        );
        if (!exists.rowCount)
          throw new AppError(404, "Brand not found", "BRAND_NOT_FOUND");
        throw versionConflict();
      }
      await recordAudit(client, {
        actorUserId,
        action: "catalog.brand.updated",
        targetType: "catalog_brand",
        targetId: id,
      });
      await client.query("COMMIT");
      return publicBrand(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function setBrandActive(id, active, { version } = {}, actorUserId) {
    validateUuid(id, "Brand");
    validateVersion(version);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query(
        "SELECT id,version FROM catalog_brands WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!locked.rowCount)
        throw new AppError(404, "Brand not found", "BRAND_NOT_FOUND");
      if (locked.rows[0].version !== version) throw versionConflict();
      if (!active) {
        const dependencies = await client.query(
          "SELECT EXISTS(SELECT 1 FROM catalog_products WHERE brand_id=$1 AND status='active') value",
          [id]
        );
        if (dependencies.rows[0].value)
          throw new AppError(
            409,
            "Archive Active products first",
            "BRAND_HAS_DEPENDENCIES"
          );
      }
      const result = await client.query(
        `UPDATE catalog_brands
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
        action: active ? "catalog.brand.reactivated" : "catalog.brand.archived",
        targetType: "catalog_brand",
        targetId: id,
      });
      await client.query("COMMIT");
      return publicBrand(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  async function deleteBrand(id, { version } = {}, actorUserId) {
    validateUuid(id, "Brand");
    validateVersion(version);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query(
        "SELECT id,name,version,is_active FROM catalog_brands WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!locked.rowCount)
        throw new AppError(404, "Brand not found", "BRAND_NOT_FOUND");
      const brand = locked.rows[0];
      if (brand.version !== version) throw versionConflict();
      /* An active Brand can now be deleted in one step.
         `BRAND_DELETE_REQUIRES_ARCHIVE` used to stand here and force an
         archive first, which protected nothing on its own -- the guard that
         actually prevents data loss is the product-dependency check below,
         and it is unchanged, as are the version check and the audit row.
         Deleting is still admin-only and still confirmed in the UI. */
      const dependency = await client.query(
        "SELECT EXISTS(SELECT 1 FROM catalog_products WHERE brand_id=$1) value",
        [id]
      );
      if (dependency.rows[0].value)
        throw new AppError(
          409,
          "This Brand can’t be deleted because products are assigned to it. Reassign or unassign those products first.",
          "BRAND_DELETE_HAS_PRODUCTS"
        );
      const removed = await client.query(
        "DELETE FROM catalog_brands WHERE id=$1 AND version=$2",
        [id, version]
      );
      if (!removed.rowCount) throw versionConflict();
      await recordAudit(client, {
        actorUserId,
        action: "catalog.brand.deleted",
        targetType: "catalog_brand",
        targetId: id,
        metadata: { name: brand.name },
      });
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  return { listBrands, createBrand, updateBrand, setBrandActive, deleteBrand };
}
