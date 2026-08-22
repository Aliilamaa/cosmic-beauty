import pg from "pg";

const { Pool } = pg;

export function createPool(databaseConfig) {
  const pool = new Pool(databaseConfig);

  pool.on("error", (error) => {
    console.error("Unexpected PostgreSQL pool error:", error.message);
  });

  return pool;
}
