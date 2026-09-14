import { createId } from "../utils/authTokens.js";
import { AppError } from "../utils/appError.js";
import { processBrandLogo } from "../utils/imageProcessing.js";
import { validateBrandLogoFields } from "../utils/catalogValidation.js";
import { recordAudit } from "./auditService.js";
import { hydrateBrand } from "./catalogBrandProjection.js";
import {
  assertImageStorageAdapter,
  createStorageKey,
} from "./imageStorageAdapter.js";

/* Persisted Brand logos.
 *
 * Modelled on contentImageService: one optional image on one versioned row.
 * The differences from the product-image service are deliberate --
 *
 *   - no archive/restore/purge. A Brand logo has no restore affordance, so
 *     30-day retention would only bank rows nothing can act on. Obsolete
 *     files are deleted as soon as the owning mutation has committed.
 *   - one reference site (catalog_brands.logo_image_id) rather than a
 *     gallery, so "is this image still needed" is a single EXISTS.
 *
 * The Brand's own `version` is the concurrency token for every operation
 * here: a logo change bumps it exactly like a rename does, and a stale
 * caller gets the same BRAND_VERSION_CONFLICT the rest of the Brand surface
 * already raises. There is deliberately no side channel that mutates a Brand
 * without participating in that.
 *
 * Storage reuses the content image adapter and directory. Keys are
 * `<uuid>/main.webp`, so two features sharing a root cannot collide.
 */

function conflict() {
  return new AppError(
    409,
    "This brand changed after it was loaded",
    "BRAND_VERSION_CONFLICT"
  );
}

function brandNotFound() {
  return new AppError(404, "Brand not found", "BRAND_NOT_FOUND");
}

function logoNotFound() {
  return new AppError(404, "Brand logo not found", "BRAND_LOGO_NOT_FOUND");
}

/* The durable half of file cleanup. A key is written here *before* its file
   exists and removed once the owning row commits, so a crash between the two
   leaves a record the sweeper can reap instead of an orphan on disk.
   `delayed` gives an in-flight upload an hour of grace before it looks
   abandoned; an obsolete key is queued for immediate collection. */
async function queueKeys(queryable, keys, delayed = false) {
  for (const key of keys.filter(Boolean)) {
    await queryable.query(
      `INSERT INTO brand_image_cleanup_queue(storage_key,next_attempt_at)
       VALUES($1,now()+$2::interval)
       ON CONFLICT(storage_key) DO UPDATE SET next_attempt_at=EXCLUDED.next_attempt_at`,
      [key, delayed ? "1 hour" : "0 seconds"]
    );
  }
}

export function createBrandImageService({ pool, imageStorage }) {
  assertImageStorageAdapter(imageStorage);

  /* Best-effort immediate collection, run only *after* a commit. A failure
     here is not an error the caller should see: the row is already correct
     and the queue still owns the key, so the sweeper will retry. */
  /* Compensation must never assume a transaction failed just because its
     result was lost: a COMMIT whose acknowledgement never arrived still
     committed. So every physical delete is preceded by a look at durable
     state, and a key that a committed row still names is left alone. Matching
     one column protects both of that row's keys, so a pair is never half
     destroyed. */
  async function disposableKeys(keys) {
    const result = await pool.query(
      `SELECT main_storage_key,thumbnail_storage_key FROM brand_images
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
      await pool
        .query(
          "DELETE FROM brand_image_cleanup_queue WHERE storage_key=ANY($1::text[])",
          [disposable]
        )
        .catch(() => {});
    } else {
      await pool
        .query(
          `UPDATE brand_image_cleanup_queue SET attempt_count=attempt_count+1,
             next_attempt_at=now()+interval '15 minutes' WHERE storage_key=ANY($1::text[])`,
          [disposable]
        )
        .catch(() => {});
    }
  }

  /* Detach one image row if nothing points at it any more, returning the
     keys its files live under so the caller can collect them after commit.
     Runs inside the caller's transaction and takes FOR UPDATE, so it cannot
     race a concurrent upload that is about to reference the same row. */
  async function removeUnreferencedImage(client, imageId) {
    if (!imageId) return [];
    const referenced = await client.query(
      "SELECT EXISTS(SELECT 1 FROM catalog_brands WHERE logo_image_id=$1) referenced",
      [imageId]
    );
    if (referenced.rows[0].referenced) return [];
    const image = await client.query(
      "SELECT main_storage_key,thumbnail_storage_key FROM brand_images WHERE id=$1 FOR UPDATE",
      [imageId]
    );
    if (!image.rowCount) return [];
    const keys = [
      image.rows[0].main_storage_key,
      image.rows[0].thumbnail_storage_key,
    ];
    await queueKeys(client, keys);
    await client.query("DELETE FROM brand_images WHERE id=$1", [imageId]);
    return keys;
  }

  /**
   * Upload or replace a Brand's logo.
   *
   * Ordering is the whole point of this function, so it is spelled out:
   *
   *   1. process and store the NEW files
   *   2. commit the DB reference to them
   *   3. only then delete the OLD files
   *   4. if step 2 fails, delete the NEW files
   *
   * The currently valid logo is never removed before the row that replaces
   * it has committed, so there is no window in which a Brand points at a
   * file that no longer exists. The reverse window -- a file with no row --
   * is the safe one, and the queue closes it.
   */
  async function replace(brandId, file, fields, actorUserId) {
    const validated = validateBrandLogoFields(fields);
    if (!file?.path)
      throw new AppError(
        422,
        "Choose an image to upload",
        "BRAND_LOGO_REQUIRED"
      );

    // Magic-byte format check, decode-bomb ceiling, EXIF rotation, WebP
    // re-encode at the shared 1600/480 and 500KB/100KB budgets.
    const rendition = await processBrandLogo(file.path, {
      declaredMimeType: file.mimetype,
    });
    const imageId = createId();
    const keys = [
      createStorageKey(imageId, "main"),
      createStorageKey(imageId, "thumbnail"),
    ];

    // (1) Reserve, then write the new files. Nothing about the Brand has
    //     changed yet.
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
        "SELECT version,logo_image_id FROM catalog_brands WHERE id=$1 FOR UPDATE",
        [brandId]
      );
      if (!current.rowCount) throw brandNotFound();
      if (current.rows[0].version !== validated.version) throw conflict();

      await client.query(
        `INSERT INTO brand_images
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

      // (2) The authoritative mutation. Bumps the Brand version, so this
      //     participates in optimistic locking exactly like a rename.
      const updated = await client.query(
        `UPDATE catalog_brands SET logo_image_id=$1,version=version+1,
           updated_at=now(),updated_by_user_id=$2
         WHERE id=$3 AND version=$4 RETURNING version,updated_at`,
        [imageId, actorUserId, brandId, validated.version]
      );
      if (!updated.rowCount) throw conflict();

      // (3) The prior logo is now unreferenced. Queued inside the
      //     transaction; unlinked from disk only after COMMIT.
      const obsoleteKeys = await removeUnreferencedImage(
        client,
        current.rows[0].logo_image_id
      );
      // The new files are live and referenced, so they are no longer
      // abandonment candidates.
      await client.query(
        "DELETE FROM brand_image_cleanup_queue WHERE storage_key=ANY($1::text[])",
        [keys]
      );
      await recordAudit(client, {
        actorUserId,
        action: "catalog.brand.logo_replaced",
        targetType: "catalog_brand",
        targetId: brandId,
        metadata: { imageId },
      });
      /* The canonical Brand, read back on this client so it reflects the
         write that is about to commit -- the same shape list/create/update
         return, so a client never has to reconcile two Brand schemas. */
      const brand = await hydrateBrand(client, brandId);
      await client.query("COMMIT");

      await cleanupNow(obsoleteKeys);
      return brand;
    } catch (error) {
      // (4) Nothing committed, so the new files are garbage.
      await client.query("ROLLBACK").catch(() => {});
      await cleanupNow(keys);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Clear a Brand's logo.
   *
   * The reference is dropped and committed first; the files are deleted
   * afterwards. A file that outlives its row is collectable; a row that
   * outlives its file is a broken image on the storefront.
   */
  async function remove(brandId, expectedVersion, actorUserId) {
    const { version } = validateBrandLogoFields({ expectedVersion });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT version,logo_image_id FROM catalog_brands WHERE id=$1 FOR UPDATE",
        [brandId]
      );
      if (!current.rowCount) throw brandNotFound();
      if (current.rows[0].version !== version) throw conflict();
      if (!current.rows[0].logo_image_id) throw logoNotFound();

      const updated = await client.query(
        `UPDATE catalog_brands SET logo_image_id=NULL,version=version+1,
           updated_at=now(),updated_by_user_id=$1
         WHERE id=$2 AND version=$3 RETURNING version,updated_at`,
        [actorUserId, brandId, version]
      );
      if (!updated.rowCount) throw conflict();

      const obsoleteKeys = await removeUnreferencedImage(
        client,
        current.rows[0].logo_image_id
      );
      await recordAudit(client, {
        actorUserId,
        action: "catalog.brand.logo_removed",
        targetType: "catalog_brand",
        targetId: brandId,
        metadata: { imageId: null },
      });
      const brand = await hydrateBrand(client, brandId);
      await client.query("COMMIT");

      await cleanupNow(obsoleteKeys);
      return brand;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Release a Brand's logo as part of deleting the Brand itself.
   *
   * catalog_brands.logo_image_id is ON DELETE RESTRICT, so a Brand carrying
   * a logo cannot be deleted while the reference stands -- the delete would
   * fail with a foreign-key violation that reads like an unrelated bug. This
   * is called by deleteBrand inside its own transaction, before the DELETE,
   * and returns the keys for the caller to collect after it commits.
   *
   * It takes the caller's client rather than the pool on purpose: detaching
   * in a separate transaction would leave the logo destroyed if the Brand
   * delete then failed its own dependency checks.
   */
  async function releaseForBrandDelete(client, brandId) {
    const current = await client.query(
      "SELECT logo_image_id FROM catalog_brands WHERE id=$1 FOR UPDATE",
      [brandId]
    );
    if (!current.rowCount || !current.rows[0].logo_image_id) return [];
    await client.query(
      "UPDATE catalog_brands SET logo_image_id=NULL WHERE id=$1",
      [brandId]
    );
    return removeUnreferencedImage(client, current.rows[0].logo_image_id);
  }

  /* The two read scopes differ only in whether the owning Brand has to be
     active, so they share one query and one set of guards. `activeOnly`
     is the whole difference between them.

     Both require the image to be REFERENCED by a Brand: an orphaned
     brand_images row -- one whose Brand was deleted, or one written by an
     upload whose transaction never committed -- is never readable through
     either route, which is what stops a guessed uuid from being a way to
     enumerate storage. */
  async function readImage(imageId, rendition, { activeOnly }) {
    if (
      typeof imageId !== "string" ||
      !["main", "thumbnail"].includes(rendition)
    )
      throw logoNotFound();
    const result = await pool
      .query(
        `SELECT CASE WHEN $2='main' THEN image.main_storage_key ELSE image.thumbnail_storage_key END storage_key
         FROM brand_images image
         WHERE image.id=$1 AND EXISTS(
           SELECT 1 FROM catalog_brands
           WHERE logo_image_id=image.id AND ($3 IS FALSE OR is_active)
         )`,
        [imageId, rendition, activeOnly]
      )
      .catch((error) => {
        // 22P02: the path segment was not a uuid. A malformed id is a 404,
        // not a 500.
        if (error?.code === "22P02") throw logoNotFound();
        throw error;
      });
    if (!result.rowCount) throw logoNotFound();
    try {
      return await imageStorage.read(result.rows[0].storage_key);
    } catch {
      throw logoNotFound();
    }
  }

  /**
   * Public read for the storefront.
   *
   * Scoped to a logo belonging to an ACTIVE brand, so archiving a Brand
   * stops its logo being served without destroying it -- archive retains
   * the file, and reactivation restores it intact.
   */
  function readPublicImage(imageId, rendition) {
    return readImage(imageId, rendition, { activeOnly: true });
  }

  /**
   * Authenticated read for the Admin.
   *
   * Archived Brands keep their uploaded logo, so an admin editing one has to
   * be able to see it -- reading the public route there returns 404 and the
   * editor would wrongly fall back to the pack or a monogram, making a
   * stored file look lost. This route serves a referenced logo whatever its
   * Brand's status; the public route's active-only rule is unchanged.
   */
  function readAdminImage(imageId, rendition) {
    return readImage(imageId, rendition, { activeOnly: false });
  }

  return {
    replace,
    remove,
    releaseForBrandDelete,
    readPublicImage,
    readAdminImage,
    cleanupNow,
  };
}
