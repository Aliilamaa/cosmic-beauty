import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const GENERATED = path.join(ROOT, "catalog-import", "generated");
const OUTPUT = path.join(GENERATED, "master-catalog-clarifications");

const categories = {
  U: "Urgent commercial data",
  A: "Exact shade / color needed",
  B: "Size / formula / version needed",
  C: "Product identity / label photo needed",
  D: "Ready Set edition / exact set needed",
  E: "Inventory allocation needed",
  F: "UPC / SKU / barcode needed",
  G: "Variant relationship confirmation needed",
  H: "Deeper investigation required",
};

const shadePattern =
  /omits (?:the )?(?:required )?(?:highlighter )?shade|multi-shade line|requires a shade|no shade(?:,|\s|$)|shade (?:is|are) not specified|supplies only 30 ml, with no shade/i;
const versionPattern =
  /multiple facial sunscreens|provides no spf|formula and size are omitted|pack size|packaging does not uniquely|formula (?:and|required |is )?.*not specified|lacks a corroborated manufacturer\/formula\/count|title is truncated|could be hydro grip|product family, not a unique sku|official product is spf/i;
const genericIdentityPattern =
  /mascara$|brushes?$|make up bag|makeup bag|primer$|prep\+prime|face cleanser|foot mask|eye patches|scalp massager|powder puff/i;

const overrides = new Map([
  [
    45,
    {
      category: "H",
      request:
        "Confirm whether this is the same Vacay All Day set already listed on row 48, or provide a box photo proving it is a distinct edition.",
      evidence:
        "One photo showing the complete front label and edition details.",
    },
  ],
  [
    52,
    {
      category: "B",
      request:
        "Confirm whether “Grey” is the mascara shade, packaging color, or a transcription error, and provide the exact Size Up shade name.",
      evidence: "Front and shade-label photo.",
    },
  ],
  [
    64,
    {
      category: "G",
      request:
        "Confirm whether shades #1 and #2 are two separate sellable products, selectable variants, or one packaged palette.",
      evidence:
        "One photo showing all included items plus the intended selling arrangement.",
    },
  ],
  [
    105,
    {
      category: "G",
      request:
        "Confirm whether this is a manufacturer-packaged Huda set or five individual setting sprays sold separately.",
      evidence:
        "Photo of the sealed set, or the per-product quantity allocation.",
    },
  ],
  [
    128,
    {
      category: "H",
      request:
        "Confirm exactly what is being sold: one Rare Beauty product, one Sephora bag, or a packaged bundle containing both.",
      evidence: "Photo of the complete sellable item and its label/barcode.",
    },
  ],
  [
    139,
    {
      category: "G",
      request:
        "Confirm whether Pure Gold and Rose Gold are separate variants and give the quantity assigned to each shade.",
      evidence: "One photo showing both labels, with per-shade quantities.",
    },
  ],
  [
    174,
    {
      category: "H",
      request:
        "Split the 7 units between standard Sleep and Extra Strength Sleep and confirm the selling price for each product.",
      evidence:
        "Count per bottle type plus its price; a shelf photo is acceptable.",
    },
  ],
  [
    212,
    {
      category: "E",
      request:
        "Confirm the five brow pencils should be separate shade variants with quantities Soft Brown 2, Medium Brown 2, and Taupe 1.",
      evidence:
        "A single confirmation of that allocation, or one photo showing all five shade labels.",
    },
  ],
  [
    252,
    {
      category: "G",
      request:
        "Provide this row’s exact shade and confirm whether it belongs with the Thunder Kiss Powermatte Lipstick row as a sibling variant.",
      evidence: "Bottom-label photo showing the shade.",
    },
  ],
  [
    257,
    {
      category: "C",
      request:
        "Provide a clear front-and-back package photo so the exact NARS product name and edition can be identified.",
      evidence: "Front label plus barcode on the same item.",
    },
  ],
  [
    258,
    {
      category: "A",
      request:
        "Confirm the complete printed shade code and name—legacy M3 Stromboli or current MD3 Cadiz.",
      evidence: "Bottle or box shade-label photo.",
    },
  ],
  [
    280,
    {
      category: "B",
      request:
        "Confirm whether the item is Supergoop! Glowscreen SPF 40 or a different SPF 45 product.",
      evidence: "Front-label photo showing product name and SPF.",
    },
  ],
]);
const CLIENT_PHOTO_EXCLUSIONS = new Set([
  109, 141, 152, 156, 162, 168, 225, 271, 291, 294,
]);

function classify(row) {
  if (row.catalogStatus === "BLOCKED") {
    if (row.catalogReasonCodes.includes("MISSING_REQUIRED_QUANTITY"))
      return {
        category: "U",
        request: "Provide the exact sellable quantity currently in stock.",
        evidence: "A confirmed unit count is sufficient.",
      };
    return {
      category: "U",
      request: "Provide the correct selling price; the workbook value is $0.",
      evidence: "A confirmed USD selling price is sufficient.",
    };
  }
  if (CLIENT_PHOTO_EXCLUSIONS.has(row.sourceRow))
    return {
      category: "H",
      request:
        "No additional client photo is requested in this pass; retain for later non-photo identity reconciliation.",
      evidence:
        "Supplier SKU, invoice line, or authoritative listing may resolve it later.",
    };
  if (overrides.has(row.sourceRow)) return overrides.get(row.sourceRow);
  if (row.proposedType === "Ready Set")
    return {
      category: "D",
      request: "Provide the exact set name and edition/year shown on the box.",
      evidence:
        "One clear front-and-back photo of the complete packaged set is ideal.",
    };
  if (shadePattern.test(row.researchNotes))
    return {
      category: "A",
      request:
        "Provide the exact shade or color name printed on the product or box.",
      evidence: "A clear bottom-label or shade-sticker photo is sufficient.",
    };
  if (versionPattern.test(row.researchNotes))
    return {
      category: "B",
      request:
        "Provide the exact formula/version and sellable size or count printed on the package.",
      evidence:
        "A front-label photo showing the formula and size/count is sufficient.",
    };
  if (genericIdentityPattern.test(row.originalName))
    return {
      category: "F",
      request: "Provide the UPC/barcode or supplier SKU for this exact item.",
      evidence: "A sharp barcode-label photo is sufficient.",
    };
  return {
    category: "C",
    request:
      "Provide a clear front-label photo showing the complete product name and size.",
    evidence:
      "Include the back/barcode label if the front does not uniquely identify it.",
  };
}

function knownSummary(row) {
  const known = [
    row.canonicalBrand && `brand: ${row.canonicalBrand}`,
    row.proposedType && `likely type: ${row.proposedType}`,
    row.optionValue && `${row.optionName || "option"}: ${row.optionValue}`,
    row.proposedCategoryPath && `likely category: ${row.proposedCategoryPath}`,
  ].filter(Boolean);
  return known.join("; ");
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function csv(rows) {
  const headers = Object.keys(rows[0]);
  return `${headers.join(",")}\n${rows.map((row) => headers.map((header) => csvCell(row[header])).join(",")).join("\n")}\n`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const catalog = JSON.parse(
  await readFile(path.join(GENERATED, "catalog-normalized.json"), "utf8")
);
const sourceRows = catalog.rows.filter((row) =>
  ["NEEDS_REVIEW", "BLOCKED"].includes(row.catalogStatus)
);
if (
  sourceRows.filter((row) => row.catalogStatus === "NEEDS_REVIEW").length !==
    114 ||
  sourceRows.filter((row) => row.catalogStatus === "BLOCKED").length !== 3 ||
  new Set(sourceRows.map((row) => row.sourceRow)).size !== sourceRows.length
)
  throw new Error(
    "Expected exactly 114 unique NEEDS_REVIEW rows and 3 unique BLOCKED rows"
  );
const rows = sourceRows.map((row) => {
  const clarification = classify(row);
  return {
    workbookRow: row.sourceRow,
    sourceProductName: row.originalName,
    brand: row.canonicalBrand,
    priceUsd: row.suppliedPriceUsd,
    quantity: row.suppliedQuantity ?? "MISSING",
    catalogStatus: row.catalogStatus,
    priorClientDataRequired: row.catalogReasonCodes.includes(
      "IDENTITY_UNRESOLVED"
    ),
    internalReasonCodes: row.catalogReasonCodes,
    categoryCode: clarification.category,
    clarificationCategory: categories[clarification.category],
    alreadyKnown: knownSummary(row),
    clarificationRequest: clarification.request,
    acceptableEvidence: clarification.evidence,
  };
});

const counts = Object.fromEntries(
  Object.keys(categories).map((code) => [
    code,
    rows.filter((row) => row.categoryCode === code).length,
  ])
);
const simpleAnswerCount = rows.filter((row) => row.categoryCode !== "H").length;
const grouped = Object.keys(categories).map((code) => ({
  code,
  label: categories[code],
  rows: rows.filter((row) => row.categoryCode === code),
}));
const machine = {
  schemaVersion: 1,
  sourceCatalogSemanticSha256: catalog.semanticSha256,
  counts: {
    total: rows.length,
    needsReview: rows.filter((row) => row.catalogStatus === "NEEDS_REVIEW")
      .length,
    blocked: rows.filter((row) => row.catalogStatus === "BLOCKED").length,
    likelyUnlockableWithSimpleAnswerOrPhoto: simpleAnswerCount,
    deeperInvestigation: counts.H,
    byCategory: counts,
  },
  batchOpportunities: [
    {
      rows: [64, 139, 212],
      request:
        "One grouped stock photo plus per-shade quantities can settle multi-item/variant allocation.",
    },
    {
      rows: [73, 76, 83, 84, 105],
      request:
        "Photograph each Huda set front and back in one session to settle exact set identity.",
    },
    {
      rows: [130, 131, 133, 134],
      request:
        "One photo session covering front and barcode labels can settle the four haircare bundles/items.",
    },
    {
      rows: [181, 182, 183, 184, 185, 186, 190],
      request:
        "Front and barcode photos of all supplement bottles can settle exact formulas and counts together.",
    },
    {
      rows: [204, 205, 206, 207],
      request:
        "One grouped photo of the Skin 2.0 fronts and back labels can distinguish all four formulas.",
    },
    {
      rows: [238, 239, 240],
      request:
        "One grouped photo showing brush numbers/kit names can identify all Real Techniques rows.",
    },
  ],
  rows,
};

const sections = grouped
  .filter((group) => group.rows.length)
  .map(
    (group) =>
      `<section><h2>${group.code}. ${escapeHtml(group.label)} (${group.rows.length})</h2><table><thead><tr><th>Row</th><th>Source product</th><th>Brand</th><th>Price</th><th>Qty</th><th>Already known</th><th>Clarification requested</th><th>Acceptable evidence</th></tr></thead><tbody>${group.rows
        .map(
          (row) =>
            `<tr><td>${row.workbookRow}</td><td>${escapeHtml(row.sourceProductName)}</td><td>${escapeHtml(row.brand)}</td><td>$${escapeHtml(row.priceUsd)}</td><td>${escapeHtml(row.quantity)}</td><td>${escapeHtml(row.alreadyKnown)}</td><td>${escapeHtml(row.clarificationRequest)}</td><td>${escapeHtml(row.acceptableEvidence)}</td></tr>`
        )
        .join("")}</tbody></table></section>`
  )
  .join("");
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Cosmic Beauty catalog clarifications</title><style>body{font:14px system-ui;margin:24px;color:#222}h1{margin-bottom:4px}.summary{background:#f5f2ff;padding:12px 16px;border-radius:8px}table{border-collapse:collapse;width:100%;margin-bottom:32px}th,td{border:1px solid #ccc;padding:7px;text-align:left;vertical-align:top}th{background:#eee;position:sticky;top:0}tr:nth-child(even){background:#fafafa}section{break-before:page}section:first-of-type{break-before:auto}</style></head><body><h1>Cosmic Beauty — Master Catalog Clarifications</h1><p>Answer only the concise request for each workbook row. Photos should show the physical item actually in stock.</p><div class="summary"><strong>${rows.length} rows:</strong> ${rows.filter((row) => row.catalogStatus === "NEEDS_REVIEW").length} review rows plus ${rows.filter((row) => row.catalogStatus === "BLOCKED").length} urgent blocked rows. ${simpleAnswerCount} are likely unlockable with a simple answer/photo; ${counts.H} require deeper reconciliation.</div>${sections}</body></html>`;
const clientRows = rows.map(
  ({
    priorClientDataRequired: _priorClientDataRequired,
    internalReasonCodes: _internalReasonCodes,
    ...clientRow
  }) => clientRow
);

await mkdir(OUTPUT, { recursive: true });
await Promise.all([
  writeFile(path.join(OUTPUT, "client-clarifications.html"), html),
  writeFile(path.join(OUTPUT, "client-clarifications.csv"), csv(clientRows)),
  writeFile(
    path.join(OUTPUT, "clarification-mapping.json"),
    `${JSON.stringify(machine, null, 2)}\n`
  ),
]);
console.log(
  JSON.stringify({ outputDirectory: OUTPUT, ...machine.counts }, null, 2)
);
