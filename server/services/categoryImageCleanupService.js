import { assertImageStorageAdapter } from "./imageStorageAdapter.js";

const CATEGORY_IMAGE_CLEANUP_LOCK_ID = 2026091101;

export function createCategoryImageCleanupService({ pool, imageStorage }) {
  assertImageStorageAdapter(imageStorage);
  async function runBatch(limit = 20) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const lock = await client.query("SELECT pg_try_advisory_xact_lock($1) acquired", [CATEGORY_IMAGE_CLEANUP_LOCK_ID]);
      if (!lock.rows[0].acquired) {
        await client.query("ROLLBACK");
        return { lockAcquired: false, deletedKeys: 0, failures: 0 };
      }
      const queued = await client.query(
        `SELECT queue.storage_key FROM category_image_cleanup_queue queue
         WHERE queue.next_attempt_at<=now() AND NOT EXISTS(
           SELECT 1 FROM category_images image
           WHERE image.main_storage_key=queue.storage_key OR image.thumbnail_storage_key=queue.storage_key
         ) ORDER BY queue.created_at FOR UPDATE SKIP LOCKED LIMIT $1`,
        [limit]
      );
      let deletedKeys = 0;
      let failures = 0;
      for (const row of queued.rows) {
        try {
          await imageStorage.delete(row.storage_key);
          await client.query("DELETE FROM category_image_cleanup_queue WHERE storage_key=$1", [row.storage_key]);
          deletedKeys += 1;
        } catch {
          await client.query(
            `UPDATE category_image_cleanup_queue SET attempt_count=attempt_count+1,
             next_attempt_at=now()+interval '15 minutes' WHERE storage_key=$1`,
            [row.storage_key]
          );
          failures += 1;
        }
      }
      await client.query("COMMIT");
      return { lockAcquired: true, deletedKeys, failures };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
  return { runBatch };
}
