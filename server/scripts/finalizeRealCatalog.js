import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseCatalogCsv } from "../utils/catalogCsv.js";

const SCRIPT_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIRECTORY, "../..");
const IMPORT_ROOT = path.join(ROOT, "catalog-import");
const GENERATED = path.join(IMPORT_ROOT, "generated");
const CANDIDATE = path.join(GENERATED, "final-candidate");
const WORKBOOK = path.join(
  IMPORT_ROOT,
  "Cosmic_Beauty_Real_Catalog_Priced.xlsx"
);
const EXPECTED_WORKBOOK_SHA256 =
  "46b8c2a50768db373e499fd7634ca1435175d82423f612d21c682693a6e778cb";

async function sha256(file) {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

async function copyCsv(sourceName, destination) {
  const source = path.join(GENERATED, sourceName);
  const contents = await readFile(source, "utf8");
  await writeFile(destination, contents, { flag: "wx" });
  return parseCatalogCsv(contents);
}

async function buildRealCatalogCandidate(candidateDirectory) {
  const resolvedCandidate = path.resolve(candidateDirectory);
  requireCondition(
    (await sha256(WORKBOOK)) === EXPECTED_WORKBOOK_SHA256,
    "Authoritative workbook hash does not match the locked input"
  );

  const catalog = JSON.parse(
    await readFile(path.join(GENERATED, "catalog-normalized.json"), "utf8")
  );
  const imageManifest = JSON.parse(
    await readFile(path.join(GENERATED, "image-manifest.json"), "utf8")
  );
  const accountingCsv = parseCatalogCsv(
    await readFile(path.join(GENERATED, "preview-accounting.csv"), "utf8")
  );
  requireCondition(catalog.schemaVersion === 2, "Unsupported catalog schema");
  requireCondition(
    imageManifest.schemaVersion === 2,
    "Unsupported image schema"
  );
  requireCondition(catalog.rows.length === 248, "Expected 248 normalized rows");
  requireCondition(
    new Set(catalog.rows.map((row) => row.sourceRow)).size === 248,
    "Normalized source rows are duplicated"
  );

  const ready = catalog.rows.filter(
    (row) => row.catalogStatus === "IMPORT_READY"
  );
  requireCondition(ready.length === 94, "Expected 94 IMPORT_READY rows");
  const accounted = accountingCsv.rows.map((row) =>
    Number(row.values.source_row)
  );
  requireCondition(
    accounted.length === 94,
    "Expected 94 preview accounting rows"
  );
  requireCondition(
    new Set(accounted).size === 94 &&
      ready.every((row) => accounted.includes(row.sourceRow)),
    "Preview accounting does not match IMPORT_READY source rows"
  );

  const temporary = `${resolvedCandidate}.tmp`;
  await rm(temporary, { recursive: true, force: true });
  await mkdir(path.join(temporary, "images"), { recursive: true });
  try {
    const products = await copyCsv(
      "products.preview.csv",
      path.join(temporary, "products.csv")
    );
    const variations = await copyCsv(
      "variations.preview.csv",
      path.join(temporary, "variations.csv")
    );
    const components = await copyCsv(
      "set-components.preview.csv",
      path.join(temporary, "set-components.csv")
    );
    requireCondition(products.rows.length === 56, "Expected 56 products");
    requireCondition(variations.rows.length === 62, "Expected 62 variations");
    requireCondition(
      components.rows.length === 0,
      "Expected no Custom Set rows"
    );

    const imageByRow = new Map(
      imageManifest.records.map((record) => [record.sourceRow, record])
    );
    const imageFiles = [];
    for (const row of ready.filter(
      (item) => item.imageStatus === "IMAGE_APPROVED"
    )) {
      const image = imageByRow.get(row.sourceRow);
      requireCondition(
        image?.attachmentEligible && image.processingStatus === "STAGED",
        `Approved image for source row ${row.sourceRow} is not staged`
      );
      const stagedPath = path.resolve(ROOT, image.stagedMainPath);
      requireCondition(
        (await stat(stagedPath)).isFile(),
        `Staged image for source row ${row.sourceRow} is missing`
      );
      const owner = row.candidateSku;
      const filename = `${owner}-1.webp`;
      requireCondition(
        !imageFiles.some((item) => item.filename === filename),
        `Duplicate candidate image name: ${filename}`
      );
      const destination = path.join(temporary, "images", filename);
      await copyFile(stagedPath, destination, 1);
      imageFiles.push({
        sourceRow: row.sourceRow,
        owner,
        filename,
        sha256: await sha256(destination),
      });
    }
    requireCondition(imageFiles.length === 46, "Expected 46 approved images");

    const csvFiles = {};
    for (const filename of [
      "products.csv",
      "variations.csv",
      "set-components.csv",
    ])
      csvFiles[filename] = {
        sha256: await sha256(path.join(temporary, filename)),
      };
    const manifest = {
      schemaVersion: 1,
      workbookSha256: EXPECTED_WORKBOOK_SHA256,
      normalizedSemanticSha256: catalog.semanticSha256,
      counts: {
        sourceRows: 248,
        importReadySourceRows: 94,
        simpleSourceRows: 26,
        readySetSourceRows: 6,
        configurableSourceRows: 62,
        products: 56,
        configurableParents: 24,
        variations: 62,
        setComponents: 0,
        images: 46,
      },
      files: csvFiles,
      images: imageFiles,
      sourceAccounting: accountingCsv.rows.map((row) => row.values),
      warnings: ready
        .filter((row) => row.candidateSku.startsWith("UNRESOLVED-"))
        .map((row) => ({
          code: "UNRESOLVED_SKU_PREFIX",
          sourceRow: row.sourceRow,
          sku: row.candidateSku,
          message:
            "Canonical brand is resolved, but the generated SKU retains the unresolved brand-code prefix.",
        })),
    };
    await writeFile(
      path.join(temporary, "candidate-manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { flag: "wx" }
    );
    await rm(resolvedCandidate, { recursive: true, force: true });
    await rename(temporary, resolvedCandidate);
    return { candidateDirectory: resolvedCandidate, ...manifest };
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

export async function finalizeRealCatalog() {
  return buildRealCatalogCandidate(CANDIDATE);
}

export async function buildRealCatalogCandidateFixture(candidateDirectory) {
  return buildRealCatalogCandidate(candidateDirectory);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  finalizeRealCatalog()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
