import { createId } from "../utils/authTokens.js";
import { AppError } from "../utils/appError.js";
import { validateUuid, validateVersion } from "../utils/catalogValidation.js";
import {
  processProductImage,
  removeImageUploadTemporaryFile,
} from "../utils/imageProcessing.js";
import { recordAudit } from "./auditService.js";
import {
  assertImageStorageAdapter,
  createStorageKey,
} from "./imageStorageAdapter.js";

const MAX_IMAGES = 6;
const IMAGE_LOCK_NAMESPACE = 20260823;

function cleanText(value, name, max) {
  const cleaned = typeof value === "string" ? value.trim() : "";
  if (!cleaned || Array.from(cleaned).length > max) {
    throw new AppError(
      422,
      `${name} is required and must be at most ${max} characters`,
      "CATALOG_VALIDATION_ERROR"
    );
  }
  return cleaned;
}

function expectedVersion(value) {
  const parsed =
    typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return validateVersion(parsed);
}

function imageView(row) {
  return {
    id: row.id,
    productId: row.product_id,
    mediaType: row.media_type,
    altText: row.alt_text,
    displayOrder: row.display_order,
    mainWidth: row.main_width,
    mainHeight: row.main_height,
    mainByteSize: row.main_byte_size,
    thumbnailWidth: row.thumbnail_width,
    thumbnailHeight: row.thumbnail_height,
    thumbnailByteSize: row.thumbnail_byte_size,
    version: row.version,
    archivedAt: row.archived_at,
    restoredAt: row.restored_at,
    purgeAfter: row.purge_after,
    purgedAt: row.purged_at,
  };
}

function storageKeys(row) {
  return [row?.main_storage_key, row?.thumbnail_storage_key].filter(
    (key) => typeof key === "string" && key.length > 0
  );
}

function imageNotFound() {
  return new AppError(
    404,
    "Product image not found",
    "PRODUCT_IMAGE_NOT_FOUND"
  );
}

function productVersionConflict() {
  return new AppError(
    409,
    "This product changed after it was loaded. Reload before trying again",
    "PRODUCT_VERSION_CONFLICT"
  );
}

function imageVersionConflict() {
  return new AppError(
    409,
    "This image changed after it was loaded. Reload before trying again",
    "PRODUCT_IMAGE_VERSION_CONFLICT"
  );
}

function translateImageConflict(error) {
  if (error instanceof AppError) return error;
  if (["23503", "23505", "23514", "40001", "40P01"].includes(error.code)) {
    return new AppError(
      409,
      "The product image could not be changed because related catalog data changed. Reload before trying again",
      "PRODUCT_IMAGE_CONFLICT"
    );
  }
  return error;
}

async function consumeTemporaryUpload(file, operation) {
  let result;
  let operationError = null;
  try {
    if (!file?.path) {
      throw new AppError(
        422,
        "Select an image to upload",
        "PRODUCT_IMAGE_REQUIRED"
      );
    }
    result = await operation(file);
  } catch (error) {
    operationError = error;
  } finally {
    try {
      await removeImageUploadTemporaryFile(file);
    } catch (cleanupError) {
      if (!operationError) operationError = cleanupError;
      else console.error("Temporary product image cleanup failed");
    }
  }
  if (operationError) throw operationError;
  return result;
}

export function createCatalogImageService({
  pool,
  imageStorage,
  realtimePublisher = null,
}) {
  function publishProductMediaChange(productId, version) {
    if (!realtimePublisher) return;
    try {
      realtimePublisher.publishAdmin("product.updated", {
        entityId: productId,
        version,
      });
      realtimePublisher.publishPublic("product.storefront_changed", {
        entityId: productId,
        version,
      });
    } catch (error) {
      console.error("Failed to publish committed media event:", error.message);
    }
  }

  assertImageStorageAdapter(imageStorage);

  async function reserveStorageKeys(keys) {
    await pool.query(
      `INSERT INTO catalog_image_cleanup_queue (storage_key,next_attempt_at)
       SELECT key,now()+interval '1 hour' FROM unnest($1::text[]) key
       ON CONFLICT (storage_key) DO UPDATE
       SET next_attempt_at=GREATEST(catalog_image_cleanup_queue.next_attempt_at,EXCLUDED.next_attempt_at)`,
      [keys]
    );
  }

  async function clearStorageReservations(queryable, keys) {
    if (!keys.length) return;
    await queryable.query(
      "DELETE FROM catalog_image_cleanup_queue WHERE storage_key=ANY($1::text[])",
      [keys]
    );
  }

  async function queueStorageDeletion(queryable, keys) {
    if (!keys.length) return;
    await queryable.query(
      `INSERT INTO catalog_image_cleanup_queue (storage_key)
       SELECT key FROM unnest($1::text[]) key
       ON CONFLICT (storage_key) DO UPDATE
       SET next_attempt_at=LEAST(catalog_image_cleanup_queue.next_attempt_at,now())`,
      [keys]
    );
  }

  async function queueStorageRetention(queryable, keys, purgeAfter) {
    if (!keys.length) return;
    await queryable.query(
      `INSERT INTO catalog_image_cleanup_queue (storage_key,next_attempt_at)
       SELECT key,$2::timestamptz FROM unnest($1::text[]) key
       ON CONFLICT (storage_key) DO UPDATE
       SET next_attempt_at=EXCLUDED.next_attempt_at`,
      [keys, purgeAfter]
    );
  }

  async function discardUnattachedStorage(keys) {
    if (!keys.length) return;
    const attached = await pool.query(
      `SELECT main_storage_key,thumbnail_storage_key FROM product_images
       WHERE main_storage_key=ANY($1::text[]) OR thumbnail_storage_key=ANY($1::text[])`,
      [keys]
    );
    const attachedKeys = new Set(
        attached.rows.flatMap((row) => storageKeys(row))
      ),
      disposableKeys = keys.filter((key) => !attachedKeys.has(key)),
      outcomes = await Promise.allSettled(
        disposableKeys.map((key) => imageStorage.delete(key))
      ),
      deletedKeys = disposableKeys.filter(
        (_key, index) => outcomes[index].status === "fulfilled"
      );
    await clearStorageReservations(pool, deletedKeys);
  }

  async function bestEffortDiscard(keys) {
    try {
      await discardUnattachedStorage(keys);
    } catch {
      // Durable reservations retry cleanup without exposing a storage path.
    }
  }

  async function storeProcessed(imageId, processed) {
    const mainKey = createStorageKey(imageId, "main"),
      thumbnailKey = createStorageKey(imageId, "thumbnail"),
      keys = [mainKey, thumbnailKey];
    await reserveStorageKeys(keys);
    try {
      await imageStorage.put(mainKey, processed.main.buffer);
      await imageStorage.put(thumbnailKey, processed.thumbnail.buffer);
      return { mainKey, thumbnailKey };
    } catch (error) {
      await bestEffortDiscard(keys);
      throw translateImageConflict(error);
    }
  }

  async function productPreflight(productId, version, requireCapacity) {
    const result = await pool.query(
      `SELECT p.status,p.version,
              (SELECT count(*)::integer FROM product_images i
               WHERE i.product_id=p.id AND i.archived_at IS NULL) active_image_count
       FROM catalog_products p WHERE p.id=$1`,
      [productId]
    );
    if (!result.rowCount) {
      throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
    }
    const product = result.rows[0];
    if (product.status === "archived") {
      throw new AppError(
        409,
        "Archived products cannot change images",
        "PRODUCT_ARCHIVED"
      );
    }
    if (product.version !== version) throw productVersionConflict();
    if (requireCapacity && product.active_image_count >= MAX_IMAGES) {
      throw new AppError(
        409,
        "A product may have at most six active images",
        "PRODUCT_IMAGE_LIMIT"
      );
    }
  }

  async function imagePreflight(productId, imageId, version) {
    const result = await pool.query(
      `SELECT p.status,i.* FROM catalog_products p
       LEFT JOIN product_images i ON i.product_id=p.id AND i.id=$2
       WHERE p.id=$1`,
      [productId, imageId]
    );
    if (!result.rowCount) {
      throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
    }
    if (!result.rows[0].id) throw imageNotFound();
    if (result.rows[0].status === "archived") {
      throw new AppError(
        409,
        "Archived products cannot change images",
        "PRODUCT_ARCHIVED"
      );
    }
    if (result.rows[0].version !== version) throw imageVersionConflict();
    if (result.rows[0].archived_at || result.rows[0].purged_at) {
      throw new AppError(
        409,
        "Archived images must be restored before editing",
        "PRODUCT_IMAGE_ARCHIVED"
      );
    }
  }

  async function lockProduct(client, productId) {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,$2))",
      [productId, IMAGE_LOCK_NAMESPACE]
    );
    const result = await client.query(
      "SELECT status,version FROM catalog_products WHERE id=$1 FOR UPDATE",
      [productId]
    );
    if (!result.rowCount) {
      throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
    }
    if (result.rows[0].status === "archived") {
      throw new AppError(
        409,
        "Archived products cannot change images",
        "PRODUCT_ARCHIVED"
      );
    }
    return result.rows[0];
  }

  async function bumpProductVersion(client, productId, actorUserId) {
    const result = await client.query(
      `UPDATE catalog_products
       SET version=version+1,updated_at=now(),updated_by_user_id=$2
       WHERE id=$1 RETURNING version`,
      [productId, actorUserId]
    );
    return result.rows[0].version;
  }

  async function addImage(productId, input, actorUserId) {
    const prepared = await consumeTemporaryUpload(input?.file, async (file) => {
      validateUuid(productId, "Product");
      const version = expectedVersion(input?.expectedVersion),
        altText = cleanText(input?.altText, "Alt text", 300);
      await productPreflight(productId, version, true);
      const processed = await processProductImage(file.path, {
        declaredMimeType: file.mimetype,
      });
      return { version, altText, processed };
    });
    const imageId = createId(),
      keys = await storeProcessed(imageId, prepared.processed),
      newKeys = [keys.mainKey, keys.thumbnailKey];
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const product = await lockProduct(client, productId);
      if (product.version !== prepared.version) throw productVersionConflict();
      const count = await client.query(
        `SELECT count(*)::integer count FROM product_images
         WHERE product_id=$1 AND archived_at IS NULL`,
        [productId]
      );
      if (count.rows[0].count >= MAX_IMAGES) {
        throw new AppError(
          409,
          "A product may have at most six active images",
          "PRODUCT_IMAGE_LIMIT"
        );
      }
      const result = await client.query(
        `INSERT INTO product_images
         (id,product_id,main_storage_key,thumbnail_storage_key,media_type,
          main_width,main_height,main_byte_size,thumbnail_width,thumbnail_height,
          thumbnail_byte_size,alt_text,display_order,created_by_user_id,
          updated_by_user_id)
         VALUES ($1,$2,$3,$4,'image/webp',$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)
         RETURNING *`,
        [
          imageId,
          productId,
          keys.mainKey,
          keys.thumbnailKey,
          prepared.processed.main.width,
          prepared.processed.main.height,
          prepared.processed.main.byteSize,
          prepared.processed.thumbnail.width,
          prepared.processed.thumbnail.height,
          prepared.processed.thumbnail.byteSize,
          prepared.altText,
          count.rows[0].count,
          actorUserId,
        ]
      );
      const productVersion = await bumpProductVersion(
        client,
        productId,
        actorUserId
      );
      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.image_added",
        targetType: "catalog_product",
        targetId: productId,
        metadata: { imageId },
      });
      await clearStorageReservations(client, newKeys);
      await client.query("COMMIT");
      publishProductMediaChange(productId, productVersion);
      return { image: imageView(result.rows[0]), productVersion };
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      await bestEffortDiscard(newKeys);
      throw translateImageConflict(error);
    } finally {
      client?.release();
    }
  }

  async function replaceImage(productId, imageId, input, actorUserId) {
    const file = input?.file;
    const prepare = async (temporaryFile = null) => {
      validateUuid(productId, "Product");
      validateUuid(imageId, "Image");
      const version = expectedVersion(input?.expectedVersion),
        hasAltText = input?.altText !== undefined,
        altText = hasAltText ? cleanText(input.altText, "Alt text", 300) : null;
      if (!temporaryFile && !hasAltText) {
        throw new AppError(
          422,
          "Provide an image or updated alt text",
          "CATALOG_VALIDATION_ERROR"
        );
      }
      await imagePreflight(productId, imageId, version);
      const processed = temporaryFile
        ? await processProductImage(temporaryFile.path, {
            declaredMimeType: temporaryFile.mimetype,
          })
        : null;
      return { version, altText, processed };
    };
    const prepared = file?.path
      ? await consumeTemporaryUpload(file, (temporaryFile) =>
          prepare(temporaryFile)
        )
      : await prepare();
    const replacementId = prepared.processed ? createId() : null,
      keys = prepared.processed
        ? await storeProcessed(replacementId, prepared.processed)
        : null,
      newKeys = keys ? [keys.mainKey, keys.thumbnailKey] : [];
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      await lockProduct(client, productId);
      const current = await client.query(
        `SELECT * FROM product_images
         WHERE id=$1 AND product_id=$2 FOR UPDATE`,
        [imageId, productId]
      );
      if (!current.rowCount) throw imageNotFound();
      if (current.rows[0].version !== prepared.version) {
        throw imageVersionConflict();
      }
      if (current.rows[0].archived_at) {
        throw new AppError(
          409,
          "Archived images must be restored before editing",
          "PRODUCT_IMAGE_ARCHIVED"
        );
      }
      const priorKeys = prepared.processed ? storageKeys(current.rows[0]) : [];
      const result = prepared.processed
        ? await client.query(
            `UPDATE product_images
             SET main_storage_key=$3,thumbnail_storage_key=$4,
                 media_type='image/webp',main_width=$5,main_height=$6,
                 main_byte_size=$7,thumbnail_width=$8,thumbnail_height=$9,
                 thumbnail_byte_size=$10,alt_text=COALESCE($11,alt_text),
                 version=version+1,updated_at=now(),updated_by_user_id=$12
             WHERE id=$1 AND product_id=$2 AND version=$13 RETURNING *`,
            [
              imageId,
              productId,
              keys.mainKey,
              keys.thumbnailKey,
              prepared.processed.main.width,
              prepared.processed.main.height,
              prepared.processed.main.byteSize,
              prepared.processed.thumbnail.width,
              prepared.processed.thumbnail.height,
              prepared.processed.thumbnail.byteSize,
              prepared.altText,
              actorUserId,
              prepared.version,
            ]
          )
        : await client.query(
            `UPDATE product_images
             SET alt_text=$3,version=version+1,updated_at=now(),
                 updated_by_user_id=$4
             WHERE id=$1 AND product_id=$2 AND version=$5 RETURNING *`,
            [
              imageId,
              productId,
              prepared.altText,
              actorUserId,
              prepared.version,
            ]
          );
      if (!result.rowCount) throw imageVersionConflict();
      await queueStorageDeletion(client, priorKeys);
      const productVersion = await bumpProductVersion(
        client,
        productId,
        actorUserId
      );
      await recordAudit(client, {
        actorUserId,
        action: prepared.processed
          ? "catalog.product.image_replaced"
          : "catalog.product.image_updated",
        targetType: "catalog_product",
        targetId: productId,
        metadata: { imageId },
      });
      await clearStorageReservations(client, newKeys);
      await client.query("COMMIT");
      publishProductMediaChange(productId, productVersion);
      return { image: imageView(result.rows[0]), productVersion };
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      await bestEffortDiscard(newKeys);
      throw translateImageConflict(error);
    } finally {
      client?.release();
    }
  }

  async function reorderImages(
    productId,
    imageIds,
    requestedVersion,
    actorUserId
  ) {
    validateUuid(productId, "Product");
    const version = expectedVersion(requestedVersion);
    if (
      !Array.isArray(imageIds) ||
      imageIds.length === 0 ||
      imageIds.length > MAX_IMAGES ||
      new Set(imageIds).size !== imageIds.length
    ) {
      throw new AppError(
        422,
        "Provide each active product image once",
        "INVALID_IMAGE_ORDER"
      );
    }
    imageIds.forEach((id) => validateUuid(id, "Image"));
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const product = await lockProduct(client, productId);
      if (product.version !== version) throw productVersionConflict();
      const existing = await client.query(
        `SELECT id FROM product_images
         WHERE product_id=$1 AND archived_at IS NULL FOR UPDATE`,
        [productId]
      );
      if (
        existing.rowCount !== imageIds.length ||
        existing.rows.some((row) => !imageIds.includes(row.id))
      ) {
        throw new AppError(
          422,
          "Provide each active product image once",
          "INVALID_IMAGE_ORDER"
        );
      }
      await client.query(
        `UPDATE product_images SET display_order=display_order+1000
         WHERE product_id=$1 AND archived_at IS NULL`,
        [productId]
      );
      const orderCases = imageIds
        .map((_, index) => `WHEN $${index + 2}::uuid THEN ${index}`)
        .join(" ");
      await client.query(
        `UPDATE product_images
         SET display_order=CASE id ${orderCases} END,
             version=version+1,updated_at=now(),updated_by_user_id=$${imageIds.length + 2}
         WHERE product_id=$1 AND archived_at IS NULL`,
        [productId, ...imageIds, actorUserId]
      );
      const productVersion = await bumpProductVersion(
        client,
        productId,
        actorUserId
      );
      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.images_reordered",
        targetType: "catalog_product",
        targetId: productId,
      });
      await client.query("COMMIT");
      publishProductMediaChange(productId, productVersion);
      return { productVersion };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw translateImageConflict(error);
    } finally {
      client.release();
    }
  }

  async function archiveImage(
    productId,
    imageId,
    requestedVersion,
    actorUserId
  ) {
    validateUuid(productId, "Product");
    validateUuid(imageId, "Image");
    const version = expectedVersion(requestedVersion),
      client = await pool.connect();
    try {
      await client.query("BEGIN");
      const product = await lockProduct(client, productId),
        current = await client.query(
          `SELECT * FROM product_images
           WHERE id=$1 AND product_id=$2 FOR UPDATE`,
          [imageId, productId]
        );
      if (!current.rowCount) throw imageNotFound();
      const image = current.rows[0];
      if (image.version !== version) throw imageVersionConflict();
      if (image.archived_at) {
        throw new AppError(
          409,
          "This image is already archived",
          "PRODUCT_IMAGE_ARCHIVED"
        );
      }
      const references = await client.query(
        `SELECT id FROM product_variants
         WHERE product_id=$1 AND gallery_image_id=$2 FOR UPDATE`,
        [productId, imageId]
      );
      if (references.rowCount) {
        throw new AppError(
          409,
          "Remove this image from every variant before archiving it",
          "PRODUCT_IMAGE_IN_USE"
        );
      }
      const activeImages = await client.query(
        `SELECT id FROM product_images
         WHERE product_id=$1 AND archived_at IS NULL FOR UPDATE`,
        [productId]
      );
      if (product.status === "active" && activeImages.rowCount === 1) {
        throw new AppError(
          409,
          "An Active product must keep at least one image",
          "PRODUCT_IMAGE_REQUIRED"
        );
      }
      const result = await client.query(
        `UPDATE product_images
         SET archived_at=now(),archived_by_user_id=$3,
             purge_after=now()+interval '30 days',version=version+1,
             updated_at=now(),updated_by_user_id=$3
         WHERE id=$1 AND product_id=$2 AND version=$4 RETURNING *`,
        [imageId, productId, actorUserId, version]
      );
      if (!result.rowCount) throw imageVersionConflict();
      await queueStorageRetention(
        client,
        storageKeys(result.rows[0]),
        result.rows[0].purge_after
      );
      const remaining = await client.query(
        `SELECT id FROM product_images
         WHERE product_id=$1 AND archived_at IS NULL
         ORDER BY display_order,id FOR UPDATE`,
        [productId]
      );
      if (remaining.rowCount) {
        await client.query(
          `UPDATE product_images SET display_order=display_order+1000
           WHERE product_id=$1 AND archived_at IS NULL`,
          [productId]
        );
        for (const [displayOrder, row] of remaining.rows.entries()) {
          await client.query(
            `UPDATE product_images SET display_order=$2,
                    version=version+1,updated_at=now(),updated_by_user_id=$3
             WHERE id=$1`,
            [row.id, displayOrder, actorUserId]
          );
        }
      }
      const productVersion = await bumpProductVersion(
        client,
        productId,
        actorUserId
      );
      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.image_archived",
        targetType: "catalog_product",
        targetId: productId,
        metadata: { imageId },
      });
      await client.query("COMMIT");
      publishProductMediaChange(productId, productVersion);
      return { image: imageView(result.rows[0]), productVersion };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw translateImageConflict(error);
    } finally {
      client.release();
    }
  }

  async function restoreImage(
    productId,
    imageId,
    requestedVersion,
    actorUserId
  ) {
    validateUuid(productId, "Product");
    validateUuid(imageId, "Image");
    const version = expectedVersion(requestedVersion),
      client = await pool.connect();
    try {
      await client.query("BEGIN");
      await lockProduct(client, productId);
      const current = await client.query(
        `SELECT *,purge_after>now() within_retention FROM product_images
         WHERE id=$1 AND product_id=$2 FOR UPDATE`,
        [imageId, productId]
      );
      if (!current.rowCount) throw imageNotFound();
      const image = current.rows[0];
      if (image.version !== version) throw imageVersionConflict();
      if (!image.archived_at) {
        throw new AppError(
          409,
          "This image is already active",
          "PRODUCT_IMAGE_NOT_ARCHIVED"
        );
      }
      if (image.purged_at || storageKeys(image).length !== 2) {
        throw new AppError(
          409,
          "Purged images cannot be restored",
          "PRODUCT_IMAGE_PURGED"
        );
      }
      if (!image.within_retention) {
        throw new AppError(
          409,
          "The image restoration period has expired",
          "PRODUCT_IMAGE_RETENTION_EXPIRED"
        );
      }
      const retainedKeys = storageKeys(image);
      const retainedFilesExist = await Promise.all(
        retainedKeys.map((key) => imageStorage.exists(key))
      );
      if (!retainedFilesExist.every(Boolean)) {
        throw new AppError(
          409,
          "The retained image files are unavailable and cannot be restored",
          "PRODUCT_IMAGE_STORAGE_MISSING"
        );
      }
      const count = await client.query(
        `SELECT count(*)::integer count FROM product_images
         WHERE product_id=$1 AND archived_at IS NULL`,
        [productId]
      );
      if (count.rows[0].count >= MAX_IMAGES) {
        throw new AppError(
          409,
          "A product may have at most six active images",
          "PRODUCT_IMAGE_LIMIT"
        );
      }
      const result = await client.query(
        `UPDATE product_images
         SET archived_at=NULL,archived_by_user_id=NULL,purge_after=NULL,
             restored_at=now(),restored_by_user_id=$4,
             display_order=$3,version=version+1,updated_at=now(),
             updated_by_user_id=$4
         WHERE id=$1 AND product_id=$2 AND version=$5 RETURNING *`,
        [imageId, productId, count.rows[0].count, actorUserId, version]
      );
      if (!result.rowCount) throw imageVersionConflict();
      await clearStorageReservations(client, storageKeys(result.rows[0]));
      const productVersion = await bumpProductVersion(
        client,
        productId,
        actorUserId
      );
      await recordAudit(client, {
        actorUserId,
        action: "catalog.product.image_restored",
        targetType: "catalog_product",
        targetId: productId,
        metadata: { imageId },
      });
      await client.query("COMMIT");
      publishProductMediaChange(productId, productVersion);
      return { image: imageView(result.rows[0]), productVersion };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw translateImageConflict(error);
    } finally {
      client.release();
    }
  }

  async function readImage(imageId, rendition) {
    validateUuid(imageId, "Image");
    if (!["main", "thumbnail"].includes(rendition)) throw imageNotFound();
    const column =
        rendition === "main" ? "main_storage_key" : "thumbnail_storage_key",
      result = await pool.query(
        `SELECT ${column} storage_key FROM product_images WHERE id=$1`,
        [imageId]
      );
    if (!result.rowCount || !result.rows[0].storage_key) throw imageNotFound();
    try {
      return await imageStorage.read(result.rows[0].storage_key);
    } catch (error) {
      if (error.code === "IMAGE_STORAGE_NOT_FOUND") throw imageNotFound();
      throw error;
    }
  }

  async function readPublicImage(imageId, rendition) {
    validateUuid(imageId, "Image");
    if (!["main", "thumbnail"].includes(rendition)) throw imageNotFound();
    const column =
      rendition === "main" ? "main_storage_key" : "thumbnail_storage_key";
    const result = await pool.query(
      `SELECT image.${column} storage_key
       FROM product_images image
       JOIN catalog_products product ON product.id=image.product_id
       WHERE image.id=$1 AND image.archived_at IS NULL
         AND image.purged_at IS NULL
         AND product.status='active'`,
      [imageId]
    );
    if (!result.rowCount || !result.rows[0].storage_key) throw imageNotFound();
    try {
      return await imageStorage.read(result.rows[0].storage_key);
    } catch (error) {
      if (error.code === "IMAGE_STORAGE_NOT_FOUND") throw imageNotFound();
      throw error;
    }
  }

  return {
    addImage,
    replaceImage,
    reorderImages,
    archiveImage,
    restoreImage,
    readImage,
    readPublicImage,
  };
}
