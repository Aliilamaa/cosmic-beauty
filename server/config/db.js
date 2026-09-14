import pg from "pg";

const { Pool } = pg;

/* pg defaults connectionTimeoutMillis to 0, which means wait forever: under a
   saturated pool a checkout never rejects, so /api/db-health hangs instead of
   answering 503 and a readiness query has no floor of its own. Both bounds are
   stated explicitly rather than inherited. */
const CONNECTION_TIMEOUT_MILLISECONDS = 5_000;
const IDLE_TIMEOUT_MILLISECONDS = 30_000;

export function createPool(databaseConfig) {
  const pool = new Pool({
    ...databaseConfig,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MILLISECONDS,
    idleTimeoutMillis: IDLE_TIMEOUT_MILLISECONDS,
  });

  pool.on("error", (error) => {
    console.error("Unexpected PostgreSQL pool error:", error.message);
  });

  return pool;
}
