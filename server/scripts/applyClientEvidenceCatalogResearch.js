import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const RESEARCH = path.join(
  ROOT,
  "catalog-import",
  "generated",
  "image-research.json"
);

const overrides = new Map([
  [
    9,
    {
      canonicalBrand: "The Ordinary",
      canonicalProductName: "The Lip & Lash Set",
      productPageUrl:
        "https://theordinary.com/en-us/the-lip-lash-set-100669.html",
      sourceDomain: "theordinary.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Beauty > Sets & Kits",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: [
        "Squalane + Amino Acids Lip Balm, 15 ml",
        "Multi-Peptide Lash & Brow Serum, 5 ml",
        "Limited-edition keyring",
      ],
      description:
        "A full-size lip and lash duo with Squalane + Amino Acids Lip Balm and Multi-Peptide Lash & Brow Serum, plus a limited-edition keyring.",
    },
  ],
  [
    34,
    {
      canonicalBrand: "Sephora Collection",
      canonicalProductName: "Lift & Firm Booster Serum",
      productPageUrl:
        "https://www.sephora.com/product/lift-firm-booster-serum-P517612",
      sourceDomain: "sephora.com",
      proposedType: "Simple",
      proposedCategoryPath: "Skincare > Serums & Treatments",
      description:
        "A milky booster serum with 1% bakuchiol designed to improve the look of firmness, fine lines and wrinkles.",
    },
  ],
  [
    41,
    {
      canonicalBrand: "Sephora Collection",
      canonicalProductName: "Transformation Glow Face Mask",
      productPageUrl:
        "https://www.sephora.com/product/transformation-glow-face-mask-P517613",
      sourceDomain: "sephora.com",
      proposedType: "Simple",
      proposedCategoryPath: "Skincare > Masks & Eye Patches",
      description:
        "A vitamin C hydrogel face mask that moisturizes, refreshes and visibly plumps while transforming from white to clear.",
    },
  ],
  [
    54,
    {
      canonicalBrand: "Sephora Collection",
      canonicalProductName: "Face Mask Magic Set",
      productPageUrl:
        "https://www.sephora.com/product/face-mask-magic-set-P509735",
      sourceDomain: "sephora.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Skincare > Sets & Kits",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: [
        "Quenching & Plumping Face Mask",
        "Skin Perfecting & Radiance Face Mask",
        "Purifying & Clarifying Face Mask",
        "Mattifying & Pore Targeting Face Mask",
        "Moisturizing & Glowing Face Mask",
      ],
    },
  ],
  [
    56,
    {
      canonicalBrand: "Sephora Collection",
      canonicalProductName: "Facial Cleansing Brush",
      productPageUrl:
        "https://www.sephora.com/product/facial-cleansing-brush-P504839",
      sourceDomain: "sephora.com",
      proposedType: "Simple",
      proposedCategoryPath: "Skincare > Cleansers",
    },
  ],
  [
    59,
    {
      canonicalBrand: "Sephora Collection",
      canonicalProductName: "Glossed Lip Gloss Set",
      productPageUrl:
        "https://www.sephora.com/product/glossed-lip-gloss-set-P509730",
      sourceDomain: "sephora.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Makeup > Lips > Lip Sets",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_INCOMPLETE",
      identityResolved: true,
    },
  ],
  [
    65,
    {
      canonicalBrand: "Sephora Collection",
      canonicalProductName: "Perfectly Blushed Blush Palette & Brush Set",
      productPageUrl:
        "https://www.sephora.com/product/perfectly-blushed-set-P509734",
      sourceDomain: "sephora.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Makeup > Face > Blush",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: ["Blush palette", "Duo Cheek Brush"],
      description:
        "A blush palette paired with a dual-ended vegan synthetic Duo Cheek Brush for liquid, cream, stick and powder textures.",
    },
  ],
  [
    73,
    {
      canonicalBrand: "Huda Beauty",
      canonicalProductName: "Baby Blush Mild Mocktail Duo Kit",
      productPageUrl:
        "https://hudabeauty.com/en-us/products/baby-blush-mild-mocktail-duo-kit",
      sourceDomain: "hudabeauty.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Makeup > Face > Blush",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: [
        "Blush Filter in Strawberry Cream, 2 ml",
        "Blush Filter in Ube Cream, 2 ml",
      ],
    },
  ],
  [
    81,
    {
      canonicalBrand: "Huda Beauty",
      canonicalProductName: "1 Coat WOW! Extra Volumizing and Lifting Mascara",
      productPageUrl:
        "https://hudabeauty.com/en-us/products/1-coat-wow-extra-volumizing-and-lifting-mascara",
      sourceDomain: "hudabeauty.com",
      proposedType: "Simple",
      proposedCategoryPath: "Makeup > Eyes > Mascara",
      identityResolved: true,
    },
  ],
  [
    82,
    {
      canonicalBrand: "Huda Beauty",
      canonicalProductName:
        "Legit Lashes Double-Ended Volumizing and Lengthening Mascara",
      productPageUrl:
        "https://hudabeauty.com/en-us/products/legit-lashes-double-ended-mascara",
      sourceDomain: "hudabeauty.com",
      proposedType: "Simple",
      proposedCategoryPath: "Makeup > Eyes > Mascara",
      identityResolved: true,
    },
  ],
  [
    83,
    {
      canonicalBrand: "Huda Beauty",
      canonicalProductName: "Cheek & Lip Duo Berries & Cream",
      productPageUrl:
        "https://hudabeauty.com/en-us/products/cheek-lip-duo-berries-and-cream",
      sourceDomain: "hudabeauty.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Makeup > Face > Blush",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: [
        "Blush Filter in Strawberry Cream",
        "Faux Filler Lip Oil in Juicy Goji",
      ],
    },
  ],
  [
    87,
    {
      canonicalBrand: "Huda Beauty",
      canonicalProductName: "Icy Nude Eyeshadow Palette",
      productPageUrl:
        "https://hudabeauty.com/en-us/products/icy-nude-eyeshadow-palette",
      sourceDomain: "hudabeauty.com",
      proposedType: "Simple",
      proposedCategoryPath: "Makeup > Eyes > Eyeshadow",
    },
  ],
  [
    88,
    {
      canonicalBrand: "Huda Beauty",
      canonicalProductName: "Pretty Grunge Eyeshadow Palette",
      productPageUrl:
        "https://hudabeauty.com/en-us/products/pretty-grunge-eyeshadow-palette",
      sourceDomain: "hudabeauty.com",
      proposedType: "Simple",
      proposedCategoryPath: "Makeup > Eyes > Eyeshadow",
    },
  ],
  [
    89,
    {
      canonicalBrand: "Huda Beauty",
      canonicalProductName:
        "Blush Filter Blurring Blushlighters Palette - Rose Berry",
      productPageUrl:
        "https://hudabeauty.com/en-us/products/blush-filter-blurring-blushlighters-palette",
      sourceDomain: "hudabeauty.com",
      proposedType: "Simple",
      proposedCategoryPath: "Makeup > Face > Blush",
    },
  ],
  [
    105,
    {
      canonicalBrand: "Huda Beauty",
      canonicalProductName: "Mini Blur & Set Duo",
      productPageUrl: "https://hudabeauty.com/en-us/products/mini-blur-set-duo",
      sourceDomain: "hudabeauty.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Beauty > Sets & Kits",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: ["Mini Easy Blur Primer", "Mini Easy Bake Setting Spray"],
      description:
        "A travel-size duo pairing Mini Easy Blur Primer with Mini Easy Bake Setting Spray.",
    },
  ],
  [
    127,
    {
      canonicalBrand: "Rare Beauty",
      canonicalProductName: "Warm Radiance Mini Blush & Luminizer Duo",
      productPageUrl:
        "https://www.rarebeauty.com/products/warm-radiance-mini-blush-luminizer-duo",
      sourceDomain: "rarebeauty.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Makeup > Face > Blush",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: [
        "Soft Pinch Liquid Blush in Resilience, 3.2 ml",
        "Positive Light Liquid Luminizer in Exhilarate, 2.5 ml",
      ],
    },
  ],
  [
    142,
    {
      canonicalBrand: "e.l.f. Cosmetics",
      canonicalProductName: "Expert Liquid Eyeliner Set of 2 - Jet Black",
      productPageUrl:
        "https://www.elfcosmetics.com/expert-liquid-eyeliner/200052.html",
      sourceDomain: "elfcosmetics.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Makeup > Eyes > Eyeliner",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: [
        "Expert Liquid Eyeliner in Jet Black, 4.2 ml",
        "Expert Liquid Eyeliner in Jet Black, 4.2 ml",
      ],
    },
  ],
  [
    144,
    {
      canonicalBrand: "Melt Cosmetics",
      canonicalProductName: "Blurr Cream",
      productPageUrl: "https://www.meltcosmetics.com/products/blurr-cream",
      sourceDomain: "meltcosmetics.com",
      proposedType: "Simple",
      proposedCategoryPath: "Makeup > Face > Primer",
      description:
        "A skin-smoothing primer that blurs the look of pores and imperfections, reduces visible redness and helps control excess sebum.",
    },
  ],
  [
    211,
    {
      canonicalBrand: "Anastasia Beverly Hills",
      canonicalProductName:
        "High Shine Mini Lip Gloss Duo - Warm Bronze & Toffee",
      productPageUrl:
        "https://www.anastasiabeverlyhills.com/products/high-shine-mini-lip-gloss-duo",
      sourceDomain: "anastasiabeverlyhills.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Makeup > Lips > Lip Sets",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: [
        "Mini Lip Gloss in Warm Bronze, 3.2 g",
        "Mini Lip Gloss in Toffee, 3.2 g",
      ],
    },
  ],
  [
    213,
    {
      canonicalBrand: "Anastasia Beverly Hills",
      canonicalProductName:
        "Velvet Lips Mini Lip Velvet Duo - Pure Hollywood & Kiss",
      productPageUrl:
        "https://www.anastasiabeverlyhills.com/products/velvet-lips-mini-lip-velvet-duo",
      sourceDomain: "anastasiabeverlyhills.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Makeup > Lips > Lip Sets",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: [
        "Mini Lip Velvet in Pure Hollywood, 1.5 g",
        "Mini Lip Velvet in Kiss, 1.5 g",
      ],
    },
  ],
  [
    231,
    {
      canonicalBrand: "Saie",
      canonicalProductName: "SaieGlow Bestsellers Kit",
      productPageUrl: "https://saiehello.com/products/saieglow-bestsellers-kit",
      sourceDomain: "saiehello.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Beauty > Sets & Kits",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: [
        "Mini Glowy Super Gel in Sunglow, 15 ml",
        "Dew Blush in Chilly, 12 ml",
        "Mini CitySet Lightweight Setting Spray, 30 ml",
      ],
      description:
        "A limited-edition kit with a mini illuminator, full-size liquid-cream blush and mini setting spray.",
    },
  ],
  [
    238,
    {
      canonicalBrand: "Real Techniques",
      canonicalProductName: "Everything Blending Duo",
      productPageUrl:
        "https://realtechniques.com/products/everything-blending-duo",
      sourceDomain: "realtechniques.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Makeup > Tools & Accessories",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: ["245 Everything Face Brush", "Miracle Complexion Sponge"],
      description:
        "A daily blending duo with the 245 Everything Face Brush and Miracle Complexion Sponge for a natural finish.",
      howToUse:
        "Use the brush with liquid, cream or powder makeup; bounce and blend liquid or cream foundation with the sponge.",
    },
  ],
  [
    239,
    {
      canonicalBrand: "Real Techniques",
      canonicalProductName: "Sculpting Set - Cheek",
      productPageUrl: "https://realtechniques.com/products/sculpting-set",
      sourceDomain: "realtechniques.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Makeup > Tools & Accessories",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: [
        "Sculpting Brush",
        "Fan Brush",
        "Setting Brush",
        "Brush storage cup",
      ],
    },
  ],
]);

const parsed = JSON.parse(await readFile(RESEARCH, "utf8"));
const records = Array.isArray(parsed) ? parsed : parsed.records;
for (const record of records) {
  const override = overrides.get(Number(record.sourceRow));
  if (!override) continue;
  Object.assign(record, override, {
    confidence: "HIGH",
    researchAttempted: true,
    imageStatus: "IMAGE_MISSING",
    image: null,
    researchNotes:
      `Exact physical-stock identity confirmed by the complete-v2 client evidence package and corroborated by the named brand/authorized source. ${override.researchNotes ?? ""}`.trim(),
  });
}
const missing = [...overrides.keys()].filter(
  (sourceRow) =>
    !records.some((record) => Number(record.sourceRow) === sourceRow)
);
if (missing.length)
  throw new Error(`Missing research rows: ${missing.join(", ")}`);
await writeFile(
  RESEARCH,
  `${JSON.stringify({ schemaVersion: parsed.schemaVersion ?? 1, records }, null, 2)}\n`
);
console.log(JSON.stringify({ updatedSourceRows: [...overrides.keys()] }));
