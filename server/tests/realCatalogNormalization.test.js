import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeCatalogRows,
  semanticManifestHash,
  variantGroups,
} from "../utils/realCatalogNormalization.js";

const base = {
  worksheetRow: 2,
  sourceRow: 3,
  originalName: "The Ordinary Niacinamide 10% + Zinc 1%",
  suppliedQuantity: 13,
  suppliedPriceUsd: "25.00",
};

test("normalization preserves raw commercial values and requires evidence", () => {
  const [row] = normalizeCatalogRows([base]);
  assert.equal(row.canonicalBrand, "The Ordinary");
  assert.equal(row.suppliedPriceUsd, "25.00");
  assert.equal(row.suppliedQuantity, 13);
  assert.equal(row.status, "NEEDS_REVIEW");
  const [researched] = normalizeCatalogRows(
    [base],
    new Map([
      [
        3,
        {
          canonicalBrand: "The Ordinary",
          canonicalProductName: "Niacinamide 10% + Zinc 1% Oil Control Serum",
          productPageUrl: "https://theordinary.com/product",
          imageUrl: "https://theordinary.com/image.jpg",
          sourceDomain: "theordinary.com",
          confidence: "HIGH",
        },
      ],
    ])
  );
  assert.equal(researched.status, "RESEARCHED_READY");

  const [missingImage] = normalizeCatalogRows(
    [base],
    new Map([
      [
        3,
        {
          canonicalBrand: "The Ordinary",
          canonicalProductName: "Niacinamide 10% + Zinc 1% Oil Control Serum",
          productPageUrl: "https://theordinary.com/product",
          imageUrl: "",
          sourceDomain: "theordinary.com",
          confidence: "HIGH",
        },
      ],
    ])
  );
  assert.equal(missingImage.status, "NEEDS_REVIEW");
});

test("commercial blockers stay blocked while evidence-backed variant groups can advance", () => {
  const [blocked] = normalizeCatalogRows([
    { ...base, sourceRow: 120, suppliedQuantity: null },
  ]);
  assert.equal(blocked.status, "BLOCKED");
  const [variant] = normalizeCatalogRows([
    { ...base, sourceRow: 21, originalName: "Rhode (Sprinkle)" },
  ]);
  assert.equal(variant.proposedType, "Configurable");
  assert.equal(variant.status, "NEEDS_REVIEW");
  assert.equal(
    variantGroups().find((group) => group.key === "RHODE-POCKET-BLUSH")
      .approval,
    "CONFIRMED_PROPOSED_CONFIGURABLE"
  );
  assert.equal(
    variantGroups().find((group) => group.key === "NARS-POWERMATTE-LIPSTICK")
      .approval,
    "PENDING"
  );

  const [researchedVariant] = normalizeCatalogRows(
    [{ ...base, sourceRow: 21, originalName: "Rhode (Sprinkle)" }],
    new Map([
      [
        21,
        {
          canonicalBrand: "rhode",
          canonicalProductName: "rhode Pocket Blush",
          productPageUrl:
            "https://www.rhodeskin.com/products/pocket-blush-sprinkle",
          imageUrl: "https://www.rhodeskin.com/image.png",
          sourceDomain: "rhodeskin.com",
          confidence: "HIGH",
        },
      ],
    ])
  );
  assert.equal(researchedVariant.status, "RESEARCHED_READY");
  assert.equal(
    researchedVariant.variantEvidenceStatus,
    "CONFIRMED_PROPOSED_CONFIGURABLE"
  );
});

test("ready sets track identity and component completeness separately", () => {
  const [set] = normalizeCatalogRows(
    [{ ...base, sourceRow: 7, originalName: "The Ordinary Acne Set" }],
    new Map([
      [
        7,
        {
          canonicalBrand: "The Ordinary",
          canonicalProductName: "The Acne Set",
          productPageUrl: "https://theordinary.com/the-acne-set",
          imageUrl: "https://theordinary.com/the-acne-set.png",
          sourceDomain: "theordinary.com",
          confidence: "HIGH",
          readySetStatus: "CONFIRMED_READY_SET",
          componentStatus: "COMPONENTS_INCOMPLETE",
          proposedCategoryPath: "Skincare > Sets & Kits",
        },
      ],
    ])
  );
  assert.equal(set.status, "RESEARCHED_READY");
  assert.equal(set.readySetStatus, "CONFIRMED_READY_SET");
  assert.equal(set.componentStatus, "COMPONENTS_INCOMPLETE");
});

test("candidate variant SKUs use the parent identity and remain unique", () => {
  const rows = normalizeCatalogRows(
    [
      {
        ...base,
        sourceRow: 90,
        originalName: "Huda Beauty Easy Bake Loose Powder Peach Pie",
      },
      {
        ...base,
        sourceRow: 91,
        originalName: "Huda Beauty Easy Bake Loose Powder Pound Cake",
      },
    ],
    new Map([
      [
        90,
        {
          canonicalProductName:
            "Huda Beauty Easy Bake Loose Baking & Setting Powder - Peach Pie",
        },
      ],
    ])
  );
  assert.notEqual(rows[0].candidateSku, rows[1].candidateSku);
  assert.match(rows[0].candidateSku, /-PEACH-PIE$/);
  assert.equal(
    rows.some((row) =>
      row.issues.some((issue) => issue.startsWith("Candidate SKU collides"))
    ),
    false
  );
});

test("semantic manifest hashes are deterministic", () => {
  const value = { rows: [{ sourceRow: 3, price: "25.00" }] };
  assert.equal(
    semanticManifestHash(value),
    semanticManifestHash(structuredClone(value))
  );
});
