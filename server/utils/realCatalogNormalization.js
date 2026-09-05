import { createHash } from "node:crypto";

const BRAND_RULES = [
  [/^the ordinary/i, "The Ordinary", "TO"],
  [/^olehen/i, "Ole Henriksen", "OLE"],
  [/^first aid beauty/i, "First Aid Beauty", "FAB"],
  [/^acure/i, "ACURE", "ACURE"],
  [/^pixie/i, "Pixi", "PIXI"],
  [/^rhode/i, "rhode", "RHODE"],
  [/^sephora favorites|^sephora cozy/i, "Sephora Favorites", "SEPH-FAV"],
  [/^sephora|^sephota/i, "Sephora Collection", "SEPH"],
  [/^huda beauty/i, "Huda Beauty", "HUDA"],
  [/^rare beauty/i, "Rare Beauty", "RARE"],
  [/^amika/i, "amika", "AMIKA"],
  [/^redken/i, "Redken", "REDKEN"],
  [/^elf/i, "e.l.f. Cosmetics", "ELF"],
  [/^melt/i, "Melt Cosmetics", "MELT"],
  [/^benefit|^the pore benefit/i, "Benefit Cosmetics", "BENEFIT"],
  [/^plum/i, "Plum Beauty", "PLUM"],
  [/^cala/i, "CALA", "CALA"],
  [/^sol de janeiro/i, "Sol de Janeiro", "SDJ"],
  [/^murad/i, "Murad", "MURAD"],
  [/^it /i, "IT Cosmetics", "IT"],
  [/^goli/i, "Goli Nutrition", "GOLI"],
  [/^habit/i, "HABIT", "HABIT"],
  [/^nature bounty/i, "Nature's Bounty", "NB"],
  [/^nature truth/i, "Nature's Truth", "NT"],
  [/^the inkey list/i, "The INKEY List", "INKEY"],
  [/^centella/i, "SKIN1004", "SKIN1004"],
  [/^skin 2\.0/i, "Skin 2.0", "SKIN20"],
  [/^pathology/i, "Patchology", "PATCH"],
  [/^anastasia/i, "Anastasia Beverly Hills", "ABH"],
  [/^nyx/i, "NYX Professional Makeup", "NYX"],
  [/^saie/i, "Saie", "SAIE"],
  [/^real techniques/i, "Real Techniques", "RT"],
  [/^nars/i, "NARS", "NARS"],
  [/^milk/i, "Milk Makeup", "MILK"],
  [/^mac/i, "MAC Cosmetics", "MAC"],
  [/^sunscreen clinique/i, "Clinique", "CLINIQUE"],
  [/^sunscreen supergoop|^supergoop/i, "Supergoop!", "SUPERGOOP"],
  [/^sunscreen isle/i, "Isle of Paradise", "IOP"],
  [/^hourglass/i, "Hourglass", "HOURGLASS"],
  [/^tarte/i, "Tarte", "TARTE"],
  [/^byoma/i, "BYOMA", "BYOMA"],
];

const VARIANT_GROUPS = [
  ["RHODE-POCKET-BLUSH", "rhode Pocket Blush", "Shade", [21, 22, 23, 24]],
  ["RHODE-LIP-SHAPE", "rhode Peptide Lip Shape", "Shade", [25, 26, 27, 28, 29]],
  ["RHODE-PEPTIDE-LIP-TINT", "rhode Peptide Lip Tint", "Shade", [30, 31]],
  ["SEPH-BROW-PENCIL", "Sephora Collection Brow Pencil", "Shade", [67, 68]],
  [
    "HUDA-FAUX-FILLER-GLOSS",
    "Huda Beauty Faux Filler Extra Shine Lip Gloss",
    "Shade",
    [74, 75],
  ],
  [
    "HUDA-CORRECTOR",
    "Huda Beauty FauxFilter Color Corrector",
    "Shade",
    [79, 80],
  ],
  [
    "HUDA-EASY-BAKE",
    "Huda Beauty Easy Bake Loose Baking & Setting Powder",
    "Shade",
    [90, 91, 92, 93],
  ],
  [
    "HUDA-BABY-BAKE",
    "Huda Beauty Baby Bake Loose Baking & Setting Powder",
    "Shade",
    [94, 95],
  ],
  [
    "HUDA-EASY-BLUR-FOUNDATION",
    "Huda Beauty Easy Blur Natural Airbrush Foundation",
    "Shade",
    [96, 97, 98, 99, 100],
  ],
  [
    "HUDA-FAUXFILTER-CONCEALER",
    "Huda Beauty #FauxFilter Luminous Matte Concealer",
    "Shade",
    [101, 102, 103, 104],
  ],
  [
    "RARE-LIP-OIL",
    "Rare Beauty Soft Pinch Tinted Lip Oil",
    "Shade",
    [111, 112],
  ],
  [
    "RARE-POWDER-BLUSH",
    "Rare Beauty Soft Pinch Luminous Powder Blush",
    "Shade",
    [118, 119],
  ],
  [
    "RARE-FOUNDATION",
    "Rare Beauty Liquid Touch Weightless Foundation",
    "Shade",
    [120, 121],
  ],
  [
    "RARE-CONCEALER",
    "Rare Beauty Liquid Touch Brightening Concealer",
    "Shade",
    [122, 123],
  ],
  [
    "RARE-MELTING-BLUSH",
    "Rare Beauty Stay Vulnerable Melting Blush",
    "Shade",
    [124, 125],
  ],
  [
    "NYX-LIP-LINGERIE-LINER",
    "NYX Lip Lingerie Lip Liner Stain",
    "Shade",
    [226, 227],
  ],
  ["SAIE-FOUNDATION", "Saie Glowy Super Skin Foundation", "Shade", [233, 234]],
  ["SAIE-GLOWY-SUPER-GEL", "Saie Glowy Super Gel", "Shade / Size", [235, 236]],
  [
    "NARS-AFTERGLOW-BLUSH",
    "NARS Afterglow Liquid Blush",
    "Shade",
    [243, 246, 248],
  ],
  ["NARS-EXPLICIT-LIPSTICK", "NARS Explicit Lipstick", "Shade", [249, 250]],
  ["NARS-POWERMATTE-LIPSTICK", "NARS Powermatte Lipstick", "Shade", [252, 253]],
  [
    "NARS-SOFT-MATTE-FOUNDATION",
    "NARS Soft Matte Complete Foundation",
    "Shade",
    [258, 259],
  ],
  [
    "MILK-LIP-OIL",
    "Milk Makeup Lip Oil (product line to confirm)",
    "Shade",
    [262, 263, 264],
  ],
  ["MILK-LIP-CHEEK", "Milk Makeup Lip + Cheek", "Shade", [266, 267]],
  [
    "TARTE-SHAPE-TAPE-CREAMY",
    "Tarte Shape Tape Ultra Creamy Concealer",
    "Shade",
    [299, 300, 301, 302],
  ],
];

const VARIANT_BY_ROW = new Map(
  VARIANT_GROUPS.flatMap(([key, name, optionName, rows]) =>
    rows.map((sourceRow) => [sourceRow, { key, name, optionName }])
  )
);
const CONFIRMED_VARIANT_GROUPS = new Set([
  "RHODE-POCKET-BLUSH",
  "RHODE-LIP-SHAPE",
  "RHODE-PEPTIDE-LIP-TINT",
  "SEPH-BROW-PENCIL",
  "HUDA-FAUX-FILLER-GLOSS",
  "HUDA-CORRECTOR",
  "HUDA-EASY-BAKE",
  "HUDA-BABY-BAKE",
  "HUDA-EASY-BLUR-FOUNDATION",
  "HUDA-FAUXFILTER-CONCEALER",
  "RARE-LIP-OIL",
  "RARE-POWDER-BLUSH",
  "RARE-FOUNDATION",
  "RARE-CONCEALER",
  "RARE-MELTING-BLUSH",
  "NYX-LIP-LINGERIE-LINER",
  "SAIE-FOUNDATION",
  "SAIE-GLOWY-SUPER-GEL",
  "NARS-AFTERGLOW-BLUSH",
  "NARS-EXPLICIT-LIPSTICK",
  "NARS-POWERMATTE-LIPSTICK",
  "NARS-SOFT-MATTE-FOUNDATION",
  "MILK-LIP-OIL",
  "MILK-LIP-CHEEK",
  "TARTE-SHAPE-TAPE-CREAMY",
]);
const COMMERCIAL_BLOCKERS = new Map([
  [120, "Supplied quantity is missing"],
  [121, "Supplied quantity is missing"],
  [276, "Supplied price is zero"],
]);
const OPTION_VALUE_OVERRIDES = new Map([
  [90, "Peach Pie"],
  [91, "Pound Cake"],
  [92, "Cupcake"],
  [93, "Cherry Blossom Cake"],
  [94, "Cherry Blossom Cake"],
  [95, "Pound Cake"],
  [122, "160C"],
  [123, "180W"],
]);
const IDENTITY_REVIEW_ROWS = new Set([
  37, 52, 58, 59, 61, 64, 77, 81, 82, 117, 128, 139, 149, 155, 163, 169, 170,
  174, 176, 207, 212, 219, 240, 252, 255, 256, 257, 268, 270, 274, 277, 287,
  298,
]);

function brandFor(name) {
  const match = BRAND_RULES.find(([pattern]) => pattern.test(name));
  return match
    ? { canonicalBrand: match[1], brandCode: match[2] }
    : { canonicalBrand: "", brandCode: "" };
}

function brandCodeFor(canonicalBrand) {
  return (
    BRAND_RULES.find(
      ([, brand]) => brand.toLowerCase() === canonicalBrand.toLowerCase()
    )?.[2] ?? ""
  );
}

function optionValue(name) {
  const parenthetical = [...name.matchAll(/\(([^)]+)\)/g)].at(-1)?.[1];
  if (parenthetical) return parenthetical.trim();
  const hash = name.match(/#\s*([^()]+)$/i)?.[1];
  if (hash) return hash.trim();
  const dash = name.match(/[–-]\s*([^–-]+)$/)?.[1];
  return dash?.trim() ?? "";
}

function categoryFor(name) {
  const n = name.toLowerCase();
  if (/goli|nature bounty|nature truth|habit hair growth/.test(n))
    return /sleep|melatonin/.test(n)
      ? "Supplements > Sleep Support"
      : /hair|skin|nail|collagen|biotin/.test(n)
        ? "Supplements > Hair, Skin & Nails"
        : "Supplements > Wellness Supplements";
  if (/shampoo|conditioner|scalp|hair|redken|amika/.test(n))
    return /brush|massager/.test(n)
      ? "Haircare > Hair Tools"
      : /spray|treatment|leave in/.test(n)
        ? "Haircare > Treatments"
        : "Haircare > Shampoo & Conditioner";
  if (/body|perfume|fragrance|mist/.test(n))
    return /wash|scrub/.test(n)
      ? "Body Care > Body Wash & Scrub"
      : /lotion/.test(n)
        ? "Body Care > Body Lotion"
        : "Body Care > Fragrance & Body Mist";
  if (/sunscreen|spf/.test(n)) return "Skincare > Sunscreen";
  if (
    /serum|retinol|niacinamide|hyaluronic|glycolic|booster|oil/.test(n) &&
    !/lip/.test(n)
  )
    return "Skincare > Serums & Treatments";
  if (/cleanser/.test(n)) return "Skincare > Cleansers";
  if (/facial scrub|face scrub/.test(n)) return "Skincare > Exfoliators";
  if (/moisturizer|cream hydration|gel cream|gel crème/.test(n))
    return "Skincare > Moisturizers";
  if (/mask|patch/.test(n)) return "Skincare > Masks & Eye Patches";
  if (
    /brush|sponge|puff|make up bag|makeup bag|airbrush|facial massager/.test(n)
  )
    return "Makeup > Tools & Accessories";
  if (/foundation/.test(n)) return "Makeup > Face > Foundation";
  if (/concealer|corrector|color correcting/.test(n))
    return "Makeup > Face > Concealer & Corrector";
  if (/blush|cheek/.test(n)) return "Makeup > Face > Blush";
  if (/bronzer|bronzing|contour/.test(n))
    return "Makeup > Face > Bronzer & Contour";
  if (/powder|highlighter|luminizer|glowy super gel/.test(n))
    return "Makeup > Face > Powder & Highlighter";
  if (/primer/.test(n)) return "Makeup > Face > Primer";
  if (/setting spray|fix\+/.test(n)) return "Makeup > Face > Setting Spray";
  if (/mascara/.test(n)) return "Makeup > Eyes > Mascara";
  if (/eyeliner|liner/.test(n) && !/lip liner/.test(n))
    return "Makeup > Eyes > Eyeliner";
  if (/eyeshadow|palette/.test(n)) return "Makeup > Eyes > Eyeshadow";
  if (/brow/.test(n)) return "Makeup > Brows > Brow Products";
  if (/lip liner|lip pencil/.test(n)) return "Makeup > Lips > Lip Liner";
  if (/lip balm|lip tint/.test(n)) return "Makeup > Lips > Lip Balm & Tint";
  if (/lip gloss|lipgloss|lip oil|glossed/.test(n))
    return "Makeup > Lips > Lip Gloss & Oil";
  if (/lip|lipstick/.test(n)) return "Makeup > Lips > Lipstick";
  if (/\b(set|kit|duo|trio|bundle|calendar)\b/.test(n))
    return "Beauty > Sets & Kits";
  return "Needs Category Review";
}

function readySet(name) {
  return (
    /\b(set|kit|duo|trio|bundle|calendar)\b/i.test(name) &&
    !/setting spray set$/i.test(name)
  );
}

function skuToken(value) {
  return value
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toUpperCase();
}

export function normalizeCatalogRows(rows, researchByRow = new Map()) {
  const normalized = rows.map((row) => {
    const research = researchByRow.get(row.sourceRow) ?? {};
    const brand = brandFor(row.originalName);
    const group = VARIANT_BY_ROW.get(row.sourceRow);
    const proposedType =
      research.proposedType ||
      (group
        ? "Configurable"
        : readySet(row.originalName)
          ? "Ready Set"
          : "Simple");
    const value = group
      ? OPTION_VALUE_OVERRIDES.get(row.sourceRow) ||
        optionValue(row.originalName)
      : "";
    const productName =
      group?.name ||
      research.canonicalProductName ||
      row.originalName.trim().replace(/\s+/g, " ");
    const canonicalBrand = research.canonicalBrand || brand.canonicalBrand;
    const canonicalBrandCode = brandCodeFor(canonicalBrand) || brand.brandCode;
    const baseNameForSku = group?.name || productName;
    const baseToken = skuToken(
      baseNameForSku.replace(
        new RegExp(
          `^${canonicalBrand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*`,
          "i"
        ),
        ""
      )
    );
    const candidateSku =
      `${canonicalBrandCode || "UNRESOLVED"}-${baseToken}${group && value ? `-${skuToken(value)}` : ""}`.slice(
        0,
        64
      );
    const catalogIssues = [];
    const catalogReasonCodes = [];
    const addCatalogIssue = (code, message) => {
      catalogReasonCodes.push(code);
      catalogIssues.push(message);
    };
    if (!canonicalBrand)
      addCatalogIssue("BRAND_UNRESOLVED", "Brand is unresolved");
    if (
      IDENTITY_REVIEW_ROWS.has(row.sourceRow) &&
      research.identityResolved !== true
    )
      addCatalogIssue(
        "IDENTITY_UNRESOLVED",
        "Workbook identity is ambiguous or incomplete"
      );
    const groupConfirmed = group && CONFIRMED_VARIANT_GROUPS.has(group.key);
    if (group && !groupConfirmed)
      addCatalogIssue(
        "VARIANT_FAMILY_UNRESOLVED",
        "Proposed variant group remains ambiguous"
      );
    if (!research.productPageUrl)
      addCatalogIssue(
        "PRODUCT_IDENTITY_UNCONFIRMED",
        "Canonical product page not confirmed"
      );
    const blocker = COMMERCIAL_BLOCKERS.get(row.sourceRow);
    if (blocker) {
      catalogReasonCodes.unshift(
        row.sourceRow === 276
          ? "NON_POSITIVE_PRICE"
          : "MISSING_REQUIRED_QUANTITY"
      );
      catalogIssues.unshift(blocker);
    }
    const proposedCategoryPath =
      research.proposedCategoryPath ||
      categoryFor(`${productName} ${row.originalName}`);
    if (proposedCategoryPath === "Needs Category Review")
      addCatalogIssue(
        "TAXONOMY_UNRESOLVED",
        "Product function/category remains ambiguous"
      );
    const readySetConfirmed =
      proposedType !== "Ready Set" ||
      research.readySetStatus === "CONFIRMED_READY_SET";
    if (!readySetConfirmed)
      addCatalogIssue(
        "READY_SET_IDENTITY_UNCONFIRMED",
        "Fixed commercial set identity is not confirmed"
      );
    const componentsConfirmed =
      proposedType !== "Ready Set" ||
      research.componentStatus === "COMPONENTS_CONFIRMED";
    const componentsBlockReadiness = !componentsConfirmed && !readySetConfirmed;
    if (componentsBlockReadiness)
      addCatalogIssue(
        "READY_SET_COMPONENTS_UNRESOLVED",
        "Fixed commercial set components are not confirmed"
      );
    const confidence = research.confidence ?? "NEEDS REVIEW";
    if (confidence !== "HIGH")
      addCatalogIssue(
        "CATALOG_EVIDENCE_INSUFFICIENT",
        "Catalog identity evidence is not high confidence"
      );
    const catalogStatus = blocker
      ? "BLOCKED"
      : (group && !groupConfirmed) ||
          (IDENTITY_REVIEW_ROWS.has(row.sourceRow) &&
            research.identityResolved !== true) ||
          confidence !== "HIGH" ||
          proposedCategoryPath === "Needs Category Review" ||
          !readySetConfirmed ||
          componentsBlockReadiness
        ? "NEEDS_REVIEW"
        : "IMPORT_READY";
    const inferredImageStatus = !research.imageUrl
      ? "IMAGE_MISSING"
      : research.imageVariantMatch === "EXACT"
        ? "IMAGE_APPROVED"
        : "IMAGE_REVIEW";
    const imageStatus = [
      "IMAGE_APPROVED",
      "IMAGE_REVIEW",
      "IMAGE_MISSING",
    ].includes(research.imageStatus)
      ? research.imageStatus
      : inferredImageStatus;
    const imageReasonCodes =
      imageStatus === "IMAGE_MISSING"
        ? ["NO_SAFE_IMAGE_CANDIDATE"]
        : imageStatus === "IMAGE_REVIEW"
          ? ["IMAGE_REQUIRES_HUMAN_REVIEW"]
          : [];
    return {
      ...row,
      canonicalBrand,
      canonicalProductName: productName,
      proposedType,
      proposedParentGroup: group?.key ?? "",
      optionName: group?.optionName ?? "",
      optionValue: value,
      proposedCategoryPath,
      candidateSku,
      productPageUrl: research.productPageUrl ?? "",
      imageUrl: research.imageUrl ?? "",
      sourceDomain: research.sourceDomain ?? "",
      confidence,
      catalogStatus,
      imageStatus,
      catalogReasonCodes,
      imageReasonCodes,
      issues: [...catalogIssues],
      researchNotes: research.researchNotes ?? "",
      description: research.description ?? "",
      ingredients: research.ingredients ?? "",
      howToUse: research.howToUse ?? "",
      warnings: research.warnings ?? "",
      imageVariantMatch: research.imageVariantMatch ?? "",
      variantEvidenceStatus: group
        ? groupConfirmed
          ? "CONFIRMED_PROPOSED_CONFIGURABLE"
          : "PENDING"
        : "",
      readySetStatus:
        proposedType === "Ready Set"
          ? (research.readySetStatus ?? "PENDING")
          : "",
      componentStatus:
        proposedType === "Ready Set"
          ? (research.componentStatus ?? "COMPONENTS_INCOMPLETE")
          : "",
      setComponents: research.setComponents ?? [],
      image: research.image ?? null,
    };
  });
  const skus = new Map();
  for (const row of normalized) {
    if (!skus.has(row.candidateSku)) skus.set(row.candidateSku, []);
    skus.get(row.candidateSku).push(row);
  }
  for (const duplicate of [...skus.values()].filter(
    (items) => items.length > 1
  ))
    for (const row of duplicate) {
      row.issues.push(
        `Candidate SKU collides with source rows ${duplicate.map((item) => item.sourceRow).join(", ")}`
      );
      row.catalogReasonCodes.push("CANDIDATE_SKU_COLLISION");
      if (row.catalogStatus === "IMPORT_READY")
        row.catalogStatus = "NEEDS_REVIEW";
    }
  for (const groupRows of Map.groupBy(
    normalized.filter((row) => row.proposedParentGroup),
    (row) => row.proposedParentGroup
  ).values()) {
    const included = groupRows.filter(
      (row) => row.catalogStatus === "IMPORT_READY"
    );
    const optionValues = included.map((row) => row.optionValue.trim());
    const coherent = included.every(
      (row) =>
        row.canonicalBrand === included[0]?.canonicalBrand &&
        row.canonicalProductName === included[0]?.canonicalProductName &&
        row.proposedCategoryPath === included[0]?.proposedCategoryPath &&
        row.optionName === included[0]?.optionName
    );
    const optionsValid =
      optionValues.every(Boolean) &&
      new Set(optionValues.map((value) => value.toLowerCase())).size ===
        optionValues.length;
    if (included.length && (!coherent || !optionsValid))
      for (const row of included) {
        row.catalogStatus = "NEEDS_REVIEW";
        row.catalogReasonCodes.push("UNSAFE_PARTIAL_VARIANT_FAMILY");
        row.issues.push(
          "Import-ready variant subset does not form a coherent configurable product"
        );
      }
  }
  for (const row of normalized)
    if (
      row.catalogStatus === "IMPORT_READY" &&
      row.candidateSku.startsWith("UNRESOLVED-")
    ) {
      row.catalogStatus = "NEEDS_REVIEW";
      row.catalogReasonCodes.push("SKU_BRAND_CODE_UNRESOLVED");
      row.issues.push("Candidate SKU brand code is unresolved");
    }
  return normalized;
}

export function variantGroups() {
  return VARIANT_GROUPS.map(
    ([key, canonicalProductName, optionName, sourceRows]) => ({
      key,
      canonicalProductName,
      optionName,
      sourceRows,
      approval: CONFIRMED_VARIANT_GROUPS.has(key)
        ? "CONFIRMED_PROPOSED_CONFIGURABLE"
        : "PENDING",
    })
  );
}

export function semanticManifestHash(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
