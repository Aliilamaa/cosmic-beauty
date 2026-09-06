import { assertImageStorageAdapter } from "./imageStorageAdapter.js";

/* Sweeper for Brand logo files whose rows are gone -- an abandoned upload
   whose transaction never committed, or an obsolete key whose immediate
   collection failed. Same contract as the catalog and content sweepers: its
   own advisory lock so the three cannot serialise behind each other, and it
   only ever deletes a key no brand_images row still names. */

const BRAND_IMAGE_CLEANUP_LOCK_ID = 2026090601;

export function createBrandImageCleanupService({ pool, imageStorage }) {
  assertImageStorageAdapter(imageStorage);

  async function runBatch(limit = 20) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const lock = await client.query(
        "SELECT pg_try_advisory_xact_lock($1) AS acquired",
        [BRAND_IMAGE_CLEANUP_LOCK_ID]
      );
      if (!lock.rows[0].acquired) {
        await client.query("ROLLBACK");
        return { lockAcquired: false, deletedKeys: 0, failures: 0 };
      }
      const result = await client.query(
        `SELECT queue.storage_key FROM brand_image_cleanup_queue queue
         WHERE queue.next_attempt_at<=now() AND NOT EXISTS(
           SELECT 1 FROM brand_images image
           WHERE image.main_storage_key=queue.storage_key OR image.thumbnail_storage_key=queue.storage_key
         ) ORDER BY queue.created_at FOR UPDATE SKIP LOCKED LIMIT $1`,
        [limit]
      );
      let deletedKeys = 0;
      let failures = 0;
      for (const row of result.rows) {
        try {
          await imageStorage.delete(row.storage_key);
          await client.query(
            "DELETE FROM brand_image_cleanup_queue WHERE storage_key=$1",
            [row.storage_key]
          );
          deletedKeys += 1;
        } catch {
          await client.query(
            `UPDATE brand_image_cleanup_queue SET attempt_count=attempt_count+1,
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
