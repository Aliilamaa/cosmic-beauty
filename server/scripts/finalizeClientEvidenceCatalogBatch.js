import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseCatalogCsv } from "../utils/catalogCsv.js";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const GENERATED = path.join(ROOT, "catalog-import", "generated");
const CANDIDATE = path.join(GENERATED, "client-evidence-large-candidate");
const EVIDENCE =
  "C:\\CB\\complete-v2\\CosmicBeauty-client-evidence-complete-v2\\CosmicBeauty-client-evidence-complete-v2";
const SOURCE_ROWS = [
  9, 34, 41, 54, 56, 59, 65, 73, 81, 82, 83, 87, 88, 89, 105, 127, 142, 144,
  211, 213, 231, 238, 239,
];
const IMAGE_INDEX = new Map([
  [9, 106],
  [34, 6],
  [41, 8],
  [54, 12],
  [56, 11],
  [59, 4],
  [65, 3],
  [73, 31],
  [81, 37],
  [82, 40],
  [83, 28],
  [87, 47],
  [88, 49],
  [89, 64],
  [105, 20],
  [127, 108],
  [142, 107],
  [144, 71],
  [211, 122],
  [213, 127],
  [231, 96],
  [238, 90],
  [239, 95],
]);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const requireCondition = (condition, message) => {
  if (!condition) throw new Error(message);
};
const cell = (value) =>
  /[",\r\n]/.test(String(value ?? ""))
    ? `"${String(value ?? "").replaceAll('"', '""')}"`
    : String(value ?? "");
const serialize = (headers, rows) =>
  `${headers.join(",")}\n${rows.map((row) => headers.map((header) => cell(row.values[header])).join(",")).join("\n")}${rows.length ? "\n" : ""}`;
const readCsv = async (filename) =>
  parseCatalogCsv(await readFile(path.join(GENERATED, filename), "utf8"));

export async function buildClientEvidenceCandidate(
  candidateDirectory = CANDIDATE
) {
  const catalog = JSON.parse(
    await readFile(path.join(GENERATED, "catalog-normalized.json"), "utf8")
  );
  const selected = catalog.rows.filter((row) =>
    SOURCE_ROWS.includes(row.sourceRow)
  );
  requireCondition(
    selected.length === SOURCE_ROWS.length &&
      selected.every(
        (row) =>
          row.catalogStatus === "IMPORT_READY" && !row.proposedParentGroup
      ),
    "Client-evidence rows are not all import-ready standalone products"
  );
  const productsPreview = await readCsv("products.preview.csv");
  const variationsPreview = await readCsv("variations.preview.csv");
  const componentsPreview = await readCsv("set-components.preview.csv");
  const accountingPreview = await readCsv("preview-accounting.csv");
  const skus = new Set(selected.map((row) => row.candidateSku));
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
    SOURCE_ROWS.includes(Number(row.values.source_row))
  );
  requireCondition(
    products.length === 23 &&
      variations.length === 0 &&
      components.length === 0 &&
      accounting.length === 23,
    "Unexpected candidate accounting"
  );
  const files = {
    "products.csv": serialize(productsPreview.headers, products),
    "variations.csv": serialize(variationsPreview.headers, variations),
    "set-components.csv": serialize(componentsPreview.headers, components),
  };
  const mapping = parseCatalogCsv(
    await readFile(path.join(EVIDENCE, "image-mapping.csv"), "utf8")
  );
  const imageRecords = [];
  for (const row of selected) {
    const index = IMAGE_INDEX.get(row.sourceRow);
    const mapped = mapping.rows.find(
      (item) => Number(item.values.image_index) === index
    );
    requireCondition(
      mapped &&
        mapped.values.source_row === String(row.sourceRow) &&
        mapped.values.storefront_candidate === "yes" &&
        !mapped.values.duplicate_of_index,
      `Unsafe image mapping for row ${row.sourceRow}`
    );
    const sourcePath = path.join(EVIDENCE, mapped.values.sorted_path);
    const bytes = await readFile(sourcePath);
    requireCondition(
      sha256(bytes) === mapped.values.sha256,
      `Image hash mismatch for row ${row.sourceRow}`
    );
    imageRecords.push({
      sourceRow: row.sourceRow,
      owner: row.candidateSku,
      filename: `${row.candidateSku}-1.jpeg`,
      sha256: sha256(bytes),
      sourcePath,
    });
  }
  const manifestImages = imageRecords.map((record) => ({
    sourceRow: record.sourceRow,
    owner: record.owner,
    filename: record.filename,
    sha256: record.sha256,
  }));
  const manifest = {
    schemaVersion: 1,
    batch: "client-evidence-large",
    normalizedSemanticSha256: catalog.semanticSha256,
    sourceRows: SOURCE_ROWS,
    counts: {
      importReadySourceRows: 23,
      products: 23,
      readySets: selected.filter((row) => row.proposedType === "Ready Set")
        .length,
      simpleProducts: selected.filter((row) => row.proposedType === "Simple")
        .length,
      configurableParents: 0,
      variations: 0,
      setComponents: 0,
      images: imageRecords.length,
    },
    files: Object.fromEntries(
      Object.entries(files).map(([filename, contents]) => [
        filename,
        { sha256: sha256(contents) },
      ])
    ),
    images: manifestImages,
    sourceAccounting: accounting.map((row) => row.values),
    warnings: [],
  };
  requireCondition(
    manifest.counts.readySets === 14 && manifest.counts.simpleProducts === 9,
    "Unexpected product type counts"
  );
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
    await Promise.all(
      imageRecords.map((record) =>
        copyFile(
          record.sourcePath,
          path.join(temporary, "images", record.filename)
        )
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
    manifestSha256: sha256(manifestContents),
    ...manifest,
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  buildClientEvidenceCandidate()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
