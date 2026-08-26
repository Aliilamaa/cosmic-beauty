import { recordAudit } from "./auditService.js";
import { assertImageStorageAdapter } from "./imageStorageAdapter.js";

const IMAGE_CLEANUP_LOCK_ID = 2026082303;

export function createCatalogImageCleanupService({ pool, imageStorage }) {
  assertImageStorageAdapter(imageStorage);

  async function purgeDueImages(client, limit) {
    const result = await client.query(
      `SELECT id,main_storage_key,thumbnail_storage_key
       FROM product_images
       WHERE archived_at IS NOT NULL
         AND purged_at IS NULL
         AND purge_after<=now()
         AND main_storage_key IS NOT NULL
         AND thumbnail_storage_key IS NOT NULL
       ORDER BY purge_after,id
       FOR UPDATE SKIP LOCKED LIMIT $1`,
      [limit]
    );
    let purgedImages = 0;
    let failures = 0;
    for (const row of result.rows) {
      const keys = [row.main_storage_key, row.thumbnail_storage_key],
        outcomes = await Promise.allSettled(
          keys.map((key) => imageStorage.delete(key))
        );
      if (outcomes.some((outcome) => outcome.status === "rejected")) {
        failures += 1;
        await client.query(
          `UPDATE catalog_image_cleanup_queue
           SET attempt_count=attempt_count+1,
               next_attempt_at=now()+interval '15 minutes'
           WHERE storage_key=ANY($1::text[])`,
          [keys]
        );
        continue;
      }
      await client.query(
        `UPDATE product_images
         SET main_storage_key=NULL,thumbnail_storage_key=NULL,
             purged_at=now(),purged_by_user_id=NULL,version=version+1,
             updated_at=now()
         WHERE id=$1 AND archived_at IS NOT NULL AND purged_at IS NULL`,
        [row.id]
      );
      await client.query(
        "DELETE FROM catalog_image_cleanup_queue WHERE storage_key=ANY($1::text[])",
        [keys]
      );
      await recordAudit(client, {
        action: "catalog.product.image_purged",
        targetType: "product_image",
        targetId: row.id,
      });
      purgedImages += 1;
    }
    return { purgedImages, failures };
  }

  async function deleteQueuedStorage(client, limit) {
    const result = await client.query(
      `SELECT q.storage_key FROM catalog_image_cleanup_queue q
       WHERE q.next_attempt_at<=now()
         AND NOT EXISTS (
           SELECT 1 FROM product_images i
           WHERE i.main_storage_key=q.storage_key
              OR i.thumbnail_storage_key=q.storage_key
         )
       ORDER BY q.created_at
       FOR UPDATE SKIP LOCKED LIMIT $1`,
      [limit]
    );
    let deletedKeys = 0;
    let failures = 0;
    for (const row of result.rows) {
      try {
        await imageStorage.delete(row.storage_key);
        await client.query(
          "DELETE FROM catalog_image_cleanup_queue WHERE storage_key=$1",
          [row.storage_key]
        );
        deletedKeys += 1;
      } catch {
        await client.query(
          `UPDATE catalog_image_cleanup_queue
           SET attempt_count=attempt_count+1,
               next_attempt_at=now()+interval '15 minutes'
           WHERE storage_key=$1`,
          [row.storage_key]
        );
        failures += 1;
      }
    }
    return { deletedKeys, failures };
  }

  async function runBatch(limit = 20) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const lock = await client.query(
        "SELECT pg_try_advisory_xact_lock($1) AS acquired",
        [IMAGE_CLEANUP_LOCK_ID]
      );
      if (!lock.rows[0].acquired) {
        await client.query("ROLLBACK");
        return {
          lockAcquired: false,
          purgedImages: 0,
          deletedKeys: 0,
          failures: 0,
        };
      }
      const purged = await purgeDueImages(client, limit),
        queued = await deleteQueuedStorage(client, limit);
      await client.query("COMMIT");
      return {
        lockAcquired: true,
        purgedImages: purged.purgedImages,
        deletedKeys: queued.deletedKeys,
        failures: purged.failures + queued.failures,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  return { runBatch };
}
