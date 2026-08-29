import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPool } from "../config/db.js";
import { loadConfig } from "../config/env.js";
import {
  createCatalogImportService,
  CatalogImportError,
} from "../services/catalogImportService.js";
import { createLocalImageStorageAdapter } from "../services/localImageStorageAdapter.js";

export function parseCatalogImportArguments(arguments_) {
  const result = { dryRun: false, actorUsername: null, input: null };
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === "--dry-run") result.dryRun = true;
    else if (["--actor-username", "--input"].includes(argument)) {
      const value = arguments_[index + 1];
      if (!value || value.startsWith("--"))
        throw new Error(`${argument} requires a value`);
      const key = argument === "--input" ? "input" : "actorUsername";
      if (result[key] !== null)
        throw new Error(`${argument} may be provided only once`);
      result[key] = value;
      index += 1;
    } else if (argument === "--help") result.help = true;
    else throw new Error(`Unknown argument: ${argument}`);
  }
  if (!result.dryRun && !result.actorUsername && !result.help)
    throw new Error("A real import requires --actor-username <username>");
  return result;
}

const usage = `Usage:
  npm.cmd run catalog:import --prefix server -- --dry-run [--input <directory>]
  npm.cmd run catalog:import --prefix server -- --actor-username <username> [--input <directory>]`;

export async function runCatalogImport(arguments_ = process.argv.slice(2)) {
  const flags = parseCatalogImportArguments(arguments_);
  if (flags.help) {
    console.log(usage);
    return;
  }
  const config = loadConfig(),
    pool = createPool(config.database);
  const defaultInput = fileURLToPath(
    new URL("../../catalog-import/", import.meta.url)
  );
  const inputDirectory = path.resolve(flags.input ?? defaultInput);
  try {
    const imageStorage = flags.dryRun
      ? null
      : createLocalImageStorageAdapter({
          rootDirectory: config.catalog.imageStorageDirectory,
        });
    if (imageStorage) await imageStorage.initialize();
    const importer = createCatalogImportService({ pool, imageStorage });
    const summary = flags.dryRun
      ? await importer.dryRun({ inputDirectory })
      : await importer.importCatalog({
          inputDirectory,
          actorUsername: flags.actorUsername,
        });
    console.log(
      `${flags.dryRun ? "Dry run valid" : "Import complete"}: ${summary.products} products, ${summary.variations} variations, ${summary.images} images, ${summary.customSets} custom sets.`
    );
  } finally {
    await pool.end();
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  runCatalogImport().catch((error) => {
    console.error(error.message);
    if (error instanceof CatalogImportError)
      for (const item of error.errors)
        console.error(
          `${item.file}${item.row ? `:${item.row}` : ""}: ${item.message}`
        );
    process.exitCode = 1;
  });
}
