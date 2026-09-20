export function createHealthController({ pool, readiness = null }) {
  return {
    getApiHealth(_request, response) {
      response.status(200).json({
        status: "ok",
        message: "Cosmic Beauty API is running",
      });
    },

    /* Startup completion, admission state and draining state -- not a continuous
       dependency health check. Re-probing PostgreSQL and R2 on every poll would put a
       network round trip and a queue write on a path systemd and NGINX hit
       constantly, and a flapping signal would make NGINX eject a process that is
       merely waiting on a dependency. Ongoing database diagnostics live on
       /api/db-health, which is Admin-authenticated because it does query the pool.
       Both bodies are fixed literals: the failing checkpoint is a server-side log
       line and never reaches a client. */
    getReadiness(_request, response) {
      return readiness?.ready
        ? response.status(200).json({ status: "ready" })
        : response.status(503).json({ status: "not ready" });
    },

    /* Shutting down is a known state, not a database failure. Answering without
       touching a pool that is being torn down avoids logging a fault that did not
       happen; the body is byte-identical to the failure response below, so no
       client sees a new shape. Runs ahead of authentication so that a session
       lookup cannot reach the draining pool either. */
    refuseWhileShuttingDown(_request, response, next) {
      return readiness?.shuttingDown
        ? response.status(503).json({
            status: "error",
            message: "PostgreSQL connection failed",
          })
        : next();
    },

    async getDatabaseHealth(_request, response) {
      try {
        const result = await pool.query("SELECT NOW() AS now");

        return response.status(200).json({
          status: "ok",
          message: "PostgreSQL connection successful",
          databaseTime: result.rows[0].now,
        });
      } catch (error) {
        console.error("Database health check failed:", error.message);

        return response.status(503).json({
          status: "error",
          message: "PostgreSQL connection failed",
        });
      }
    },
  };
}
