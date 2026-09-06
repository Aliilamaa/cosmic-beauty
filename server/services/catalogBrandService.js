import { createId } from "../utils/authTokens.js";
import { AppError } from "../utils/appError.js";
import {
  validateBrand,
  validateUuid,
  validateVersion,
} from "../utils/catalogValidation.js";
import { recordAudit } from "./auditService.js";
import {
  BRAND_LOGO_COLUMNS,
  BRAND_LOGO_JOIN,
  hydrateBrand,
  publicBrand,
} from "./catalogBrandProjection.js";
import { publicBrandSlugs } from "../utils/storefrontProjections.js";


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

/* `brandImages` is optional so the service still constructs without an image
   storage adapter -- the same degradation the content services already
   allow. Without it a Brand carrying a logo cannot be deleted, because the
   ON DELETE RESTRICT foreign key will refuse; that is the correct failure,
   and it cannot happen in a deployment that has image storage configured. */
export function createCatalogBrandService({ pool, brandImages = null }) {
  async function listBrands(filters = {}) {
    const search =
      typeof filters === "string"
        ? filters.trim()
        : String(filters.search ?? "").trim();
    const result = await pool.query(
      `SELECT brand.*, ${BRAND_LOGO_COLUMNS},
         count(product.id) FILTER (WHERE product.status='draft')::integer draft_product_count,
         count(product.id) FILTER (WHERE product.status='active')::integer active_product_count,
         count(product.id) FILTER (WHERE product.status='archived')::integer archived_product_count
       FROM catalog_brands brand
       ${BRAND_LOGO_JOIN}
       LEFT JOIN catalog_products product ON product.brand_id=brand.id
       WHERE ($1='' OR brand.name ILIKE '%' || $1 || '%')
       GROUP BY brand.id, logo.id, logo.alt_text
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
         RETURNING id`,
        [id, value.name, actorUserId]
      );
      await recordAudit(client, {
        actorUserId,
        action: "catalog.brand.created",
        targetType: "catalog_brand",
        targetId: id,
      });
      /* Re-read through the shared logo-aware query rather than mapping the
         INSERT's own row: RETURNING cannot join, so it could never carry the
         logo. Same client, so this sees the uncommitted insert. */
      const brand = await hydrateBrand(client, result.rows[0].id);
      await client.query("COMMIT");
      return brand;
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
          RETURNING id`,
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
      const brand = await hydrateBrand(client, id);
      await client.query("COMMIT");
      return brand;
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
          RETURNING id`,
        [id, active, actorUserId, version]
      );
      if (!result.rowCount) throw versionConflict();
      await recordAudit(client, {
        actorUserId,
        action: active ? "catalog.brand.reactivated" : "catalog.brand.archived",
        targetType: "catalog_brand",
        targetId: id,
      });
      /* Archive and reactivate never touch logo_image_id: the logo is
         retained across the whole lifecycle and comes back intact. */
      const brand = await hydrateBrand(client, id);
      await client.query("COMMIT");
      return brand;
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
      /* catalog_brands.logo_image_id is ON DELETE RESTRICT, so the logo has
         to be detached before the row goes -- otherwise this DELETE fails
         with a foreign-key violation that reads as an unrelated bug. Done on
         this client, inside this transaction: detaching separately would
         destroy the logo even if the delete below then failed. The files are
         unlinked only after COMMIT. */
      const obsoleteLogoKeys = brandImages
        ? await brandImages.releaseForBrandDelete(client, id)
        : [];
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
      if (obsoleteLogoKeys.length) await brandImages.cleanupNow(obsoleteLogoKeys);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      translate(error);
    } finally {
      client.release();
    }
  }

  return { listBrands, createBrand, updateBrand, setBrandActive, deleteBrand };
}
