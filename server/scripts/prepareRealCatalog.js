import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readAuthoritativeCatalogWorkbook } from "../utils/catalogWorkbook.js";
import { downloadRemoteImage } from "../utils/remoteImageDownloader.js";
import {
  normalizeCatalogRows,
  semanticManifestHash,
  variantGroups,
} from "../utils/realCatalogNormalization.js";
import { processProductImage } from "../utils/imageProcessing.js";
import sharp from "sharp";

const SCRIPT_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIRECTORY, "../..");
const IMPORT_ROOT = path.join(ROOT, "catalog-import");
const GENERATED = path.join(IMPORT_ROOT, "generated");
const WORKBOOK = path.join(
  IMPORT_ROOT,
  "Cosmic_Beauty_Real_Catalog_Priced.xlsx"
);

function csvCell(value) {
  const text = Array.isArray(value) ? value.join("; ") : String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function csv(columns, rows) {
  return `${columns.join(",")}\n${rows.map((row) => columns.map((column) => csvCell(row[column])).join(",")).join("\n")}\n`;
}

async function readResearch(rows) {
  const file = path.join(GENERATED, "image-research.json");
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    const records = Array.isArray(parsed) ? parsed : parsed.records;
    return new Map(records.map((record) => [Number(record.sourceRow), record]));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const records = rows.map((row) => ({
      sourceRow: row.sourceRow,
      originalName: row.originalName,
      canonicalBrand: "",
      canonicalProductName: "",
      productPageUrl: "",
      imageUrl: "",
      sourceDomain: "",
      confidence: "NEEDS REVIEW",
      researchAttempted: false,
      researchNotes: "Research not yet recorded",
      image: null,
    }));
    await writeFile(
      file,
      `${JSON.stringify({ schemaVersion: 1, records }, null, 2)}\n`
    );
    return new Map(records.map((record) => [record.sourceRow, record]));
  }
}

async function readExistingNormalizedCatalog() {
  try {
    return JSON.parse(
      await readFile(path.join(GENERATED, "catalog-normalized.json"), "utf8")
    );
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function reuseApprovedStaging(rows, existing) {
  const existingByRow = new Map(
    (existing?.rows ?? []).map((row) => [row.sourceRow, row])
  );
  for (const row of rows) {
    const prior = existingByRow.get(row.sourceRow);
    if (
      row.imageStatus === "IMAGE_APPROVED" &&
      prior?.imageStatus === "IMAGE_APPROVED" &&
      prior.imageUrl === row.imageUrl &&
      prior.image?.processingStatus === "STAGED"
    )
      row.image = structuredClone(prior.image);
  }
}

async function stageImages(rows, runId) {
  const root = path.join(IMPORT_ROOT, "staging", runId);
  const imageCache = new Map();
  await mkdir(root, { recursive: true });
  for (const row of rows.filter(
    (item) => item.imageStatus === "IMAGE_APPROVED" && item.imageUrl
  )) {
    try {
      if (!imageCache.has(row.imageUrl))
        imageCache.set(
          row.imageUrl,
          (async () => {
            const downloaded = await downloadRemoteImage(row.imageUrl);
            const processed = await processProductImage(downloaded.buffer, {
              declaredMimeType: downloaded.contentType,
            });
            const metadata = await sharp(downloaded.buffer).metadata();
            return { downloaded, processed, metadata };
          })()
        );
      const { downloaded, processed, metadata } = await imageCache.get(
        row.imageUrl
      );
      const directory = path.join(root, String(row.sourceRow));
      await mkdir(directory, { recursive: true });
      const extension = new Map([
        ["image/jpeg", "jpg"],
        ["image/png", "png"],
        ["image/webp", "webp"],
      ]).get(downloaded.contentType);
      const originalPath = path.join(directory, `original.${extension}`);
      const mainPath = path.join(directory, "main.webp");
      const thumbnailPath = path.join(directory, "thumbnail.webp");
      await Promise.all([
        writeFile(originalPath, downloaded.buffer, { flag: "wx" }),
        writeFile(mainPath, processed.main.buffer, { flag: "wx" }),
        writeFile(thumbnailPath, processed.thumbnail.buffer, { flag: "wx" }),
      ]);
      row.image = {
        originalUrl: row.imageUrl,
        finalUrl: downloaded.finalUrl,
        contentType: downloaded.contentType,
        originalByteSize: downloaded.byteSize,
        sha256: downloaded.sha256,
        dimensions: { width: metadata.width, height: metadata.height },
        stagedOriginalPath: path
          .relative(ROOT, originalPath)
          .replaceAll("\\", "/"),
        stagedMainPath: path.relative(ROOT, mainPath).replaceAll("\\", "/"),
        stagedThumbnailPath: path
          .relative(ROOT, thumbnailPath)
          .replaceAll("\\", "/"),
        main: {
          width: processed.main.width,
          height: processed.main.height,
          byteSize: processed.main.byteSize,
        },
        thumbnail: {
          width: processed.thumbnail.width,
          height: processed.thumbnail.height,
          byteSize: processed.thumbnail.byteSize,
        },
        processingStatus: "STAGED",
        rejectionReason: "",
      };
    } catch (error) {
      row.image = {
        processingStatus: "REJECTED",
        rejectionReason: `${error.code ?? "IMAGE_ERROR"}: ${error.message}`,
      };
      row.imageStatus = "IMAGE_REVIEW";
      row.imageReasonCodes.push("IMAGE_STAGING_REJECTED");
    }
  }
  return root;
}

function reviewRow(row) {
  return {
    source_row: row.sourceRow,
    original_name: row.originalName,
    supplied_price_usd: row.suppliedPriceUsd,
    supplied_quantity: row.suppliedQuantity ?? "",
    canonical_brand: row.canonicalBrand,
    canonical_product_name: row.canonicalProductName,
    proposed_type: row.proposedType,
    proposed_parent_group: row.proposedParentGroup,
    option_name: row.optionName,
    option_value: row.optionValue,
    proposed_category_path: row.proposedCategoryPath,
    candidate_sku: row.candidateSku,
    product_page_url: row.productPageUrl,
    image_url: row.imageUrl,
    source_domain: row.sourceDomain,
    confidence: row.confidence,
    image_variant_match: row.imageVariantMatch,
    variant_evidence_status: row.variantEvidenceStatus,
    ready_set_status: row.readySetStatus,
    component_status: row.componentStatus,
    documented_components: row.setComponents,
    catalog_status: row.catalogStatus,
    image_status: row.imageStatus,
    catalog_reason_codes: row.catalogReasonCodes,
    image_reason_codes: row.imageReasonCodes,
    issues: row.issues,
    research_notes: row.researchNotes,
  };
}

async function writeArtifacts(workbook, rows, runId) {
  const reviewColumns = Object.keys(reviewRow(rows[0]));
  await writeFile(
    path.join(GENERATED, "catalog-review.csv"),
    csv(reviewColumns, rows.map(reviewRow))
  );
  await writeFile(
    path.join(GENERATED, "variant-group-review.csv"),
    csv(
      [
        "group_key",
        "canonical_product_name",
        "option_name",
        "source_rows",
        "included_source_rows",
        "omitted_source_rows",
        "omitted_reasons",
        "approval",
      ],
      variantGroups().map((group) => {
        const groupRows = rows.filter((row) =>
          group.sourceRows.includes(row.sourceRow)
        );
        const included = groupRows.filter(
          (row) => row.catalogStatus === "IMPORT_READY"
        );
        const omitted = groupRows.filter(
          (row) => row.catalogStatus !== "IMPORT_READY"
        );
        return {
          group_key: group.key,
          canonical_product_name: group.canonicalProductName,
          option_name: group.optionName,
          source_rows: group.sourceRows.join("|"),
          included_source_rows: included.map((row) => row.sourceRow).join("|"),
          omitted_source_rows: omitted.map((row) => row.sourceRow).join("|"),
          omitted_reasons: omitted
            .map(
              (row) =>
                `${row.sourceRow}:${row.catalogStatus}:${row.catalogReasonCodes.join("+")}`
            )
            .join("|"),
          approval: group.approval,
        };
      })
    )
  );
  const brands = new Map();
  for (const row of rows) {
    const key = row.canonicalBrand || "UNRESOLVED";
    const brand = brands.get(key) ?? {
      canonical_brand: key,
      source_name_examples: [],
      row_count: 0,
      status: row.canonicalBrand ? "PROPOSED" : "NEEDS_REVIEW",
    };
    brand.row_count += 1;
    if (brand.source_name_examples.length < 5)
      brand.source_name_examples.push(row.originalName);
    brands.set(key, brand);
  }
  const brandRows = [...brands.values()]
    .sort((a, b) => a.canonical_brand.localeCompare(b.canonical_brand))
    .map((brand) => ({
      ...brand,
      source_name_examples: brand.source_name_examples.join(" | "),
    }));
  await writeFile(
    path.join(GENERATED, "brand-review.csv"),
    csv(
      ["canonical_brand", "source_name_examples", "row_count", "status"],
      brandRows
    )
  );
  const categories = [...new Set(rows.map((row) => row.proposedCategoryPath))]
    .sort()
    .map((category_path) => ({
      category_path,
      status:
        category_path === "Needs Category Review" ? "NEEDS_REVIEW" : "PROPOSED",
    }));
  await writeFile(
    path.join(GENERATED, "category-review.csv"),
    csv(["category_path", "status"], categories)
  );
  await writeFile(
    path.join(GENERATED, "image-manifest.json"),
    `${JSON.stringify(
      {
        schemaVersion: 2,
        records: rows.map((row) => ({
          sourceRow: row.sourceRow,
          product: row.canonicalProductName,
          productPageUrl: row.productPageUrl,
          originalDirectImageUrl: row.imageUrl,
          finalUrl: row.image?.finalUrl ?? "",
          sourceDomain: row.sourceDomain,
          confidence: row.confidence,
          imageVariantMatch: row.imageVariantMatch,
          contentType: row.image?.contentType ?? "",
          originalByteSize: row.image?.originalByteSize ?? null,
          sha256: row.image?.sha256 ?? "",
          dimensions: row.image?.dimensions ?? null,
          stagedOriginalPath: row.image?.stagedOriginalPath ?? "",
          stagedMainPath: row.image?.stagedMainPath ?? "",
          stagedThumbnailPath: row.image?.stagedThumbnailPath ?? "",
          imageStatus: row.imageStatus,
          imageReasonCodes: row.imageReasonCodes,
          attachmentEligible:
            row.imageStatus === "IMAGE_APPROVED" &&
            row.image?.processingStatus === "STAGED",
          processingStatus:
            row.image?.processingStatus ??
            (row.imageUrl ? "NOT_STAGED" : "NO_APPROVED_IMAGE"),
          rejectionReason: row.image?.rejectionReason ?? "",
        })),
      },
      null,
      2
    )}\n`
  );
  for (const [filename, filtered] of [
    [
      "blocked-items.csv",
      rows.filter((row) => row.catalogStatus === "BLOCKED"),
    ],
    [
      "medium-confidence.csv",
      rows.filter((row) => row.confidence === "MEDIUM"),
    ],
    [
      "needs-review.csv",
      rows.filter((row) => row.catalogStatus === "NEEDS_REVIEW"),
    ],
    [
      "ready-set-review.csv",
      rows.filter((row) => row.proposedType === "Ready Set"),
    ],
  ])
    await writeFile(
      path.join(GENERATED, filename),
      csv(reviewColumns, filtered.map(reviewRow))
    );

  const semantic = {
    schemaVersion: 2,
    source: {
      filename: workbook.filename,
      sha256: workbook.sha256,
      sheetNames: workbook.sheetNames,
      expectedRows: 248,
    },
    currency: "USD",
    rows,
    variantGroups: variantGroups(),
  };
  const hashable = {
    ...semantic,
    rows: rows.map((row) => ({
      ...row,
      image: row.image
        ? {
            ...row.image,
            stagedOriginalPath: undefined,
            stagedMainPath: undefined,
            stagedThumbnailPath: undefined,
          }
        : null,
    })),
  };
  const manifest = {
    ...semantic,
    stagingRunId: runId,
    generatedAt: new Date().toISOString(),
    semanticSha256: semanticManifestHash(hashable),
  };
  await writeFile(
    path.join(GENERATED, "catalog-normalized.json"),
    `${JSON.stringify(manifest, null, 2)}\n`
  );

  const ready = rows.filter((row) => row.catalogStatus === "IMPORT_READY");
  const standaloneProducts = ready
    .filter((row) => !row.proposedParentGroup)
    .map((row) => ({
      product_key: row.candidateSku,
      sku: row.candidateSku,
      product_name: row.canonicalProductName,
      brand: row.canonicalBrand,
      category_path: row.proposedCategoryPath.replaceAll(" > ", " / "),
      base_price_usd: row.suppliedPriceUsd,
      sale_price_usd: "",
      stock: row.suppliedQuantity,
      low_stock_threshold: "",
      description: row.description,
      ingredients: row.ingredients,
      how_to_use: row.howToUse,
      warnings: row.warnings,
      featured: "false",
      set_type: row.proposedType === "Ready Set" ? "ready" : "none",
    }));
  const configurableProducts = [
    ...Map.groupBy(
      ready.filter((row) => row.proposedParentGroup),
      (row) => row.proposedParentGroup
    ).entries(),
  ].map(([groupKey, variants]) => {
    const first = variants[0];
    return {
      product_key: groupKey,
      sku: "",
      product_name: first.canonicalProductName,
      brand: first.canonicalBrand,
      category_path: first.proposedCategoryPath.replaceAll(" > ", " / "),
      base_price_usd: first.suppliedPriceUsd,
      sale_price_usd: "",
      stock: "",
      low_stock_threshold: "",
      description: first.description,
      ingredients: first.ingredients,
      how_to_use: first.howToUse,
      warnings: first.warnings,
      featured: "false",
      set_type: "none",
    };
  });
  const products = [...standaloneProducts, ...configurableProducts];
  await writeFile(
    path.join(GENERATED, "products.preview.csv"),
    csv(
      [
        "product_key",
        "sku",
        "product_name",
        "brand",
        "category_path",
        "base_price_usd",
        "sale_price_usd",
        "stock",
        "low_stock_threshold",
        "description",
        "ingredients",
        "how_to_use",
        "warnings",
        "featured",
        "set_type",
      ],
      products
    )
  );
  const variations = ready
    .filter((row) => row.proposedParentGroup)
    .map((row) => ({
      product_key: row.proposedParentGroup,
      variation_sku: row.candidateSku,
      options_json: JSON.stringify({ [row.optionName]: row.optionValue }),
      pricing_mode: "manual",
      regular_price_usd: row.suppliedPriceUsd,
      sale_price_usd: "",
      stock: row.suppliedQuantity,
      low_stock_threshold: "",
    }));
  const variationColumns = [
    "product_key",
    "variation_sku",
    "options_json",
    "pricing_mode",
    "regular_price_usd",
    "sale_price_usd",
    "stock",
    "low_stock_threshold",
  ];
  await writeFile(
    path.join(GENERATED, "variations.preview.csv"),
    csv(variationColumns, variations)
  );
  const previewAccounting = ready.map((row) => ({
    source_row: row.sourceRow,
    catalog_status: row.catalogStatus,
    disposition: row.proposedParentGroup
      ? "Configurable parent/variation"
      : row.proposedType === "Ready Set"
        ? "Ready Set"
        : "Simple product",
    product_key: row.proposedParentGroup || row.candidateSku,
    product_sku: row.proposedParentGroup ? "" : row.candidateSku,
    variation_sku: row.proposedParentGroup ? row.candidateSku : "",
  }));
  if (
    previewAccounting.length !== ready.length ||
    new Set(previewAccounting.map((row) => row.source_row)).size !==
      ready.length
  )
    throw new Error(
      "IMPORT_READY preview accounting is incomplete or duplicated"
    );
  await writeFile(
    path.join(GENERATED, "preview-accounting.csv"),
    csv(
      [
        "source_row",
        "catalog_status",
        "disposition",
        "product_key",
        "product_sku",
        "variation_sku",
      ],
      previewAccounting
    )
  );
  await writeFile(
    path.join(GENERATED, "set-components.preview.csv"),
    "set_sku,component_sku,quantity\n"
  );
}

export async function prepareRealCatalog({
  stage = false,
  runId = new Date().toISOString().replace(/[:.]/g, "-"),
} = {}) {
  await mkdir(GENERATED, { recursive: true });
  const workbook = await readAuthoritativeCatalogWorkbook(WORKBOOK);
  const research = await readResearch(workbook.rows);
  const rows = normalizeCatalogRows(workbook.rows, research);
  const existing = stage ? null : await readExistingNormalizedCatalog();
  if (existing) reuseApprovedStaging(rows, existing);
  const stagingRoot = stage ? await stageImages(rows, runId) : null;
  await writeArtifacts(
    workbook,
    rows,
    stage ? runId : (existing?.stagingRunId ?? runId)
  );
  return { workbook, rows, stagingRoot };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const stage = process.argv.includes("--stage-images");
  prepareRealCatalog({ stage })
    .then(({ workbook, rows, stagingRoot }) => {
      const catalogTotals = Object.groupBy(rows, (row) => row.catalogStatus);
      const imageTotals = Object.groupBy(rows, (row) => row.imageStatus);
      console.log(
        JSON.stringify(
          {
            workbook: workbook.summary,
            catalogStatuses: Object.fromEntries(
              Object.entries(catalogTotals).map(([key, value]) => [
                key,
                value.length,
              ])
            ),
            imageStatuses: Object.fromEntries(
              Object.entries(imageTotals).map(([key, value]) => [
                key,
                value.length,
              ])
            ),
            stagingRoot,
          },
          null,
          2
        )
      );
    })
    .catch((error) => {
      console.error(`${error.code ?? error.name}: ${error.message}`);
      process.exitCode = 1;
    });
}
