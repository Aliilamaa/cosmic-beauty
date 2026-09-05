import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const GENERATED = path.join(ROOT, "catalog-import", "generated");
const RESEARCH = path.join(GENERATED, "image-research.json");

const overrides = new Map([
  [
    42,
    {
      canonicalBrand: "Sephora Favorites",
      canonicalProductName: "Lucky Pout",
      productPageUrl:
        "https://www.sephora.com/ca/en/product/lucky-pout-P521345",
      sourceDomain: "sephora.com",
      proposedType: "Ready Set",
      proposedCategoryPath: "Makeup > Lips > Lip Sets",
      readySetStatus: "CONFIRMED_READY_SET",
      componentStatus: "COMPONENTS_CONFIRMED",
      setComponents: [
        "Fenty Beauty Plush Puddin' Lip Mask in Barbados Cherry",
        "Clarins Lip Comfort Oil in Pitaya",
        "The Ordinary Squalane + Amino Acids Hydrating Lip Balm",
        "tarte maracuja juicy lip plumping gloss in Tulip",
        "Blume Superbalm in Vanilla Cream",
        "Glow Recipe Glass Balm in Watermelon Bingsoo",
        "Topicals Slick Salve in Acai",
        "Dr. Dennis Gross Mini DermInfusions Lip Treatment",
        "MAKE UP FOR EVER Artist Color Pencil in Limitless Brown",
        "MAC MACximal Silky Matte Lipstick in Ruby Woo",
      ],
      instagramEvidence: {
        url: "https://www.instagram.com/reel/DcngqnIIA5Q/",
        postedAt: "2026-08-29T08:41:08.000Z",
        localCover: "instagram-catalog-recovery/covers/DcngqnIIA5Q.jpg",
        visibleEvidence:
          "Client reel shows the distinctive pink Lucky Pout box and visible full-size MAKE UP FOR EVER pencil and Fenty Beauty lip product; caption identifies Sephora Favorites.",
      },
      researchNotes:
        "Client reel identifies the stocked Sephora Favorites lip set; official Sephora listing matches Lucky Pout, the $70 price, packaging, and visible products.",
    },
  ],
  [
    106,
    {
      canonicalBrand: "Huda Beauty",
      canonicalProductName: "Mini Easy Bake Blurring Setting Spray, 30 ml",
      productPageUrl:
        "https://hudabeauty.com/en-sx/products/mini-easy-bake-setting-spray-with-16-hour-wear-hb01393",
      sourceDomain: "hudabeauty.com",
      proposedType: "Simple",
      proposedCategoryPath: "Makeup > Face > Setting Spray",
      instagramEvidence: {
        url: "https://www.instagram.com/reel/DcRSvF9u4ll/",
        postedAt: "2026-08-20T17:25:15.000Z",
        localCover: "instagram-catalog-recovery/covers/DcRSvF9u4ll.jpg",
        visibleEvidence:
          "Client reel visibly shows the black Easy Bake setting spray bottle labeled 30 ml / 1.01 fl oz among Huda Beauty stock.",
      },
      researchNotes:
        "Client reel confirms the exact 30 ml Easy Bake spray; official Huda Beauty listing confirms canonical name, formula, and size.",
    },
  ],
  [
    185,
    {
      canonicalBrand: "Nature's Truth",
      canonicalProductName:
        "Melatonin 10 mg Gummies, Delicious Mixed Berry, 70 Gummies",
      productPageUrl:
        "https://naturestruth.com/products/melatonin-10-mg-gummies-delicious-mixed-berry-nt15501",
      sourceDomain: "naturestruth.com",
      proposedType: "Simple",
      proposedCategoryPath: "Supplements > Sleep Support",
      instagramEvidence: {
        url: "https://www.instagram.com/reel/DcBLiNPO-O7/",
        postedAt: "2026-08-14T11:31:42.000Z",
        localCover: "instagram-catalog-recovery/covers/DcBLiNPO-O7.jpg",
        visibleEvidence:
          "Client reel clearly shows Nature's Truth Sleep Melatonin Gummies, 10 mg, Mixed Berry, 70 gummies.",
      },
      researchNotes:
        "Client reel supplies exact formula, strength, flavor, and count; official Nature's Truth listing corroborates all visible details.",
    },
  ],
  [
    282,
    {
      canonicalBrand: "IT Cosmetics",
      canonicalProductName:
        "Hello Sunshine Invisible Sunscreen for Face SPF 50, 80 ml",
      productPageUrl:
        "https://www.itcosmetics.com/makeup/face-makeup/sunscreen-and-spf/hello-sunshine-invisible-sunscreen-for-face-spf-50/ITC_1229.html",
      sourceDomain: "itcosmetics.com",
      proposedType: "Simple",
      proposedCategoryPath: "Skincare > Sunscreen",
      instagramEvidence: {
        url: "https://www.instagram.com/reel/DbajRyiodU3/",
        postedAt: "2026-07-30T11:11:29.000Z",
        localCover: "instagram-catalog-recovery/covers/DbajRyiodU3.jpg",
        visibleEvidence:
          "Client reel clearly shows IT Cosmetics Hello Sunshine 3-in-1 Invisible Sunscreen + Hydrating Serum + Primer SPF 50 packaging.",
      },
      researchNotes:
        "Client reel confirms exact product and formula; workbook supplies 80 ml and official IT Cosmetics listing confirms the 80 ml size option.",
    },
  ],
]);

const parsed = JSON.parse(await readFile(RESEARCH, "utf8"));
const records = Array.isArray(parsed) ? parsed : parsed.records;
for (const record of records) {
  const replacement = overrides.get(Number(record.sourceRow));
  if (!replacement) continue;
  Object.assign(record, replacement, {
    confidence: "HIGH",
    researchAttempted: true,
    imageStatus: "IMAGE_MISSING",
    image: null,
  });
}
if (
  [...overrides.keys()].some(
    (sourceRow) => !records.some((record) => record.sourceRow === sourceRow)
  )
)
  throw new Error("One or more Instagram-resolved rows were not found");
await writeFile(
  RESEARCH,
  `${JSON.stringify({ schemaVersion: parsed.schemaVersion ?? 1, records }, null, 2)}\n`
);
console.log(JSON.stringify({ updatedSourceRows: [...overrides.keys()] }));
