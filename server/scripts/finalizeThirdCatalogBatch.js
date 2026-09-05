import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseCatalogCsv } from "../utils/catalogCsv.js";

const SCRIPT_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIRECTORY, "../..");
const GENERATED = path.join(ROOT, "catalog-import", "generated");
const CANDIDATE = path.join(GENERATED, "third-batch-candidate");
const SOURCE_ROWS = new Set([47, 78, 110, 192, 229, 288]);

const sha256Buffer = (value) =>
  createHash("sha256").update(value).digest("hex");

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function serializeCsv(headers, rows) {
  const cell = (value) => {
    const text = String(value ?? "");
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const data = rows
    .map((row) => headers.map((header) => cell(row.values[header])).join(","))
    .join("\n");
  return `${headers.join(",")}\n${data}${data ? "\n" : ""}`;
}

async function readCsv(filename) {
  return parseCatalogCsv(
    await readFile(path.join(GENERATED, filename), "utf8")
  );
}

export async function buildThirdCatalogBatchCandidate(
  candidateDirectory = CANDIDATE
) {
  const catalog = JSON.parse(
    await readFile(path.join(GENERATED, "catalog-normalized.json"), "utf8")
  );
  const rows = catalog.rows.filter((row) => SOURCE_ROWS.has(row.sourceRow));
  requireCondition(
    rows.length === 6,
    "Expected all six researched source rows"
  );
  requireCondition(
    rows.every(
      (row) =>
        row.catalogStatus === "IMPORT_READY" &&
        !row.proposedParentGroup &&
        !row.candidateSku.startsWith("UNRESOLVED-")
    ),
    "Researched source rows are not import-ready standalone products"
  );
  requireCondition(
    rows.filter((row) => row.proposedType === "Ready Set").length === 4 &&
      rows.filter((row) => row.proposedType === "Simple").length === 2,
    "Expected four Ready Sets and two Simple products"
  );

  const productsPreview = await readCsv("products.preview.csv");
  const variationsPreview = await readCsv("variations.preview.csv");
  const componentsPreview = await readCsv("set-components.preview.csv");
  const accountingPreview = await readCsv("preview-accounting.csv");
  const skus = new Set(rows.map((row) => row.candidateSku));
  const products = productsPreview.rows.filter((row) =>
    skus.has(row.values.product_key)
  );
  const variations = variationsPreview.rows.filter((row) =>
    skus.has(row.values.product_key)
  );
  const components = componentsPreview.rows.filter((row) =>
    skus.has(row.values.set_sku)
  );
  const accounting = accountingPreview.rows.filter((row) =>
    SOURCE_ROWS.has(Number(row.values.source_row))
  );
  requireCondition(products.length === 6, "Expected six candidate products");
  requireCondition(
    variations.length === 0,
    "Expected zero candidate variations"
  );
  requireCondition(components.length === 0, "Expected zero component rows");
  requireCondition(accounting.length === 6, "Expected six accounting rows");

  const files = {
    "products.csv": serializeCsv(productsPreview.headers, products),
    "variations.csv": serializeCsv(variationsPreview.headers, variations),
    "set-components.csv": serializeCsv(componentsPreview.headers, components),
  };
  const manifest = {
    schemaVersion: 1,
    batch: "third-catalog-batch",
    normalizedSemanticSha256: catalog.semanticSha256,
    sourceRows: [...SOURCE_ROWS],
    counts: {
      importReadySourceRows: 6,
      products: 6,
      readySets: 4,
      simpleProducts: 2,
      configurableParents: 0,
      variations: 0,
      setComponents: 0,
      images: 0,
    },
    files: Object.fromEntries(
      Object.entries(files).map(([filename, contents]) => [
        filename,
        { sha256: sha256Buffer(contents) },
      ])
    ),
    images: [],
    sourceAccounting: accounting.map((row) => row.values),
    warnings: [],
  };
  const manifestContents = `${JSON.stringify(manifest, null, 2)}\n`;
  const temporary = `${path.resolve(candidateDirectory)}.tmp`;
  await rm(temporary, { recursive: true, force: true });
  await mkdir(path.join(temporary, "images"), { recursive: true });
  try {
    await Promise.all(
      Object.entries(files).map(([filename, contents]) =>
        writeFile(path.join(temporary, filename), contents, { flag: "wx" })
      )
    );
    await writeFile(
      path.join(temporary, "candidate-manifest.json"),
      manifestContents,
      { flag: "wx" }
    );
    await rm(path.resolve(candidateDirectory), {
      recursive: true,
      force: true,
    });
    await rename(temporary, path.resolve(candidateDirectory));
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
  return {
    candidateDirectory: path.resolve(candidateDirectory),
    manifestSha256: sha256Buffer(manifestContents),
    ...manifest,
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  buildThirdCatalogBatchCandidate()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
