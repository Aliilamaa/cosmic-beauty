import { fileURLToPath } from "node:url";
import { config as loadEnvironment } from "dotenv";
import { runner } from "node-pg-migrate";
import { loadMigrationDatabaseConfig } from "../config/env.js";

const direction = process.argv[2];

if (!["up", "down"].includes(direction)) {
  console.error("Migration direction must be 'up' or 'down'.");
  process.exit(1);
}

loadEnvironment();
const config = loadMigrationDatabaseConfig();
const migrationsDirectory = fileURLToPath(
  new URL("../db/migrations", import.meta.url)
);

await runner({
  databaseUrl: config.database,
  dir: migrationsDirectory,
  migrationsTable: "pgmigrations",
  direction,
  count: direction === "down" ? 1 : undefined,
  checkOrder: true,
  verbose: true,
});
