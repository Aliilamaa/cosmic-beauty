const SIX_HOURS = 6 * 60 * 60 * 1000;
const CLEANUP_LOCK_ID = 2026082202;

export function startMaintenanceService({
  pool,
  imageCleanupService = null,
  contentImageCleanupService = null,
  brandImageCleanupService = null,
  categoryImageCleanupService = null,
  emailDeliveryService = null,
}) {
  let cleanupRunning = false;
  let stopped = false;
  let inFlight = null;

  async function cleanup() {
    // `stopped` closes the window where a tick queued just before shutdown would
    // start a fresh sweep after scheduling was already cancelled.
    if (cleanupRunning || stopped) return;
    cleanupRunning = true;
    try {
      let client;
      try {
        client = await pool.connect();
        await client.query("BEGIN");
        const lock = await client.query(
          "SELECT pg_try_advisory_xact_lock($1) AS acquired",
          [CLEANUP_LOCK_ID]
        );
        if (!lock.rows[0].acquired) {
          await client.query("ROLLBACK");
        } else {
          await client.query(`
            WITH doomed AS (
              SELECT id FROM admin_sessions
              WHERE (expires_at < now() - interval '30 days')
                 OR (revoked_at < now() - interval '30 days')
              LIMIT 500
            ) DELETE FROM admin_sessions WHERE id IN (SELECT id FROM doomed)
          `);
          await client.query(`
            WITH doomed AS (
              SELECT id FROM admin_password_tokens
              WHERE (
                expires_at < now() - interval '30 days'
                OR consumed_at < now() - interval '30 days'
                OR invalidated_at < now() - interval '30 days'
              ) AND NOT EXISTS (
                SELECT 1 FROM email_deliveries
                WHERE password_token_id = admin_password_tokens.id
              )
              LIMIT 500
            ) DELETE FROM admin_password_tokens WHERE id IN (SELECT id FROM doomed)
          `);
          await client.query(`
            WITH doomed AS (
              SELECT key_hash FROM auth_rate_limits
              WHERE expires_at < now() - interval '24 hours'
              LIMIT 500
            ) DELETE FROM auth_rate_limits WHERE key_hash IN (SELECT key_hash FROM doomed)
          `);
          // Notification retention is age-based only: a recent notification is
          // kept whether or not it has been read.
          await client.query(`
            WITH doomed AS (
              SELECT id FROM admin_notifications
              WHERE created_at < now() - interval '60 days'
              LIMIT 500
            ) DELETE FROM admin_notifications WHERE id IN (SELECT id FROM doomed)
          `);
          await client.query("COMMIT");
        }
      } catch {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Authentication record cleanup failed");
      } finally {
        client?.release();
      }

      if (imageCleanupService) {
        try {
          const result = await imageCleanupService.runBatch();
          if (result.failures > 0) {
            console.error(
              `Catalog image cleanup deferred ${result.failures} retryable operation(s)`
            );
          }
        } catch {
          console.error("Catalog image cleanup failed");
        }
      }

      if (contentImageCleanupService) {
        try {
          const result = await contentImageCleanupService.runBatch();
          if (result.failures > 0) {
            console.error(
              `Content image cleanup deferred ${result.failures} retryable operation(s)`
            );
          }
        } catch {
          console.error("Content image cleanup failed");
        }
      }

      if (brandImageCleanupService) {
        try {
          const result = await brandImageCleanupService.runBatch();
          if (result.failures > 0) {
            console.error(
              `Brand logo cleanup deferred ${result.failures} retryable operation(s)`
            );
          }
        } catch {
          console.error("Brand logo cleanup failed");
        }
      }

      if (categoryImageCleanupService) {
        try {
          const result = await categoryImageCleanupService.runBatch();
          if (result.failures > 0) {
            console.error(
              `Category image cleanup deferred ${result.failures} retryable operation(s)`
            );
          }
        } catch {
          console.error("Category image cleanup failed");
        }
      }

      if (emailDeliveryService) {
        try {
          await emailDeliveryService.cleanupTerminal();
        } catch {
          console.error("Transactional email record cleanup failed");
        }
      }
    } finally {
      cleanupRunning = false;
      inFlight = null;
    }
  }

  function schedule() {
    if (stopped) return;
    inFlight = cleanup();
  }

  const timer = setInterval(schedule, SIX_HOURS);
  timer.unref();
  setImmediate(schedule);

  /* Still a plain function, so callers that ignore the return value are unchanged --
     but it now resolves once a sweep already in flight has settled. A sweep holds an
     open transaction with an advisory lock, so ending the pool underneath it is the
     one thing shutdown must not do. */
  return () => {
    stopped = true;
    clearInterval(timer);
    return inFlight ?? Promise.resolve();
  };
}
