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
  assert.equal(row.catalogStatus, "NEEDS_REVIEW");
  assert.equal(row.imageStatus, "IMAGE_MISSING");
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
          imageVariantMatch: "EXACT",
          sourceDomain: "theordinary.com",
          confidence: "HIGH",
        },
      ],
    ])
  );
  assert.equal(researched.catalogStatus, "IMPORT_READY");
  assert.equal(researched.imageStatus, "IMAGE_APPROVED");

  const [reviewImage] = normalizeCatalogRows(
    [base],
    new Map([
      [
        3,
        {
          canonicalBrand: "The Ordinary",
          canonicalProductName: "Niacinamide 10% + Zinc 1% Oil Control Serum",
          productPageUrl: "https://theordinary.com/product",
          imageUrl: "https://retailer.example/image.jpg",
          imageVariantMatch: "CANONICAL_PARENT",
          confidence: "HIGH",
        },
      ],
    ])
  );
  assert.equal(reviewImage.catalogStatus, "IMPORT_READY");
  assert.equal(reviewImage.imageStatus, "IMAGE_REVIEW");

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
  assert.equal(missingImage.catalogStatus, "IMPORT_READY");
  assert.equal(missingImage.imageStatus, "IMAGE_MISSING");
});

test("commercial blockers stay blocked while evidence-backed variant groups can advance", () => {
  const [blocked] = normalizeCatalogRows([
    { ...base, sourceRow: 120, suppliedQuantity: null },
  ]);
  assert.equal(blocked.catalogStatus, "BLOCKED");
  const [variant] = normalizeCatalogRows([
    { ...base, sourceRow: 21, originalName: "Rhode (Sprinkle)" },
  ]);
  assert.equal(variant.proposedType, "Configurable");
  assert.equal(variant.catalogStatus, "NEEDS_REVIEW");
  assert.equal(
    variantGroups().find((group) => group.key === "RHODE-POCKET-BLUSH")
      .approval,
    "CONFIRMED_PROPOSED_CONFIGURABLE"
  );
  assert.equal(
    variantGroups().find((group) => group.key === "NARS-POWERMATTE-LIPSTICK")
      .approval,
    "CONFIRMED_PROPOSED_CONFIGURABLE"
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
  assert.equal(researchedVariant.catalogStatus, "IMPORT_READY");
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
          componentStatus: "COMPONENTS_CONFIRMED",
          proposedCategoryPath: "Skincare > Sets & Kits",
        },
      ],
    ])
  );
  assert.equal(set.catalogStatus, "IMPORT_READY");
  assert.equal(set.readySetStatus, "CONFIRMED_READY_SET");
  assert.equal(set.componentStatus, "COMPONENTS_CONFIRMED");
});

test("approved Ready Set component gaps are informational for readiness", () => {
  for (const sourceRow of [48, 50, 319, 320]) {
    const [set] = normalizeCatalogRows(
      [{ ...base, sourceRow, originalName: "Approved Ready Set" }],
      new Map([
        [
          sourceRow,
          {
            canonicalBrand: "Sephora Collection",
            canonicalProductName: "Approved Ready Set",
            productPageUrl: "https://www.sephora.com/approved-ready-set",
            confidence: "HIGH",
            readySetStatus: "CONFIRMED_READY_SET",
            componentStatus: "COMPONENTS_INCOMPLETE",
            proposedCategoryPath: "Beauty > Sets & Kits",
            proposedType: "Ready Set",
          },
        ],
      ])
    );
    assert.equal(set.catalogStatus, "IMPORT_READY");
    assert.equal(set.componentStatus, "COMPONENTS_INCOMPLETE");
    assert.equal(
      set.catalogReasonCodes.includes("READY_SET_COMPONENTS_UNRESOLVED"),
      false
    );
  }
});

test("a resolved configurable sibling survives an unresolved sibling", () => {
  const rows = normalizeCatalogRows(
    [
      {
        ...base,
        sourceRow: 252,
        originalName: "Nars Pwer Matte Lipstick",
      },
      {
        ...base,
        sourceRow: 253,
        originalName: "Nars Pwer Matte Lipstick (Thunder Kiss)",
      },
    ],
    new Map([
      [
        253,
        {
          canonicalBrand: "NARS",
          canonicalProductName: "Powermatte Lipstick - Thunder Kiss",
          productPageUrl: "https://www.narscosmetics.com/thunder-kiss",
          imageUrl: "https://www.narscosmetics.com/thunder-kiss.jpg",
          imageVariantMatch: "EXACT",
          confidence: "HIGH",
          identityResolved: true,
        },
      ],
    ])
  );
  assert.equal(rows[0].catalogStatus, "NEEDS_REVIEW");
  assert.equal(rows[1].catalogStatus, "IMPORT_READY");
  assert.equal(rows[1].imageStatus, "IMAGE_APPROVED");
  assert.equal(rows[1].optionValue, "Thunder Kiss");
});

test("research-resolved canonical brands determine candidate SKU prefixes", () => {
  const [row] = normalizeCatalogRows(
    [
      {
        ...base,
        sourceRow: 149,
        originalName: "Glow Face and Body Bronzing Brush",
      },
    ],
    new Map([
      [
        149,
        {
          canonicalBrand: "Isle of Paradise",
          canonicalProductName: "Face + Body Bronzing Brush",
          productPageUrl: "https://theisleofparadise.com/brush",
          confidence: "HIGH",
          identityResolved: true,
          proposedCategoryPath: "Makeup > Tools & Accessories",
        },
      ],
    ])
  );
  assert.equal(row.candidateSku, "IOP-FACE-BODY-BRONZING-BRUSH");
  assert.equal(row.catalogStatus, "IMPORT_READY");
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
