import "dotenv/config";
import { runner } from "node-pg-migrate";

const direction = process.argv[2];

if (!["up", "down"].includes(direction)) {
  console.error("Migration direction must be 'up' or 'down'.");
  process.exit(1);
}

await runner({
  databaseUrl: {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  },

  dir: "db/migrations",
  migrationsTable: "pgmigrations",
  direction,
  count: direction === "down" ? 1 : undefined,
  checkOrder: true,
  verbose: true,
});
