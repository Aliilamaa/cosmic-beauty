const SIX_HOURS = 6 * 60 * 60 * 1000;
const CLEANUP_LOCK_ID = 2026082202;

export function startMaintenanceService({ pool }) {
  let cleanupRunning = false;

  async function cleanup() {
    if (cleanupRunning) return;
    cleanupRunning = true;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const lock = await client.query(
        "SELECT pg_try_advisory_xact_lock($1) AS acquired",
        [CLEANUP_LOCK_ID]
      );
      if (!lock.rows[0].acquired) {
        await client.query("ROLLBACK");
        return;
      }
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
          WHERE expires_at < now() - interval '30 days'
             OR consumed_at < now() - interval '30 days'
             OR invalidated_at < now() - interval '30 days'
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
      await client.query("COMMIT");
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // The pooled client is still released below even if rollback cannot run.
      }
      console.error("Authentication record cleanup failed:", error.message);
    } finally {
      client.release();
      cleanupRunning = false;
    }
  }

  const timer = setInterval(() => void cleanup(), SIX_HOURS);
  timer.unref();
  setImmediate(() => void cleanup());
  return () => clearInterval(timer);
}
