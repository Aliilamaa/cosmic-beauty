import { createId } from "../utils/authTokens.js";
import { AppError } from "../utils/appError.js";
import {
  processCategoryImage,
} from "../utils/imageProcessing.js";
import { validateCategoryImageFields } from "../utils/catalogValidation.js";
import { recordAudit } from "./auditService.js";
import {
  assertImageStorageAdapter,
  createStorageKey,
} from "./imageStorageAdapter.js";

const conflict = () =>
  new AppError(409, "This category was changed by another user. Reload and try again.", "CATEGORY_VERSION_CONFLICT");
const categoryNotFound = () =>
  new AppError(404, "Category not found", "CATEGORY_NOT_FOUND");
const imageNotFound = () =>
  new AppError(404, "Category image not found", "CATEGORY_IMAGE_NOT_FOUND");

async function queueKeys(queryable, keys, delayed = false) {
  for (const key of keys.filter(Boolean)) {
    await queryable.query(
      `INSERT INTO category_image_cleanup_queue(storage_key,next_attempt_at)
       VALUES($1,now()+$2::interval)
       ON CONFLICT(storage_key) DO UPDATE SET next_attempt_at=EXCLUDED.next_attempt_at`,
      [key, delayed ? "1 hour" : "0 seconds"]
    );
  }
}

const publicCategory = (row) => ({
  id: row.id,
  name: row.name,
  parentId: row.parent_id,
  displayOrder: row.display_order,
  isActive: row.is_active,
  version: row.version,
  archivedAt: row.archived_at,
  updatedAt: row.updated_at,
  image: row.image_id ? { id: row.image_id } : null,
});

export function createCategoryImageService({ pool, imageStorage }) {
  assertImageStorageAdapter(imageStorage);

  /* Compensation must never assume a transaction failed just because its
     result was lost: a COMMIT whose acknowledgement never arrived still
     committed. So every physical delete is preceded by a look at durable
     state, and a key that a committed row still names is left alone. Matching
     one column protects both of that row's keys, so a pair is never half
     destroyed. */
  async function disposableKeys(keys) {
    const result = await pool.query(
      `SELECT main_storage_key,thumbnail_storage_key FROM category_images
       WHERE main_storage_key=ANY($1::text[])
          OR thumbnail_storage_key=ANY($1::text[])`,
      [keys]
    );
    const attached = new Set(
      result.rows.flatMap((row) => [
        row.main_storage_key,
        row.thumbnail_storage_key,
      ])
    );
    return keys.filter((key) => !attached.has(key));
  }

  async function cleanupNow(keys) {
    if (!keys?.length) return;
    let disposable;
    try {
      disposable = await disposableKeys(keys);
    } catch {
      /* Unprovable is not the same as unreferenced. Delete nothing and leave
         the queue owning the keys, so the sweeper reconciles them later. */
      return;
    }
    if (!disposable.length) return;
    const outcomes = await Promise.allSettled(
      disposable.map((key) => imageStorage.delete(key))
    );
    const succeeded = outcomes.every(
      (outcome) => outcome.status === "fulfilled"
    );
    await pool
      .query(
        succeeded
          ? "DELETE FROM category_image_cleanup_queue WHERE storage_key=ANY($1::text[])"
          : `UPDATE category_image_cleanup_queue SET attempt_count=attempt_count+1,
               next_attempt_at=now()+interval '15 minutes' WHERE storage_key=ANY($1::text[])`,
        [disposable]
      )
      .catch(() => {});
  }

  async function removeUnreferencedImage(client, imageId) {
    if (!imageId) return [];
    const image = await client.query(
      `SELECT main_storage_key,thumbnail_storage_key FROM category_images
       WHERE id=$1 AND NOT EXISTS(
         SELECT 1 FROM catalog_categories WHERE image_id=$1
       ) FOR UPDATE`,
      [imageId]
    );
    if (!image.rowCount) return [];
    const keys = [image.rows[0].main_storage_key, image.rows[0].thumbnail_storage_key];
    await queueKeys(client, keys);
    await client.query("DELETE FROM category_images WHERE id=$1", [imageId]);
    return keys;
  }

  async function replace(categoryId, file, fields, actorUserId) {
    const version = validateCategoryImageFields(fields);
    if (!file?.path)
      throw new AppError(422, "Choose an image to upload", "CATEGORY_IMAGE_REQUIRED");
    const rendition = await processCategoryImage(file.path, {
      declaredMimeType: file.mimetype,
    });
    const imageId = createId();
    const keys = [createStorageKey(imageId, "main"), createStorageKey(imageId, "thumbnail")];
    await queueKeys(pool, keys, true);
    try {
      await imageStorage.put(keys[0], rendition.main.buffer);
      await imageStorage.put(keys[1], rendition.thumbnail.buffer);
    } catch (error) {
      await cleanupNow(keys);
      throw error;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT version,image_id FROM catalog_categories WHERE id=$1 FOR UPDATE",
        [categoryId]
      );
      if (!current.rowCount) throw categoryNotFound();
      if (current.rows[0].version !== version) throw conflict();
      await client.query(
        `INSERT INTO category_images
          (id,main_storage_key,thumbnail_storage_key,main_width,main_height,main_byte_size,
           thumbnail_width,thumbnail_height,thumbnail_byte_size,created_by_user_id)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [imageId, keys[0], keys[1], rendition.main.width, rendition.main.height,
          rendition.main.byteSize, rendition.thumbnail.width, rendition.thumbnail.height,
          rendition.thumbnail.byteSize, actorUserId]
      );
      const updated = await client.query(
        `UPDATE catalog_categories SET image_id=$1,version=version+1,
           updated_at=now(),updated_by_user_id=$2
         WHERE id=$3 AND version=$4 RETURNING *`,
        [imageId, actorUserId, categoryId, version]
      );
      if (!updated.rowCount) throw conflict();
      const obsoleteKeys = await removeUnreferencedImage(client, current.rows[0].image_id);
      await client.query(
        "DELETE FROM category_image_cleanup_queue WHERE storage_key=ANY($1::text[])",
        [keys]
      );
      await recordAudit(client, {
        actorUserId,
        action: "catalog.category.image_replaced",
        targetType: "catalog_category",
        targetId: categoryId,
        metadata: { imageId },
      });
      await client.query("COMMIT");
      await cleanupNow(obsoleteKeys);
      return publicCategory(updated.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      await cleanupNow(keys);
      throw error;
    } finally {
      client.release();
    }
  }

  async function remove(categoryId, expectedVersion, actorUserId) {
    const version = validateCategoryImageFields({ expectedVersion });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT version,image_id FROM catalog_categories WHERE id=$1 FOR UPDATE",
        [categoryId]
      );
      if (!current.rowCount) throw categoryNotFound();
      if (current.rows[0].version !== version) throw conflict();
      if (!current.rows[0].image_id) throw imageNotFound();
      const updated = await client.query(
        `UPDATE catalog_categories SET image_id=NULL,version=version+1,
           updated_at=now(),updated_by_user_id=$1
         WHERE id=$2 AND version=$3 RETURNING *`,
        [actorUserId, categoryId, version]
      );
      if (!updated.rowCount) throw conflict();
      const obsoleteKeys = await removeUnreferencedImage(client, current.rows[0].image_id);
      await recordAudit(client, {
        actorUserId,
        action: "catalog.category.image_removed",
        targetType: "catalog_category",
        targetId: categoryId,
        metadata: { imageId: null },
      });
      await client.query("COMMIT");
      await cleanupNow(obsoleteKeys);
      return publicCategory(updated.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function releaseForCategoryDelete(client, categoryId) {
    const current = await client.query(
      "SELECT image_id FROM catalog_categories WHERE id=$1 FOR UPDATE",
      [categoryId]
    );
    if (!current.rowCount || !current.rows[0].image_id) return [];
    await client.query("UPDATE catalog_categories SET image_id=NULL WHERE id=$1", [categoryId]);
    return removeUnreferencedImage(client, current.rows[0].image_id);
  }

  async function readImage(imageId, rendition, activeOnly) {
    if (typeof imageId !== "string" || !["main", "thumbnail"].includes(rendition))
      throw imageNotFound();
    const result = await pool.query(
      `SELECT CASE WHEN $2='main' THEN image.main_storage_key ELSE image.thumbnail_storage_key END storage_key
       FROM category_images image WHERE image.id=$1 AND EXISTS(
         SELECT 1 FROM catalog_categories category
         WHERE category.image_id=image.id AND ($3 IS FALSE OR category.is_active)
       )`,
      [imageId, rendition, activeOnly]
    ).catch((error) => {
      if (error?.code === "22P02") throw imageNotFound();
      throw error;
    });
    if (!result.rowCount) throw imageNotFound();
    try {
      return await imageStorage.read(result.rows[0].storage_key);
    } catch {
      throw imageNotFound();
    }
  }

  return {
    replace,
    remove,
    releaseForCategoryDelete,
    readPublicImage: (id, rendition) => readImage(id, rendition, true),
    readAdminImage: (id, rendition) => readImage(id, rendition, false),
    cleanupNow,
  };
}
