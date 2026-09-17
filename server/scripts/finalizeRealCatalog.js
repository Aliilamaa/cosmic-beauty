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
const FROZEN_MEMBERSHIP = path.join(
  ROOT,
  "server",
  "config",
  "frozenCatalogMembership.json"
);

/* The owner-approved taxonomy reconciliation. The research pass parked seven
   cross-category gift sets under a generic "Beauty > Sets & Kits", which would
   introduce a sixth top-level root outside the approved five. Six are makeup
   sets; the seventh is The Ordinary's lip-and-lash duo, which is treatment-led.
   Nothing but category_path changes, and no product leaves the frozen set. */
const BEAUTY_RECONCILIATION = new Map([
  ["TO-THE-LIP-LASH-SET", "Skincare / Sets & Kits"],
  ["SEPH-FAV-SUMMER-ESSENTIALS-ON-THE-GO-VALUE-SET", "Makeup / Sets & Kits"],
  ["SEPH-FAV-CLEAN-ME-UP-KIT-MAKEUP-VALUE-SET", "Makeup / Sets & Kits"],
  ["SEPH-FAV-VACAY-ALL-DAY-BEAUTY-VALUE-SET", "Makeup / Sets & Kits"],
  ["SEPH-FAV-COZY-CLEAN-MAKEUP-VALUE-SET", "Makeup / Sets & Kits"],
  ["HUDA-MINI-BLUR-SET-DUO", "Makeup / Sets & Kits"],
  ["SAIE-GLOW-BESTSELLERS-KIT", "Makeup / Sets & Kits"],
]);
const RECONCILED_PATH = "Beauty / Sets & Kits";

function serializeCatalogCsv(headers, rows) {
  const escape = (value) => {
    const text = value ?? "";
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return `${[
    headers.join(","),
    ...rows.map((row) =>
      headers.map((header) => escape(row.values[header])).join(",")
    ),
  ].join("\n")}\n`;
}

/* Rewrites only the seven reconciled category paths. Re-serialising through the
   project's own parser keeps every other field byte-equivalent in value, and
   the round-trip is asserted below rather than assumed. */
function reconcileProductCategories(parsed) {
  let rewritten = 0;
  for (const row of parsed.rows) {
    const replacement = BEAUTY_RECONCILIATION.get(row.values.product_key);
    if (row.values.category_path !== RECONCILED_PATH) continue;
    requireCondition(
      Boolean(replacement),
      `Unmapped ${RECONCILED_PATH} row: ${row.values.product_key}`
    );
    row.values.category_path = replacement;
    rewritten += 1;
  }
  requireCondition(
    rewritten === BEAUTY_RECONCILIATION.size,
    `Expected ${BEAUTY_RECONCILIATION.size} reconciled category paths, rewrote ${rewritten}`
  );
  requireCondition(
    !parsed.rows.some((row) => row.values.category_path === RECONCILED_PATH),
    "A Beauty path survived reconciliation"
  );
  requireCondition(
    !parsed.rows.some(
      (row) => row.values.category_path.split("/")[0].trim() === "Beauty"
    ),
    "No Beauty root may remain"
  );
  return parsed;
}

function buildTaxonomy(productRows) {
  const brands = [
    ...new Set(productRows.map((row) => row.values.brand.trim())),
  ].sort((left, right) => left.localeCompare(right));
  const nodes = new Map();
  for (const row of productRows) {
    const segments = row.values.category_path
      .split("/")
      .map((segment) => segment.trim());
    for (let depth = 1; depth <= segments.length; depth += 1) {
      const nodePath = segments.slice(0, depth).join(" / ");
      if (!nodes.has(nodePath))
        nodes.set(nodePath, {
          path: nodePath,
          name: segments[depth - 1],
          parentPath:
            depth === 1 ? null : segments.slice(0, depth - 1).join(" / "),
          depth,
        });
    }
  }
  /* Parents before children, so the later production creation step can apply
     the list top to bottom against a RESTRICT parent_id. */
  const categories = [...nodes.values()].sort(
    (left, right) =>
      left.depth - right.depth || left.path.localeCompare(right.path)
  );
  return { brands, categories };
}

async function sha256(file) {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

async function copyCsv(sourceName, destination, transform = null) {
  const source = path.join(GENERATED, sourceName);
  const contents = await readFile(source, "utf8");
  if (!transform) {
    await writeFile(destination, contents, { flag: "wx" });
    return parseCatalogCsv(contents);
  }
  const parsed = transform(parseCatalogCsv(contents));
  const serialized = serializeCatalogCsv(parsed.headers, parsed.rows);
  await writeFile(destination, serialized, { flag: "wx" });
  const reparsed = parseCatalogCsv(serialized);
  /* The rewrite must change the seven category paths and nothing else. */
  requireCondition(
    reparsed.rows.length === parsed.rows.length &&
      reparsed.rows.every((row, index) =>
        parsed.headers.every(
          (header) => row.values[header] === parsed.rows[index].values[header]
        )
      ),
    `${sourceName} did not survive its round trip unchanged`
  );
  return reparsed;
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

  /* The frozen lock, not the status field, is the authority on membership: a
     later re-run of the research scripts cannot readmit an excluded row or drop
     an approved one without failing here first. */
  const frozen = JSON.parse(await readFile(FROZEN_MEMBERSHIP, "utf8"));
  requireCondition(
    frozen.normalizedSemanticSha256 === catalog.semanticSha256,
    "Frozen membership was locked against a different normalization"
  );
  requireCondition(
    frozen.workbookSha256 === EXPECTED_WORKBOOK_SHA256,
    "Frozen membership was locked against a different workbook"
  );
  const frozenRows = new Set(frozen.importReadySourceRows);
  requireCondition(
    frozenRows.size === frozen.importReadySourceRows.length,
    "Frozen membership contains duplicate source rows"
  );
  requireCondition(frozenRows.size === 131, "Expected 131 frozen source rows");

  const ready = catalog.rows.filter(
    (row) => row.catalogStatus === "IMPORT_READY"
  );
  requireCondition(ready.length === 131, "Expected 131 IMPORT_READY rows");
  const readyRows = new Set(ready.map((row) => row.sourceRow));
  requireCondition(
    readyRows.size === frozenRows.size &&
      [...frozenRows].every((sourceRow) => readyRows.has(sourceRow)),
    "IMPORT_READY rows do not match the frozen membership exactly"
  );
  /* Explicit and redundant on purpose: these three are the permanently blocked
     rows, and their absence is the single check most worth stating outright. */
  for (const blocked of frozen.excluded.blocked)
    requireCondition(
      !readyRows.has(blocked),
      `Blocked source row ${blocked} entered the candidate`
    );
  requireCondition(
    !catalog.rows.some(
      (row) =>
        readyRows.has(row.sourceRow) &&
        (row.catalogStatus === "NEEDS_REVIEW" ||
          row.catalogStatus === "BLOCKED")
    ),
    "A NEEDS_REVIEW or BLOCKED row entered the candidate"
  );
  requireCondition(
    catalog.rows.filter((row) => row.catalogStatus === "NEEDS_REVIEW")
      .length === frozen.excluded.needsReview,
    "NEEDS_REVIEW accounting does not match the frozen lock"
  );
  requireCondition(
    !ready.some((row) => String(row.candidateSku).startsWith("UNRESOLVED-")),
    "A placeholder UNRESOLVED- SKU reached the candidate"
  );

  const accounted = accountingCsv.rows.map((row) =>
    Number(row.values.source_row)
  );
  requireCondition(
    accounted.length === 131,
    "Expected 131 preview accounting rows"
  );
  requireCondition(
    new Set(accounted).size === 131 &&
      ready.every((row) => accounted.includes(row.sourceRow)),
    "Preview accounting does not match IMPORT_READY source rows"
  );

  const temporary = `${resolvedCandidate}.tmp`;
  await rm(temporary, { recursive: true, force: true });
  await mkdir(path.join(temporary, "images"), { recursive: true });
  try {
    const products = await copyCsv(
      "products.preview.csv",
      path.join(temporary, "products.csv"),
      reconcileProductCategories
    );
    const variations = await copyCsv(
      "variations.preview.csv",
      path.join(temporary, "variations.csv")
    );
    const components = await copyCsv(
      "set-components.preview.csv",
      path.join(temporary, "set-components.csv")
    );
    requireCondition(products.rows.length === 93, "Expected 93 products");
    requireCondition(variations.rows.length === 62, "Expected 62 variations");
    requireCondition(
      components.rows.length === 0,
      "Expected no Custom Set rows"
    );

    /* Neither gate exists in the importer: it checks product_key and SKU
       collisions but never (brand, name), and slug collisions are silently
       auto-resolved downstream, so two near-identical products would import as
       two rows rather than failing. */
    const identities = new Set();
    for (const row of products.rows) {
      const identity = `${row.values.brand.trim().toLowerCase()}::${row.values.product_name.trim().toLowerCase()}`;
      requireCondition(
        !identities.has(identity),
        `Duplicate product identity: ${row.values.brand} / ${row.values.product_name}`
      );
      identities.add(identity);
    }
    const skus = new Set();
    for (const sku of [
      ...products.rows.map((row) => row.values.sku),
      ...variations.rows.map((row) => row.values.variation_sku),
    ]) {
      const value = String(sku ?? "").trim();
      if (!value) continue;
      requireCondition(!skus.has(value), `Duplicate SKU: ${value}`);
      requireCondition(
        !value.startsWith("UNRESOLVED-"),
        `Placeholder SKU: ${value}`
      );
      skus.add(value);
    }
    requireCondition(
      skus.size === 131,
      `Expected 131 SKUs, found ${skus.size}`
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

    /* The taxonomy the import depends on, emitted with the bundle and hashed
       into the manifest so it cannot drift from the products that reference
       it. Depth is whatever the frozen paths use -- migration 019 lifted the
       old two-level limit, so nothing here caps or flattens the tree. */
    const taxonomy = buildTaxonomy(products.rows);
    await writeFile(
      path.join(temporary, "taxonomy.json"),
      `${JSON.stringify(taxonomy, null, 2)}\n`,
      { flag: "wx" }
    );

    const csvFiles = {};
    for (const filename of [
      "products.csv",
      "variations.csv",
      "set-components.csv",
      "taxonomy.json",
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
        importReadySourceRows: 131,
        simpleSourceRows: 40,
        readySetSourceRows: 29,
        configurableSourceRows: 62,
        products: 93,
        configurableParents: 24,
        variations: 62,
        setComponents: 0,
        images: imageFiles.length,
        brands: taxonomy.brands.length,
        categoryNodes: taxonomy.categories.length,
        categoryPaths: new Set(
          products.rows.map((row) => row.values.category_path)
        ).size,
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
