import { createId } from "../utils/authTokens.js";
import { AppError } from "../utils/appError.js";
import { processContentImage } from "../utils/imageProcessing.js";
import {
  validateImageDelete,
  validateImageFields,
} from "../utils/contentValidation.js";
import { recordAudit } from "./auditService.js";
import {
  assertImageStorageAdapter,
  createStorageKey,
} from "./imageStorageAdapter.js";

const TARGETS = Object.freeze({
  homepage: {
    table: "content_homepage",
    column: "hero_image_id",
    auditAction: "content.hero_image_replaced",
    targetType: "content_homepage",
  },
  about: {
    table: "content_about",
    column: "image_id",
    auditAction: "content.about_image_replaced",
    targetType: "content_about",
  },
});

function conflict() {
  return new AppError(
    409,
    "Website Content changed after it was loaded",
    "CONTENT_CONFLICT"
  );
}

function targetNotFound() {
  return new AppError(
    404,
    "Save this content before adding an image",
    "CONTENT_TARGET_NOT_FOUND"
  );
}

function publicImageNotFound() {
  return new AppError(
    404,
    "Content image not found",
    "CONTENT_IMAGE_NOT_FOUND"
  );
}

async function queueKeys(queryable, keys, delayed = false) {
  for (const key of keys.filter(Boolean)) {
    await queryable.query(
      `INSERT INTO content_image_cleanup_queue(storage_key,next_attempt_at)
       VALUES($1,now()+$2::interval)
       ON CONFLICT(storage_key) DO UPDATE SET next_attempt_at=EXCLUDED.next_attempt_at`,
      [key, delayed ? "1 day" : "0 seconds"]
    );
  }
}

export function createContentImageService({ pool, imageStorage }) {
  assertImageStorageAdapter(imageStorage);

  /* Compensation must never assume a transaction failed just because its
     result was lost: a COMMIT whose acknowledgement never arrived still
     committed. So every physical delete is preceded by a look at durable
     state, and a key that a committed row still names is left alone. Matching
     one column protects both of that row's keys, so a pair is never half
     destroyed. */
  async function disposableKeys(keys) {
    const result = await pool.query(
      `SELECT main_storage_key,thumbnail_storage_key FROM content_images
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
    if (outcomes.every((outcome) => outcome.status === "fulfilled")) {
      await pool.query(
        "DELETE FROM content_image_cleanup_queue WHERE storage_key=ANY($1::text[])",
        [disposable]
      );
    } else {
      await pool
        .query(
          `UPDATE content_image_cleanup_queue SET attempt_count=attempt_count+1,
         next_attempt_at=now()+interval '15 minutes' WHERE storage_key=ANY($1::text[])`,
          [disposable]
        )
        .catch(() => {});
    }
  }

  async function removeUnreferencedImage(client, imageId) {
    if (!imageId) return [];
    const referenced = await client.query(
      `SELECT EXISTS(SELECT 1 FROM content_homepage WHERE hero_image_id=$1)
           OR EXISTS(SELECT 1 FROM content_about WHERE image_id=$1) AS referenced`,
      [imageId]
    );
    if (referenced.rows[0].referenced) return [];
    const image = await client.query(
      "SELECT main_storage_key,thumbnail_storage_key FROM content_images WHERE id=$1 FOR UPDATE",
      [imageId]
    );
    if (!image.rowCount) return [];
    const keys = [
      image.rows[0].main_storage_key,
      image.rows[0].thumbnail_storage_key,
    ];
    await queueKeys(client, keys);
    await client.query("DELETE FROM content_images WHERE id=$1", [imageId]);
    return keys;
  }

  async function replace(targetName, file, fields, actorUserId) {
    const target = TARGETS[targetName];
    if (!target) throw new TypeError("Invalid content image target");
    const validated = validateImageFields(fields);
    if (!file?.path)
      throw new AppError(
        422,
        "Choose an image to upload",
        "CONTENT_IMAGE_REQUIRED"
      );
    const rendition = await processContentImage(file.path, {
      declaredMimeType: file.mimetype,
    });
    const imageId = createId();
    const keys = [
      createStorageKey(imageId, "main"),
      createStorageKey(imageId, "thumbnail"),
    ];
    await queueKeys(pool, keys, true);
    try {
      await imageStorage.put(keys[0], rendition.main.buffer);
      await imageStorage.put(keys[1], rendition.thumbnail.buffer);
    } catch (error) {
      await cleanupNow(keys);
      throw error;
    }

    const client = await pool.connect();
    let obsoleteKeys;
    try {
      await client.query("BEGIN");
      const current = await client.query(
        `SELECT version,${target.column} image_id FROM ${target.table} WHERE id=1 FOR UPDATE`
      );
      if (!current.rowCount) throw targetNotFound();
      if (current.rows[0].version !== validated.expectedVersion)
        throw conflict();
      await client.query(
        `INSERT INTO content_images
          (id,main_storage_key,thumbnail_storage_key,main_width,main_height,main_byte_size,
           thumbnail_width,thumbnail_height,thumbnail_byte_size,alt_text,created_by_user_id)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          imageId,
          keys[0],
          keys[1],
          rendition.main.width,
          rendition.main.height,
          rendition.main.byteSize,
          rendition.thumbnail.width,
          rendition.thumbnail.height,
          rendition.thumbnail.byteSize,
          validated.altText,
          actorUserId,
        ]
      );
      const updated = await client.query(
        `UPDATE ${target.table} SET ${target.column}=$1,version=version+1,
           updated_at=now(),updated_by_user_id=$2 WHERE id=1 AND version=$3 RETURNING version,updated_at`,
        [imageId, actorUserId, validated.expectedVersion]
      );
      if (!updated.rowCount) throw conflict();
      obsoleteKeys = await removeUnreferencedImage(
        client,
        current.rows[0].image_id
      );
      await client.query(
        "DELETE FROM content_image_cleanup_queue WHERE storage_key=ANY($1::text[])",
        [keys]
      );
      await recordAudit(client, {
        actorUserId,
        action: target.auditAction,
        targetType: target.targetType,
        targetId: "1",
        metadata: { imageId },
      });
      await client.query("COMMIT");
      if (obsoleteKeys.length) await cleanupNow(obsoleteKeys);
      return {
        image: { id: imageId, altText: validated.altText },
        version: updated.rows[0].version,
        updatedAt: updated.rows[0].updated_at,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      await cleanupNow(keys);
      throw error;
    } finally {
      client.release();
    }
  }

  async function remove(targetName, input, actorUserId) {
    const target = TARGETS[targetName];
    if (!target) throw new TypeError("Invalid content image target");
    const { expectedVersion } = validateImageDelete(input);
    const client = await pool.connect();
    let obsoleteKeys;
    try {
      await client.query("BEGIN");
      const current = await client.query(
        `SELECT version,${target.column} image_id FROM ${target.table} WHERE id=1 FOR UPDATE`
      );
      if (!current.rowCount) throw targetNotFound();
      if (current.rows[0].version !== expectedVersion) throw conflict();
      const updated = await client.query(
        `UPDATE ${target.table} SET ${target.column}=NULL,version=version+1,
           updated_at=now(),updated_by_user_id=$1 WHERE id=1 AND version=$2 RETURNING version,updated_at`,
        [actorUserId, expectedVersion]
      );
      if (!updated.rowCount) throw conflict();
      obsoleteKeys = await removeUnreferencedImage(
        client,
        current.rows[0].image_id
      );
      await recordAudit(client, {
        actorUserId,
        action: target.auditAction,
        targetType: target.targetType,
        targetId: "1",
        metadata: { imageId: null },
      });
      await client.query("COMMIT");
      if (obsoleteKeys.length) await cleanupNow(obsoleteKeys);
      return {
        image: null,
        version: updated.rows[0].version,
        updatedAt: updated.rows[0].updated_at,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function readPublicImage(imageId, rendition) {
    if (
      typeof imageId !== "string" ||
      !["main", "thumbnail"].includes(rendition)
    )
      throw publicImageNotFound();
    const result = await pool
      .query(
        `SELECT CASE WHEN $2='main' THEN image.main_storage_key ELSE image.thumbnail_storage_key END storage_key
       FROM content_images image
       WHERE image.id=$1 AND (
         EXISTS(SELECT 1 FROM content_homepage WHERE hero_image_id=image.id)
         OR EXISTS(SELECT 1 FROM content_about WHERE image_id=image.id)
       )`,
        [imageId, rendition]
      )
      .catch((error) => {
        if (error?.code === "22P02") throw publicImageNotFound();
        throw error;
      });
    if (!result.rowCount) throw publicImageNotFound();
    try {
      return await imageStorage.read(result.rows[0].storage_key);
    } catch {
      throw publicImageNotFound();
    }
  }

  return { replace, remove, readPublicImage };
}
