import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseCatalogCsv } from "../utils/catalogCsv.js";

const SCRIPT_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIRECTORY, "../..");
const IMPORT_ROOT = path.join(ROOT, "catalog-import");
const GENERATED = path.join(IMPORT_ROOT, "generated");
const CANDIDATE = path.join(GENERATED, "second-batch-candidate");
const SOURCE_ROWS = new Set([48, 50, 319, 320]);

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
  return `${headers.join(",")}\n${rows
    .map((row) => headers.map((header) => cell(row.values[header])).join(","))
    .join("\n")}\n`;
}

async function readCsv(filename) {
  return parseCatalogCsv(
    await readFile(path.join(GENERATED, filename), "utf8")
  );
}

export async function buildSecondCatalogBatchCandidate(
  candidateDirectory = CANDIDATE
) {
  const catalog = JSON.parse(
    await readFile(path.join(GENERATED, "catalog-normalized.json"), "utf8")
  );
  const rows = catalog.rows.filter((row) => SOURCE_ROWS.has(row.sourceRow));
  requireCondition(rows.length === 4, "Expected all four approved source rows");
  requireCondition(
    rows.every(
      (row) =>
        row.catalogStatus === "IMPORT_READY" &&
        row.proposedType === "Ready Set" &&
        !row.proposedParentGroup &&
        !row.candidateSku.startsWith("UNRESOLVED-")
    ),
    "Approved source rows are not four import-ready Ready Sets with valid SKUs"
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
  requireCondition(products.length === 4, "Expected four candidate products");
  requireCondition(
    variations.length === 0,
    "Expected zero candidate variations"
  );
  requireCondition(components.length === 0, "Expected zero component rows");
  requireCondition(accounting.length === 4, "Expected four accounting rows");

  const files = {
    "products.csv": serializeCsv(productsPreview.headers, products),
    "variations.csv": serializeCsv(variationsPreview.headers, variations),
    "set-components.csv": serializeCsv(componentsPreview.headers, components),
  };
  const manifest = {
    schemaVersion: 1,
    batch: "second-catalog-batch",
    normalizedSemanticSha256: catalog.semanticSha256,
    sourceRows: [...SOURCE_ROWS],
    counts: {
      importReadySourceRows: 4,
      products: 4,
      readySets: 4,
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
  buildSecondCatalogBatchCandidate()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
