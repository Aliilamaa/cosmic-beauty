import "dotenv/config";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPool } from "../config/db.js";
import { loadCatalogImportConfig, loadDatabaseConfig } from "../config/env.js";
import {
  createCatalogImportService,
  CatalogImportError,
} from "../services/catalogImportService.js";
import { S3Client } from "@aws-sdk/client-s3";
import { createLocalImageStorageAdapter } from "../services/localImageStorageAdapter.js";
import { createR2ImageStorageAdapters } from "../services/r2ImageStorageAdapter.js";
import { verifyCatalogImportBundle } from "../utils/catalogImportBundle.js";

function createCatalogImageStorage(config) {
  if (config.imageStorage.provider === "r2")
    return createR2ImageStorageAdapters({
      client: new S3Client({
        region: config.imageStorage.region,
        endpoint: config.imageStorage.endpoint,
        credentials: {
          accessKeyId: config.imageStorage.accessKeyId,
          secretAccessKey: config.imageStorage.secretAccessKey,
        },
        maxAttempts: config.imageStorage.maxAttempts,
      }),
      bucket: config.imageStorage.bucket,
      timeoutMilliseconds: config.imageStorage.operationTimeoutMilliseconds,
    }).catalog;
  return createLocalImageStorageAdapter({
    rootDirectory: config.catalog.imageStorageDirectory,
  });
}

const EXPECTED_DEVELOPMENT_DATABASE = "cosmic_beauty";

function dryRunReportPath() {
  return fileURLToPath(
    new URL(
      "../../catalog-import/generated/catalog-dry-run-report.json",
      import.meta.url
    )
  );
}

async function writeDryRunReport(report) {
  await writeFile(dryRunReportPath(), `${JSON.stringify(report, null, 2)}\n`);
}

async function readCandidateManifest(inputDirectory) {
  return readFile(path.join(inputDirectory, "candidate-manifest.json"), "utf8")
    .then(JSON.parse)
    .catch((error) => (error.code === "ENOENT" ? null : Promise.reject(error)));
}

export function parseCatalogImportArguments(arguments_) {
  const result = {
    dryRun: false,
    actorUsername: null,
    input: null,
    expectedDatabase: null,
    expectedRole: null,
    expectedEnvironment: null,
    expectedManifestSha256: null,
  };
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === "--dry-run") result.dryRun = true;
    else if (
      [
        "--actor-username",
        "--input",
        "--expected-database",
        "--expected-role",
        "--expected-environment",
        "--expected-manifest-sha256",
      ].includes(argument)
    ) {
      const value = arguments_[index + 1];
      if (!value || value.startsWith("--"))
        throw new Error(`${argument} requires a value`);
      const key = {
        "--actor-username": "actorUsername",
        "--input": "input",
        "--expected-database": "expectedDatabase",
        "--expected-role": "expectedRole",
        "--expected-environment": "expectedEnvironment",
        "--expected-manifest-sha256": "expectedManifestSha256",
      }[argument];
      if (result[key] !== null)
        throw new Error(`${argument} may be provided only once`);
      result[key] = value;
      index += 1;
    } else if (argument === "--help") result.help = true;
    else throw new Error(`Unknown argument: ${argument}`);
  }
  if (!result.dryRun && !result.help)
    for (const [key, flag] of [
      ["actorUsername", "--actor-username"],
      ["expectedDatabase", "--expected-database"],
      ["expectedRole", "--expected-role"],
      ["expectedEnvironment", "--expected-environment"],
      ["expectedManifestSha256", "--expected-manifest-sha256"],
    ])
      if (!result[key])
        throw new Error(`A real import requires ${flag} <value>`);
  return result;
}

const usage = `Usage:
  npm.cmd run catalog:import --prefix server -- --dry-run [--input <directory>]
  npm.cmd run catalog:import --prefix server -- --actor-username <username> --expected-environment <environment> --expected-database <database> --expected-role <role> --expected-manifest-sha256 <sha256> [--input <directory>]`;

export async function runCatalogImport(arguments_ = process.argv.slice(2)) {
  const flags = parseCatalogImportArguments(arguments_);
  if (flags.help) {
    console.log(usage);
    return;
  }
  const config = flags.dryRun
    ? loadDatabaseConfig()
    : loadCatalogImportConfig();
  if (
    !flags.dryRun &&
    (config.nodeEnvironment !== flags.expectedEnvironment ||
      config.database.database !== flags.expectedDatabase ||
      config.database.user !== flags.expectedRole)
  )
    throw new Error(
      "Real import configuration does not match explicit expectations"
    );
  if (
    flags.dryRun &&
    (config.nodeEnvironment !== "development" ||
      config.database.database !== EXPECTED_DEVELOPMENT_DATABASE)
  )
    throw new Error(
      "Catalog dry run requires the expected Cosmic Beauty development database"
    );
  const pool = createPool(config.database);
  const defaultInput = fileURLToPath(
    new URL("../../catalog-import/", import.meta.url)
  );
  const inputDirectory = path.resolve(flags.input ?? defaultInput);
  try {
    if (!flags.dryRun) {
      await verifyCatalogImportBundle({
        inputDirectory,
        expectedManifestSha256: flags.expectedManifestSha256,
      });
      const identity = (
        await pool.query("SELECT current_database() database,current_user role")
      ).rows[0];
      if (
        identity.database !== flags.expectedDatabase ||
        identity.role !== flags.expectedRole
      )
        throw new Error(
          "Connected database identity does not match explicit expectations"
        );
    }
    const candidateManifest = flags.dryRun
      ? await readCandidateManifest(inputDirectory)
      : null;
    /* Mirrors the adapter selection in server.js so the importer writes image
       derivatives to whatever storage the environment already declares. A
       deployed import therefore reaches R2 rather than the importing machine's
       disk, which would leave product_images rows pointing at keys the site
       cannot serve. */
    const imageStorage = flags.dryRun
      ? null
      : createCatalogImageStorage(config);
    if (imageStorage) await imageStorage.initialize();
    const importer = createCatalogImportService({ pool, imageStorage });
    let summary;
    try {
      summary = flags.dryRun
        ? await importer.dryRun({
            inputDirectory,
            expectedDatabase: EXPECTED_DEVELOPMENT_DATABASE,
          })
        : await importer.importCatalog({
            inputDirectory,
            actorUsername: flags.actorUsername,
          });
    } catch (error) {
      if (flags.dryRun)
        await writeDryRunReport({
          generatedAt: new Date().toISOString(),
          inputDirectory,
          result: "INVALID",
          message: error.message,
          errors:
            error instanceof CatalogImportError ? error.errors : undefined,
          databaseSafety: error.dryRunSafety ?? null,
          candidateManifest,
        });
      throw error;
    }
    if (flags.dryRun) {
      const report = {
        generatedAt: new Date().toISOString(),
        inputDirectory,
        result: "VALID",
        candidateManifest,
        ...summary,
      };
      await writeDryRunReport(report);
      console.log(JSON.stringify(report, null, 2));
    } else
      console.log(
        `Import complete: ${summary.products} products, ${summary.variations} variations, ${summary.images} images, ${summary.customSets} custom sets.`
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
