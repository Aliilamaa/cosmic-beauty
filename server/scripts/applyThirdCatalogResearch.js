import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const GENERATED = path.join(ROOT, "catalog-import", "generated");
const RESEARCH = path.join(GENERATED, "image-research.json");
const NORMALIZED = path.join(GENERATED, "catalog-normalized.json");

const overrides = new Map([
  [
    47,
    {
      canonicalBrand: "Sephora Favorites",
      canonicalProductName: "Clean Me Up Kit Makeup Value Set",
      productPageUrl:
        "https://www.sephora.com/product/clean-kit-makeup-value-set-P521684",
      sourceDomain: "sephora.com",
      proposedType: "Ready Set",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_INCOMPLETE",
      proposedCategoryPath: "Beauty > Sets & Kits",
      researchNotes:
        "Official Sephora product page confirms the fixed Clean Me Up makeup value set; components remain informational for Ready Set import.",
    },
  ],
  [
    78,
    {
      canonicalBrand: "Huda Beauty",
      canonicalProductName: "Makeout Sesh Lip Duo Rosy Nudes",
      productPageUrl:
        "https://hudabeauty.com/en-us/products/makeout-sesh-lip-duo-rosy-nudes-hb01514",
      sourceDomain: "hudabeauty.com",
      proposedType: "Ready Set",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: [
        "Lip Contour Stain in Rosewood",
        "Faux Filler Lip Gloss in Bombshell",
      ],
      proposedCategoryPath: "Makeup > Lips > Lip Sets",
      researchNotes:
        "Official Huda Beauty page confirms the exact Rosy Nudes fixed duo and its two products.",
    },
  ],
  [
    110,
    {
      canonicalBrand: "Rare Beauty",
      canonicalProductName: "Soft Pinch Cheek & Lip Trio",
      productPageUrl:
        "https://www.rarebeauty.com/products/soft-pinch-cheek-lip-trio",
      sourceDomain: "rarebeauty.com",
      proposedType: "Ready Set",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: [
        "Soft Pinch Matte Bouncy Blush in Worth",
        "Soft Pinch Liquid Blush Mini in Worth",
        "Soft Pinch Tinted Lip Oil Mini in Worth",
      ],
      proposedCategoryPath: "Makeup > Face > Blush",
      researchNotes:
        "Official Rare Beauty page confirms the exact Soft Pinch Cheek & Lip Trio and Worth shade composition.",
    },
  ],
  [
    192,
    {
      canonicalBrand: "The INKEY List",
      canonicalProductName: "The Breakout Skincare Set",
      productPageUrl: "https://www.theinkeylist.com/products/the-breakout-set",
      sourceDomain: "theinkeylist.com",
      proposedType: "Ready Set",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: [
        "Salicylic Acid Cleanser",
        "Niacinamide Serum",
        "Succinic Acid Treatment",
      ],
      proposedCategoryPath: "Skincare > Sets & Kits",
      researchNotes:
        "Official INKEY List page confirms The Breakout Skincare Set and its three full-size products.",
    },
  ],
  [
    229,
    {
      canonicalBrand: "NYX Professional Makeup",
      canonicalProductName:
        "Jelly Job Full-Bodied High Shine Gloss - Honey, It's Jelly",
      productPageUrl:
        "https://www.nyxcosmetics.com/lip/lip-gloss/jelly-job-full-bodied-high-shine-gloss/800897276058.html",
      sourceDomain: "nyxcosmetics.com",
      proposedType: "Simple",
      proposedCategoryPath: "Makeup > Lips > Lip Gloss & Oil",
      researchNotes:
        "Official NYX product page confirms Jelly Job Full-Bodied High Shine Gloss and exact shade 05 Honey, It's Jelly.",
    },
  ],
  [
    288,
    {
      canonicalBrand: "Hourglass",
      canonicalProductName: "Vanish Flash Highlighting Stick - Rose Gold Flash",
      productPageUrl:
        "https://www.hourglasscosmetics.com/products/vanish-flash-highlighting-stick?variant=29474584789110",
      sourceDomain: "hourglasscosmetics.com",
      proposedType: "Simple",
      proposedCategoryPath: "Makeup > Face > Powder & Highlighter",
      researchNotes:
        "Official Hourglass product data confirms Vanish Flash Highlighting Stick in Rose Gold Flash, variant 29474584789110.",
    },
  ],
]);

const parsed = JSON.parse(await readFile(RESEARCH, "utf8"));
const records = Array.isArray(parsed) ? parsed : parsed.records;
for (const record of records) {
  const replacement = overrides.get(Number(record.sourceRow));
  if (replacement)
    Object.assign(record, replacement, {
      confidence: "HIGH",
      researchAttempted: true,
      imageStatus: record.imageStatus ?? "IMAGE_MISSING",
    });
}
await writeFile(
  RESEARCH,
  `${JSON.stringify({ schemaVersion: parsed.schemaVersion ?? 1, records }, null, 2)}\n`
);

const catalog = JSON.parse(await readFile(NORMALIZED, "utf8"));
const remaining = catalog.rows.filter(
  (row) => row.catalogStatus === "NEEDS_REVIEW"
);
const review = remaining.map((row) => ({
  sourceRow: row.sourceRow,
  originalName: row.originalName,
  disposition: overrides.has(row.sourceRow)
    ? "PROMOTE_AFTER_REGENERATION"
    : row.catalogReasonCodes.includes("IDENTITY_UNRESOLVED")
      ? "CLIENT_DATA_REQUIRED"
      : "UNRESOLVED_AFTER_RESEARCH",
  blockerCodes: row.catalogReasonCodes,
}));
await writeFile(
  path.join(GENERATED, "third-batch-remediation-review.json"),
  `${JSON.stringify({ schemaVersion: 1, researchedRows: review.length, rows: review }, null, 2)}\n`
);
