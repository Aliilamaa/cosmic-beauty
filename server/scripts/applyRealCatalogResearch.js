import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const file = path.join(
  root,
  "catalog-import",
  "generated",
  "image-research.json"
);

const evidence = new Map();
function add(sourceRows, record) {
  for (const sourceRow of sourceRows) evidence.set(sourceRow, { ...record });
}

add([3], {
  canonicalBrand: "The Ordinary",
  canonicalProductName: "Niacinamide 10% + Zinc 1% Oil Control Serum",
  productPageUrl:
    "https://theordinary.com/en-us/niacinamide-10-zinc-1-serum-100436.html",
  imageUrl:
    "https://theordinary.com/dw/image/v2/BFKJ_PRD/on/demandware.static/-/Sites-deciem-master/default/dwce8a7cdf/Images/products/The%20Ordinary/rdn-niacinamide-10pct-zinc-1pct-30ml.png?sw=900&sh=900&sm=fit",
  sourceDomain: "theordinary.com",
  confidence: "HIGH",
  researchNotes:
    "Exact official product page and clean official packshot confirmed; workbook price and quantity retained.",
});
add([4], {
  canonicalBrand: "The Ordinary",
  canonicalProductName: "Hyaluronic Acid 2% + B5 (Original Formulation)",
  productPageUrl:
    "https://theordinary.com/en-us/hyaluronic-acid-2-b5-serum-original-formulation-100425.html",
  imageUrl:
    "https://theordinary.com/dw/image/v2/BFKJ_PRD/on/demandware.static/-/Sites-deciem-master/default/dw56cd0f2e/Images/products/The%20Ordinary/rdn-hyaluronic-acid-2pct-b5-30ml.png?sw=900&sh=900&sm=fit",
  sourceDomain: "theordinary.com",
  confidence: "HIGH",
  researchNotes:
    "Exact official legacy/original-formulation page and official packshot confirmed.",
});
add([5], {
  canonicalBrand: "The Ordinary",
  canonicalProductName: "Glycolic Acid 7% Exfoliating Toner",
  productPageUrl:
    "https://theordinary.com/en-us/glycolic-acid-7-exfoliating-toner-100418.html",
  imageUrl:
    "https://theordinary.com/dw/image/v2/BFKJ_PRD/on/demandware.static/-/Sites-deciem-master/default/dw8b57fa2b/Images/products/The%20Ordinary/ord-glyc-acid-7pct-100ml-Aug-UPC.png?sw=900&sh=900&sm=fit",
  sourceDomain: "theordinary.com",
  confidence: "HIGH",
  researchNotes:
    "Exact official product page and packshot confirmed; workbook does not state size.",
});
add([6], {
  canonicalBrand: "The Ordinary",
  canonicalProductName: "UV Filters SPF 45 Serum",
  productPageUrl:
    "https://theordinary.com/en-us/uv-filters-spf-45-serum-100720.html",
  imageUrl:
    "https://theordinary.com/dw/image/v2/BFKJ_PRD/on/demandware.static/-/Sites-deciem-master/default/dw42aa4da6/Images/products/The%20Ordinary/ord-uv-filters-spf-45-serum-usa-60ml.png?sw=900&sh=900&sm=fit",
  sourceDomain: "theordinary.com",
  confidence: "HIGH",
  researchNotes:
    "Exact official SPF 45 serum page and 60 ml packshot confirmed.",
});
add([18], {
  canonicalBrand: "ACURE",
  canonicalProductName: "Brightening Facial Scrub",
  productPageUrl: "https://acure.com/products/brightening-facial-scrub",
  imageUrl:
    "https://acure.com/cdn/shop/files/PDP_BrighteningFacialScrub_01_1500x1500.jpg?v=1762457340",
  sourceDomain: "acure.com",
  confidence: "HIGH",
  researchNotes:
    "Exact official product page and 1500 px clean packshot confirmed.",
});
add([19], {
  canonicalBrand: "Pixi",
  canonicalProductName: "Eye Patch Trio",
  productPageUrl: "https://www.pixibeauty.com/products/eye-patch-trio",
  imageUrl:
    "https://www.pixibeauty.com/cdn/shop/files/Pixi_Skintreats_EyePatches_November_2025_01_1200x600.jpg?v=1764021493",
  sourceDomain: "pixibeauty.com",
  confidence: "HIGH",
  researchNotes:
    "Official fixed trio page confirms DetoxifEYE, BeautifEYE, and FortifEYE; official set image selected.",
});
add([35], {
  canonicalBrand: "Sephora Collection",
  canonicalProductName: "Lift & Firm Recovery Firming Night Oil with Retinol",
  productPageUrl:
    "https://www.sephora.com/product/recovery-firming-night-oil-P514802?skuId=2818672",
  imageUrl: "",
  sourceDomain: "sephora.com",
  confidence: "HIGH",
  researchNotes:
    "Exact Sephora Collection product page confirmed; direct full-resolution asset was not safely resolved in this pass.",
});
add([50], {
  canonicalBrand: "Sephora Collection",
  canonicalProductName: "Pillow Dream Makeup Sponge Set",
  productPageUrl:
    "https://www.sephora.com/ca/fr/product/dream-makeup-sponge-set-P520103",
  imageUrl: "",
  sourceDomain: "sephora.com",
  confidence: "HIGH",
  researchNotes:
    "Exact authorized Sephora product page confirmed; direct image remains pending.",
});
add([43], {
  canonicalBrand: "Sephora Favorites",
  canonicalProductName: "Summer Essentials On The Go Value Set",
  proposedType: "Ready Set",
  productPageUrl:
    "https://www.sephora.com/ca/en/product/summer-essentials-P522337",
  imageUrl: "",
  sourceDomain: "sephora.com",
  confidence: "HIGH",
  readySetStatus: "CONFIRMED_READY_SET",
  componentStatus: "COMPONENTS_CONFIRMED",
  setComponents: [
    "Salt & Stone Saffron & Cedar Deodorant mini",
    "OUAI Super Dry Shampoo mini",
    "Tarte Maracuja Juicy Lip Balm mini",
    "Charlotte Tilbury Exagger-eyes Volume Mascara deluxe",
    "PATRICK TA Double-Take Blush Duo mini",
    "MAC Fix+ Stay Over Setting Spray mini",
  ],
  proposedCategoryPath: "Beauty > Sets & Kits",
  researchNotes:
    "Authorized Sephora page confirms a fixed six-piece limited-edition set and documents all components; direct asset remains pending.",
});
add([48], {
  canonicalBrand: "Sephora Favorites",
  canonicalProductName: "Vacay All Day Beauty Value Set",
  proposedType: "Ready Set",
  productPageUrl: "https://www.sephora.com/brand/sephora-favorites",
  imageUrl: "",
  sourceDomain: "sephora.com",
  confidence: "HIGH",
  readySetStatus: "CONFIRMED_READY_SET",
  componentStatus: "COMPONENTS_INCOMPLETE",
  proposedCategoryPath: "Beauty > Sets & Kits",
  researchNotes:
    "Sephora's authorized Favorites listings and archived community product reference corroborate Vacay All Day as a fixed beauty value set; exact edition components remain incomplete.",
});
add([49], {
  canonicalBrand: "Sephora Favorites",
  canonicalProductName: "Cozy & Clean Makeup Value Set",
  proposedType: "Ready Set",
  productPageUrl: "https://www.sephora.com/ca/en/product/cozy-clean-P518962",
  imageUrl: "",
  sourceDomain: "sephora.com",
  confidence: "HIGH",
  readySetStatus: "CONFIRMED_READY_SET",
  componentStatus: "COMPONENTS_CONFIRMED",
  setComponents: [
    "Glow Recipe Dewy Flush mini",
    "HAUS LABS B Structural Mascara full size",
    "ILIA Lip Sketch mini",
    "Kosas Hotliner full size",
    "Kulfi Lassi Lips Lip Oil full size",
    "MERIT Shade Slick Lip Oil full size",
    "Milk Makeup Hydro Grip Primer mini",
    "Tower 28 SOS Daily Rescue Facial Spray mini",
  ],
  proposedCategoryPath: "Beauty > Sets & Kits",
  researchNotes:
    "Authorized Sephora page confirms the fixed eight-piece limited-edition set and all component sizes; direct asset remains pending.",
});
add([90, 91, 92, 93], {
  canonicalBrand: "Huda Beauty",
  canonicalProductName: "Easy Bake Loose Baking & Setting Powder",
  productPageUrl:
    "https://hudabeauty.com/en-us/products/easy-bake-loose-baking-setting-powder-hb00140m",
  imageUrl: "",
  sourceDomain: "hudabeauty.com",
  confidence: "HIGH",
  researchNotes:
    "Official page confirms Peach Pie, Pound Cake, Cupcake, and Cherry Blossom Cake shades. Variant grouping and shade-specific packshots remain pending review.",
});
add([111], {
  canonicalBrand: "Rare Beauty",
  canonicalProductName: "Soft Pinch Tinted Lip Oil - Happy",
  productPageUrl:
    "https://www.rarebeauty.com/collections/shop-all/products/soft-pinch-tinted-lip-oil",
  imageUrl:
    "https://www.rarebeauty.com/cdn/shop/products/soft-pinch-tinted-lip-oil-happy-1440x1952.jpg?v=1679094375&width=1024",
  sourceDomain: "rarebeauty.com",
  confidence: "HIGH",
  researchNotes:
    "Official page confirms Happy as a cool pink shade; exact official shade packshot selected. Group approval remains pending.",
});
add([112], {
  canonicalBrand: "Rare Beauty",
  canonicalProductName: "Soft Pinch Tinted Lip Oil - Hope",
  productPageUrl:
    "https://www.rarebeauty.com/collections/shop-all/products/soft-pinch-tinted-lip-oil",
  imageUrl:
    "https://www.rarebeauty.com/cdn/shop/products/soft-pinch-tinted-lip-oil-hope-1440x1952.jpg?v=1679094432&width=1024",
  sourceDomain: "rarebeauty.com",
  confidence: "HIGH",
  researchNotes:
    "Official page confirms Hope as a nude mauve shade; exact official shade packshot selected. Group approval remains pending.",
});
add([120, 121], {
  canonicalBrand: "Rare Beauty",
  canonicalProductName: "Liquid Touch Weightless Foundation",
  productPageUrl:
    "https://www.rarebeauty.com/products/liquid-touch-weightless-foundation-1",
  imageUrl: "",
  sourceDomain: "rarebeauty.com",
  confidence: "MEDIUM",
  researchNotes:
    "Official family page confirmed, but workbook shade labels #12 Light Warm and #11 Light Cool do not map deterministically to official shade codes. Commercial quantity also remains missing.",
});
add([197], {
  canonicalBrand: "SKIN1004",
  canonicalProductName: "Madagascar Centella Tone Brightening Glow Mask",
  productPageUrl:
    "https://www.skin1004.com/products/tone-brightening-glow-mask",
  imageUrl:
    "https://www.skin1004.com/cdn/shop/files/skin1004-tone-brightening-glow-mask-41978941997302.png?v=1729742876",
  sourceDomain: "skin1004.com",
  confidence: "HIGH",
  researchNotes:
    "Exact official single-sheet-mask identity and packshot confirmed.",
});
add([198], {
  canonicalBrand: "SKIN1004",
  canonicalProductName: "Madagascar Centella Poremizing Clarifying Mask",
  productPageUrl:
    "https://www.skin1004.com/products/poremizing-clarifying-mask?variant=47375967060214",
  imageUrl:
    "https://www.skin1004.com/cdn/shop/files/skin1004-poremizing-clarifying-mask-41978925318390.png?v=1729743046",
  sourceDomain: "skin1004.com",
  confidence: "HIGH",
  researchNotes:
    "Exact official pink Poremizing sheet-mask identity and packshot confirmed.",
});
add([208], {
  canonicalBrand: "Patchology",
  canonicalProductName: "Patchology Serve Chilled Eye Patches",
  productPageUrl: "https://www.patchology.com/collections/serve-chilled",
  imageUrl: "",
  sourceDomain: "patchology.com",
  confidence: "MEDIUM",
  researchNotes:
    "Official Serve Chilled collection confirms the Patchology brand correction; the workbook does not identify the exact eye-patch SKU or pack size.",
});
add([279], {
  canonicalBrand: "Clinique",
  canonicalProductName: "SPF 50 Mineral Sunscreen Fluid For Face - 30 ml",
  productPageUrl:
    "https://www.clinique.com/product/1661/40650/sun-protection-self-tanners/sun-protection/spf-50-mineral-sunscreen-fluid-for-face?size=1_fl._oz._%2F_30_ml",
  imageUrl: "",
  sourceDomain: "clinique.com",
  confidence: "HIGH",
  researchNotes:
    "Exact official 30 ml SPF 50 product page confirmed; direct image remains pending.",
});
add([280], {
  canonicalBrand: "Supergoop!",
  canonicalProductName: "Glowscreen SPF 40",
  productPageUrl: "https://supergoop.com/products/glowscreen-spf-40",
  imageUrl: "",
  sourceDomain: "supergoop.com",
  confidence: "MEDIUM",
  researchNotes:
    "Official product is SPF 40, while workbook says 45PF; identity requires owner confirmation.",
});
add([319], {
  canonicalBrand: "BYOMA",
  canonicalProductName: "BYOMA So Hydrated Set",
  productPageUrl: "https://uk.byoma.com/collections/shop-kits",
  imageUrl: "",
  sourceDomain: "uk.byoma.com",
  confidence: "MEDIUM",
  researchNotes:
    "Official collection confirms the So Hydrated fixed set; exact product URL/image remains unresolved.",
});
add([320], {
  canonicalBrand: "BYOMA",
  canonicalProductName: "BYOMA So Clear Set",
  productPageUrl: "https://uk.byoma.com/collections/shop-kits",
  imageUrl: "",
  sourceDomain: "uk.byoma.com",
  confidence: "MEDIUM",
  researchNotes:
    "Official collection confirms the So Clear fixed set; exact product URL/image remains unresolved.",
});

// Continuation pass: exact official or authorized-retailer identities and assets.
add([7], {
  canonicalBrand: "The Ordinary",
  canonicalProductName: "The Acne Set",
  productPageUrl: "https://theordinary.com/en-us/the-acne-set-100631.html",
  imageUrl:
    "https://theordinary.com/dw/image/v2/BFKJ_PRD/on/demandware.static/-/Sites-deciem-master/default/dw0d5a5ad1/Images/products/The%20Ordinary/ord-the-acne-set-us.png?sw=900&sh=900&sm=fit",
  sourceDomain: "theordinary.com",
  confidence: "HIGH",
  readySetStatus: "CONFIRMED_READY_SET",
  componentStatus: "COMPONENTS_CONFIRMED",
  setComponents: [
    "Glucoside Foaming Cleanser 50 ml",
    "Salicylic Acid 2% Solution 30 ml",
    "Natural Moisturizing Factors + Beta Glucan 30 ml",
  ],
  imageVariantMatch: "EXACT",
  proposedCategoryPath: "Skincare > Sets & Kits",
  researchNotes:
    "Official set page confirms the fixed three-product Acne Set and exact official packshot.",
});
add([8], {
  canonicalBrand: "The Ordinary",
  canonicalProductName: "Squalane + Amino Acids Lip Balm - 15 ml",
  productPageUrl:
    "https://theordinary.com/en-us/squalane-amino-acids-lip-balm-100657.html",
  imageUrl:
    "https://theordinary.com/dw/image/v2/BFKJ_PRD/on/demandware.static/-/Sites-deciem-master/default/dw99c8c0a6/Images/products/The%20Ordinary/ord-squalane-amino-acids-lip-balm-15ml.png?sw=900&sh=900&sm=fit",
  sourceDomain: "theordinary.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  researchNotes: "Exact official 15 ml lip balm page and packshot confirmed.",
});
add([11], {
  canonicalBrand: "Ole Henriksen",
  canonicalProductName: "Glow Even Brighter Set",
  productPageUrl:
    "https://www.adorebeauty.com.au/p/ole-henriksen/ole-henriksen-glow-even-brighter-set.html",
  imageUrl: "",
  sourceDomain: "adorebeauty.com.au",
  confidence: "HIGH",
  readySetStatus: "CONFIRMED_READY_SET",
  componentStatus: "COMPONENTS_CONFIRMED",
  setComponents: [
    "Truth Juice Daily Cleanser 60 ml",
    "Banana Bright+ Eye Crème 7 ml",
    "Banana Bright+ Instant Glow Moisturizer 35 ml",
  ],
  proposedCategoryPath: "Skincare > Sets & Kits",
  researchNotes:
    "Two established beauty retailers corroborate this fixed set; Adore Beauty documents all three component sizes. A direct asset was not accepted.",
});
add([12], {
  canonicalBrand: "Ole Henriksen",
  canonicalProductName: "C-Rush Brightening Gel Crème",
  productPageUrl:
    "https://olehenriksen.com/products/c-rush-brightening-gel-creme",
  imageUrl:
    "https://cdn.shopify.com/s/files/1/0615/7785/5148/files/CRushGelCreme_Silo.jpg?v=1686958325",
  sourceDomain: "olehenriksen.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  researchNotes: "Exact official product page and clean packshot confirmed.",
});
add([15], {
  canonicalBrand: "First Aid Beauty",
  canonicalProductName: "KP Bump Eraser Body Scrub 10% AHA",
  productPageUrl:
    "https://www.firstaidbeauty.com/products/kp-bump-eraser-body-scrub-aha",
  imageUrl:
    "https://cdn.shopify.com/s/files/1/0615/7352/9653/files/KPBumpEraserOG-8oz-Lead-FAB-US_3288b5a5-8c47-496e-97eb-3e0da4e23274.png?v=1783528291",
  sourceDomain: "firstaidbeauty.com",
  confidence: "HIGH",
  imageVariantMatch: "CANONICAL_PARENT",
  researchNotes:
    "Official page confirms the product family; workbook does not state size, so the canonical 8 oz family image is not asserted as a size match.",
});
add([19], {
  canonicalBrand: "Pixi",
  canonicalProductName: "Eye Patch Trio",
  productPageUrl: "https://www.pixibeauty.com/products/eye-patch-trio",
  imageUrl:
    "https://www.pixibeauty.com/cdn/shop/files/Pixi_Skintreats_EyePatches_November_2025_01_1200x600.jpg?v=1764021493",
  sourceDomain: "pixibeauty.com",
  confidence: "HIGH",
  readySetStatus: "CONFIRMED_READY_SET",
  componentStatus: "COMPONENTS_CONFIRMED",
  setComponents: ["DetoxifEYE", "BeautifEYE", "FortifEYE"],
  proposedCategoryPath: "Skincare > Sets & Kits",
  imageVariantMatch: "EXACT",
  researchNotes:
    "Official fixed trio page confirms all three eye-patch products and the official set image.",
});

const rhodeRows = [
  [
    21,
    "Sprinkle",
    "pocket-blush-sprinkle",
    "mainimage-SQ-sprinkle_1200x1200.png?v=1717624436",
  ],
  [
    22,
    "Piggy",
    "pocket-blush-piggy",
    "mainimage-SQ-piggy_1200x1200.png?v=1717624055",
  ],
  [
    23,
    "Toasted Teddy",
    "pocket-blush-toasted-teddy",
    "mainimage-SQ-toastedteddy_1200x1200.png?v=1717624446",
  ],
  [
    24,
    "Freckle",
    "pocket-blush-freckle",
    "mainimage-SQ-freckle_1200x1200.png?v=1717624461",
  ],
];
for (const [row, shade, handle, asset] of rhodeRows)
  add([row], {
    canonicalBrand: "rhode",
    canonicalProductName: "rhode Pocket Blush",
    productPageUrl: `https://www.rhodeskin.com/products/${handle}`,
    imageUrl: `https://www.rhodeskin.com/cdn/shop/files/${asset}`,
    sourceDomain: "rhodeskin.com",
    confidence: "HIGH",
    identityResolved: true,
    imageVariantMatch: "EXACT",
    researchNotes: `Official page confirms ${shade} as a Pocket Blush shade; exact official shade packshot selected.`,
  });
const lipShapeRows = [
  [25, "Lift", "lift", "lift-pls-main-png-sq_1200x1200.png?v=1736479484"],
  [26, "Press", "press", "PRESS-pls-main-png-sq_1200x1200.png?v=1736479509"],
  [27, "Bend", "bend", "BEND-pls-main-png-sq_1200x1200.png?v=1736479345"],
  [28, "Lunge", "lunge", "LUNGE-pls-main-png-sq_1200x1200.png?v=1736479492"],
  [29, "Twist", "twist", "TWIST-pls-main-png-sq_1200x1200.png?v=1736479535"],
];
for (const [row, shade, handle, asset] of lipShapeRows)
  add([row], {
    canonicalBrand: "rhode",
    canonicalProductName: "rhode Peptide Lip Shape",
    productPageUrl: `https://www.rhodeskin.com/products/peptide-lip-shape-${handle}`,
    imageUrl: `https://www.rhodeskin.com/cdn/shop/files/${asset}`,
    sourceDomain: "rhodeskin.com",
    confidence: "HIGH",
    identityResolved: true,
    imageVariantMatch: "EXACT",
    proposedCategoryPath: "Makeup > Lips > Lip Liner",
    researchNotes: `Official product page confirms ${shade} as a Peptide Lip Shape shade; exact packshot selected.`,
  });
add([30], {
  canonicalBrand: "rhode",
  canonicalProductName: "rhode Peptide Lip Tint",
  productPageUrl:
    "https://www.rhodeskin.com/products/peptide-lip-tint-salty-tan",
  imageUrl:
    "https://www.rhodeskin.com/cdn/shop/files/mainimage-saltytan-SQ_1200x1200.png?v=1718258327",
  sourceDomain: "rhodeskin.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  researchNotes: "Official Salty Tan shade page and exact packshot confirmed.",
});
add([31], {
  canonicalBrand: "rhode",
  canonicalProductName: "rhode Peptide Lip Tint",
  productPageUrl: "https://www.rhodeskin.com/products/peptide-lip-tint-toast",
  imageUrl:
    "https://www.rhodeskin.com/cdn/shop/files/toast-flatlay-square_1200x1200.png?v=1695253887",
  sourceDomain: "rhodeskin.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  researchNotes: "Official Toast shade page and exact packshot confirmed.",
});

add([51], {
  canonicalBrand: "Sephora Collection",
  canonicalProductName:
    "GLOW Brightening Gel Cream with Vitamin C + Polyglutamic Acid",
  productPageUrl:
    "https://www.sephora.com/product/brightening-gel-cream-P517919?skuId=2882827",
  imageUrl: "",
  sourceDomain: "sephora.com",
  confidence: "HIGH",
  identityResolved: true,
  researchNotes:
    "Exact Sephora product page confirmed; no direct image asset was accepted yet.",
});
add([67, 68], {
  canonicalBrand: "Sephora Collection",
  canonicalProductName: "Retractable Eyebrow Pencil Waterproof",
  productPageUrl:
    "https://www.sephora.com/product/retractable-brow-pencil-waterproof-P286513?skuId=2242956",
  imageUrl: "",
  sourceDomain: "sephora.com",
  confidence: "HIGH",
  identityResolved: true,
  researchNotes:
    "Authorized Sephora page confirms Midnight Brown and Rich Chestnut as shades of the same waterproof retractable brow pencil; direct assets remain pending.",
});

add([74, 75], {
  canonicalBrand: "Huda Beauty",
  canonicalProductName: "Faux Filler Extra Shine Lip Gloss",
  productPageUrl:
    "https://hudabeauty.com/en-us/products/faux-filler-extra-shine-lip-gloss-hb01251m",
  imageUrl:
    "https://cdn.shopify.com/s/files/1/0959/8962/9206/files/PDP-SECTION1-FAUXFILLERLIPGLOSS-GLASSY-TILE1_b384ae3b-ee06-4758-a70c-72126a0fc985.webp?v=1759616950",
  sourceDomain: "hudabeauty.com",
  confidence: "HIGH",
  imageVariantMatch: "CANONICAL_PARENT",
  researchNotes:
    "Official page confirms Posh and Sugar Baby as shades of the same 3.9 ml formula; neutral product-family imagery selected rather than asserting an exact shade.",
});
add([79, 80], {
  canonicalBrand: "Huda Beauty",
  canonicalProductName: "#FauxFilter Color Corrector",
  productPageUrl:
    "https://hudabeauty.com/us/en_US/huda-beauty/fauxfilter-color-corrector-blood-orange-HB01027.html",
  imageUrl: "",
  sourceDomain: "hudabeauty.com",
  confidence: "HIGH",
  researchNotes:
    "Official family page confirms Peach and Pink Pomelo variants of the same full-size corrector; no neutral or exact direct asset accepted yet.",
});
add([90, 91, 92, 93], {
  canonicalBrand: "Huda Beauty",
  canonicalProductName: "Easy Bake Loose Baking & Setting Powder",
  productPageUrl:
    "https://hudabeauty.com/en-us/products/easy-bake-loose-baking-setting-powder-hb00140m",
  imageUrl:
    "https://cdn.shopify.com/s/files/1/0959/8962/9206/files/PDP-SECTION1-EASYBAKELOOSEPOWDER-BANANABREAD-TILE1_a6995b11-65aa-41c9-8b8a-18540ef41440.webp?v=1759616885",
  sourceDomain: "hudabeauty.com",
  confidence: "HIGH",
  imageVariantMatch: "CANONICAL_PARENT",
  researchNotes:
    "Official page confirms all four workbook shades as selectable variants; canonical family imagery is retained as parent imagery only.",
});
add([94, 95], {
  canonicalBrand: "Huda Beauty",
  canonicalProductName: "Mini Easy Bake Loose Baking & Setting Powder",
  productPageUrl:
    "https://hudabeauty.com/en-us/products/mini-easy-bake-loose-baking-setting-powder-hb01420m",
  imageUrl:
    "https://cdn.shopify.com/s/files/1/0959/8962/9206/files/EASY-BAKE-MINI_PDP_PACKSHOT_FINAL_SUGARCOOKIE.jpg?v=1759616972",
  sourceDomain: "hudabeauty.com",
  confidence: "HIGH",
  imageVariantMatch: "CANONICAL_PARENT",
  researchNotes:
    "Official mini page confirms Cherry Blossom and Pound Cake as variants; canonical mini product imagery is parent-only.",
});
add([96, 97, 98, 99, 100], {
  canonicalBrand: "Huda Beauty",
  canonicalProductName: "Easy Blur Natural Airbrush Foundation",
  productPageUrl:
    "https://hudabeauty.com/en-us/products/easy-blur-natural-airbrush-foundation-with-niacinamide-hb01166m",
  imageUrl:
    "https://cdn.shopify.com/s/files/1/0959/8962/9206/files/PDP-SECTION1-EASYBLUR-400GMACCHIATO-TILE1.webp?v=1759616929",
  sourceDomain: "hudabeauty.com",
  confidence: "HIGH",
  imageVariantMatch: "CANONICAL_PARENT",
  researchNotes:
    "Official page confirms Shortbread 200B, Custard 220N, Macaroon 230N, Cream Puff 260W, and Latte 300N as one 30 ml configurable formula; image is parent-only.",
});
add([101, 102, 103, 104], {
  canonicalBrand: "Huda Beauty",
  canonicalProductName: "#FauxFilter Luminous Matte Concealer",
  productPageUrl:
    "https://hudabeauty.com/en-us/products/fauxfilter-luminous-matte-concealer-hb00855m",
  imageUrl:
    "https://cdn.shopify.com/s/files/1/0959/8962/9206/files/PDP-SECTION1-FFCONCEALER-GRAHAMCRACKER-TILE1_dbf38229-faea-48e6-bf08-76fb7fd7c070.webp?v=1759671989",
  sourceDomain: "hudabeauty.com",
  confidence: "HIGH",
  imageVariantMatch: "CANONICAL_PARENT",
  researchNotes:
    "Official page confirms all four workbook shade codes as one concealer formula; image is parent-only.",
});

add([118], {
  canonicalBrand: "Rare Beauty",
  canonicalProductName: "Soft Pinch Luminous Powder Blush",
  productPageUrl:
    "https://www.rarebeauty.com/collections/shop-all/products/soft-pinch-luminous-powder-blush",
  imageUrl:
    "https://cdn.shopify.com/s/files/1/0314/1143/7703/files/ECOMM-SOFT-PINCH-LUMINOUS-POWDER-BLUSH-HOPE.jpg?v=1711393177",
  sourceDomain: "rarebeauty.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  researchNotes:
    "Official page and product data confirm Hope and its exact packshot.",
});
add([119], {
  canonicalBrand: "Rare Beauty",
  canonicalProductName: "Soft Pinch Luminous Powder Blush",
  productPageUrl:
    "https://www.rarebeauty.com/collections/shop-all/products/soft-pinch-luminous-powder-blush",
  imageUrl:
    "https://cdn.shopify.com/s/files/1/0314/1143/7703/files/ECOMM-SOFT-PINCH-LUMINOUS-POWDER-BLUSH-CHEER.jpg?v=1762292447",
  sourceDomain: "rarebeauty.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  researchNotes:
    "Official page and product data confirm Cheer and its exact packshot.",
});
const rareConcealers = [
  [
    122,
    "160C",
    "Concealer-160C-SKU_57474b16-2f1d-47c2-b1bd-e3b36386fadf.jpg?v=1666328782",
  ],
  [
    123,
    "180W",
    "Concealer-180W-SKU_92c1671e-50be-46ca-8111-a88ce17ff6fa.jpg?v=1666328782",
  ],
];
for (const [row, shade, asset] of rareConcealers)
  add([row], {
    canonicalBrand: "Rare Beauty",
    canonicalProductName: "Liquid Touch Brightening Concealer",
    productPageUrl:
      "https://www.rarebeauty.com/products/liquid-touch-brightening-concealer",
    imageUrl: `https://cdn.shopify.com/s/files/1/0314/1143/7703/products/${asset}`,
    sourceDomain: "rarebeauty.com",
    confidence: "HIGH",
    imageVariantMatch: "EXACT",
    researchNotes: `Official product data confirms shade ${shade} and its exact packshot.`,
  });
const rareMeltingBlushes = [
  [124, "Nearly Rose", "Melting-Blush-NearlyRose-SKU.jpg?v=1697230800"],
  [125, "Nearly Apricot", "Melting-Blush-NearlyApricot-SKU.jpg?v=1697230800"],
];
for (const [row, shade, asset] of rareMeltingBlushes)
  add([row], {
    canonicalBrand: "Rare Beauty",
    canonicalProductName: "Stay Vulnerable Melting Blush",
    productPageUrl:
      "https://www.rarebeauty.com/collections/face/products/stay-vulnerable-melting-blush",
    imageUrl: `https://cdn.shopify.com/s/files/1/0314/1143/7703/products/${asset}`,
    sourceDomain: "rarebeauty.com",
    confidence: "HIGH",
    imageVariantMatch: "EXACT",
    researchNotes: `Official product data confirms ${shade} and its exact packshot.`,
  });
const rareBody = [
  [
    114,
    "Find Comfort Hydrating Body Lotion",
    "https://www.rarebeauty.com/collections/shop-all/products/find-comfort-hydrating-body-lotion",
    "find-comfort-body-lotion-closed-1440x1952.jpg?format=pjpg&v=1762289702&width=1440",
    "Body Care > Body Lotion",
  ],
  [
    115,
    "Find Comfort Body & Hair Fragrance Mist",
    "https://www.rarebeauty.com/collections/shop-all/products/find-comfort-body-hair-fragrance-mist",
    "find-comfort-body-hair-fragrance-mist-closed-1440x1952.jpg?format=pjpg&v=1762289703&width=1440",
    "Body Care > Fragrance & Body Mist",
  ],
  [
    116,
    "Find Comfort Gentle Exfoliating Body Wash",
    "https://www.rarebeauty.com/products/find-comfort-gentle-exfoliating-body-wash",
    "FIND-COMFORT-EXFOLIATING-BODY-WASH-ECOMM.jpg?format=pjpg&v=1762294840&width=1440",
    "Body Care > Body Wash & Scrub",
  ],
];
for (const [row, name, page, asset, category] of rareBody)
  add([row], {
    canonicalBrand: "Rare Beauty",
    canonicalProductName: name,
    productPageUrl: page,
    imageUrl: `https://www.rarebeauty.com/cdn/shop/files/${asset}`,
    sourceDomain: "rarebeauty.com",
    confidence: "HIGH",
    imageVariantMatch: "EXACT",
    proposedCategoryPath: category,
    researchNotes:
      "Exact official product page and official packshot confirmed.",
  });
add([117], {
  canonicalBrand: "Rare Beauty",
  canonicalProductName: "Positive Light Silky Touch Powder Highlighter",
  productPageUrl:
    "https://www.rarebeauty.com/collections/cheek/products/positive-light-silky-touch-highlighter",
  imageUrl:
    "https://www.rarebeauty.com/cdn/shop/products/positive-light-silky-touch-highlighter-enlighten-1440x1952.jpg?format=pjpg&v=1762283501&width=1440",
  sourceDomain: "rarebeauty.com",
  confidence: "MEDIUM",
  identityResolved: false,
  imageVariantMatch: "CANONICAL_PARENT",
  researchNotes:
    "Product line is confirmed, but the workbook omits the required highlighter shade; family image is provenance only pending shade identification.",
});

const saieFoundation = [
  [233, "8", "0028_Glowy_Super_Skin_Foundation_main_8.png?v=1734373724"],
  [234, "11", "0025_Glowy_Super_Skin_Foundation_main_11.png?v=1734373724"],
];
for (const [row, shade, asset] of saieFoundation)
  add([row], {
    canonicalBrand: "Saie",
    canonicalProductName: "Glowy Super Skin Tint Foundation",
    productPageUrl:
      "https://saiehello.com/products/glowy-super-skin-tint-foundation",
    imageUrl: `https://cdn.shopify.com/s/files/1/0272/1982/0604/products/${asset}`,
    sourceDomain: "saiehello.com",
    confidence: "HIGH",
    imageVariantMatch: "EXACT",
    researchNotes: `Official product data confirms shade ${shade} and exact packshot.`,
  });
add([235], {
  canonicalBrand: "Saie",
  canonicalProductName: "Glowy Super Gel",
  productPageUrl: "https://saiehello.com/products/glowy-super-gel-luminizer",
  imageUrl:
    "https://cdn.shopify.com/s/files/1/0272/1982/0604/files/GSG-sunglow.png?v=1774536964",
  sourceDomain: "saiehello.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  researchNotes:
    "Official product data confirms full-size Sunglow and exact packshot.",
});
add([236], {
  canonicalBrand: "Saie",
  canonicalProductName: "Glowy Super Gel",
  productPageUrl: "https://saiehello.com/products/glowy-super-gel-luminizer",
  imageUrl:
    "https://cdn.shopify.com/s/files/1/0272/1982/0604/files/GSG-roseglow.png?v=1774536964",
  sourceDomain: "saiehello.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  researchNotes:
    "Official product data confirms Roseglow; workbook explicitly identifies the mini size.",
});

const narsAfterglow = [
  [
    243,
    "Secret Lover",
    "https://www.narscosmetics.com/USA/secret-lover-afterglow-liquid-blush/0194251146027.html",
    "https://www.narscosmetics.com/dw/image/v2/BBSK_PRD/on/demandware.static/-/Sites-itemmaster_NARS/default/dw6a33520c/2023/December/AfterglowBlush/0194251146027_AfterglowBlush_SecretLover_1.png?sw=856&sh=750&sm=fit",
  ],
  [
    246,
    "Behave",
    "https://www.narscosmetics.com/USA/behave-afterglow-liquid-blush/0194251132037.html",
    "https://www.narscosmetics.com/dw/image/v2/BBSK_PRD/on/demandware.static/-/Sites-itemmaster_NARS/default/dwb070b93d/2023/December/AfterglowBlush/0194251132037_Behave_1.jpg?sw=856&sh=750&sm=fit",
  ],
  [
    248,
    "Brazen",
    "https://www.narscosmetics.com/USA/brazen-afterglow-liquid-blush/0194251132068.html",
    "https://www.narscosmetics.com/dw/image/v2/BBSK_PRD/on/demandware.static/-/Sites-itemmaster_NARS/default/dwf8225b42/2023/December/AfterglowBlush/0194251132068_Brazen_1.jpg?sw=856&sh=750&sm=fit",
  ],
];
for (const [row, shade, page, image] of narsAfterglow)
  add([row], {
    canonicalBrand: "NARS",
    canonicalProductName: "Afterglow Liquid Blush",
    productPageUrl: page,
    imageUrl: image,
    sourceDomain: "narscosmetics.com",
    confidence: "HIGH",
    imageVariantMatch: "EXACT",
    researchNotes: `Exact official ${shade} page and packshot confirmed.`,
  });
add([249], {
  canonicalBrand: "NARS",
  canonicalProductName: "Explicit Lipstick",
  productPageUrl:
    "https://www.narscosmetics.com/USA/explicit-lipstick/0194251136974.html",
  imageUrl:
    "https://www.narscosmetics.com/dw/image/v2/BBSK_PRD/on/demandware.static/-/Sites-itemmaster_NARS/default/dw77190d36/2024/July/ExplicitLipstick/Soldier/999NAC0000221_Soldier_Open_Closed_Insolent.jpg?sw=856&sh=750&sm=fit",
  sourceDomain: "narscosmetics.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  researchNotes: "Exact official 865 Insolent page and packshot confirmed.",
});
add([250], {
  canonicalBrand: "NARS",
  canonicalProductName: "Explicit Lipstick",
  productPageUrl:
    "https://www.narscosmetics.com/USA/explicit-lipstick/0194251146621.html",
  imageUrl:
    "https://www.narscosmetics.com/dw/image/v2/BBSK_PRD/on/demandware.static/-/Sites-itemmaster_NARS/default/dw2cdb4422/2024/December/AmourCollection/Lipstick/NARS_SP25_AmourCollection_PDPCrop_ExplicitLipstick_OnlyYours_Carton_Solider_GLBL.jpg?sw=856&sh=750&sm=fit",
  sourceDomain: "narscosmetics.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  researchNotes:
    "Exact official limited-edition 810 Only Yours page and packshot confirmed.",
});
add([253], {
  canonicalBrand: "NARS",
  canonicalProductName: "Powermatte Lipstick - Thunder Kiss",
  productPageUrl:
    "https://www.narscosmetics.com/USA/thunder-kiss-powermatte-lipstick/0194251133553.html",
  imageUrl:
    "https://www.narscosmetics.com/dw/image/v2/BBSK_PRD/on/demandware.static/-/Sites-itemmaster_NARS/default/dw1dc5e58e/2023/October/PowermatteLipstick/0194251133553_PMLS_ThunderKiss_1.jpg?sw=856&sh=750&sm=fit",
  sourceDomain: "narscosmetics.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  researchNotes:
    "Exact official Thunder Kiss identity and image confirmed; the group remains pending because row 252 has no shade.",
});
add([259], {
  canonicalBrand: "NARS",
  canonicalProductName: "Soft Matte Complete Foundation",
  productPageUrl:
    "https://www.narscosmetics.com/USA/yukon-soft-matte-complete-foundation/0194251004006.html",
  imageUrl:
    "https://www.narscosmetics.com/dw/image/v2/BBSK_PRD/on/demandware.static/-/Sites-itemmaster_NARS/default/dwd4c547d4/2020/September/Foundation/Yukon/0194251004006_1.jpg?sw=856&sh=750&sm=fit",
  sourceDomain: "narscosmetics.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  researchNotes: "Exact official Light 2.5 Yukon page and packshot confirmed.",
});

add([266, 267], {
  canonicalBrand: "Milk Makeup",
  canonicalProductName: "Lip + Cheek Cream Blush Stick",
  productPageUrl:
    "https://www.sephora.com/product/milk-lip-cheek-cream-blush-stick-P437097",
  imageUrl: "",
  sourceDomain: "sephora.com",
  confidence: "HIGH",
  identityResolved: true,
  researchNotes:
    "Authorized Sephora listing confirms Pep and Quirk as shades of the same 0.21 oz formula; clean direct shade assets remain pending.",
});

add([297], {
  canonicalBrand: "Tarte",
  canonicalProductName: "Maracuja Juicy Lip Icons Plumping Lip Oil & Liner Duo",
  productPageUrl:
    "https://tartecosmetics.com/products/maracuja-juicy-lip-icons-plumping-lip-oil-liner-duo",
  imageUrl:
    "https://cdn.shopify.com/s/files/1/0898/4972/4950/files/common__maracuja-juicy-lip-icons-oil-_-liner-duo-mixed-berries__01.jpg?v=1773346613",
  sourceDomain: "tartecosmetics.com",
  confidence: "HIGH",
  identityResolved: true,
  readySetStatus: "CONFIRMED_READY_SET",
  componentStatus: "COMPONENTS_CONFIRMED",
  setComponents: ["Maracuja Juicy Lip Oil", "Maracuja Juicy Lip Liner"],
  proposedCategoryPath: "Makeup > Lips > Lip Sets",
  imageVariantMatch: "EXACT",
  researchNotes:
    "Exact official mixed-berries fixed duo page, component types, and packshot confirmed.",
});
const tarteConcealers = [
  [
    299,
    "22N light neutral",
    "unique__846733046294__shape-tape-ultra-creamy-concealer-22N-light-neutral__01.jpg?v=1767996026",
  ],
  [
    300,
    "27H light-medium honey",
    "unique__846733046317__shape-tape-ultra-creamy-concealer-27H-light-medium-honey__01.jpg?v=1767996026",
  ],
  [
    301,
    "27S light-medium sand",
    "unique__846733046324__shape-tape-ultra-creamy-concealer-27S-light-medium-sand__01.jpg?v=1767996026",
  ],
  [
    302,
    "12N fair neutral",
    "unique__846733046249__shape-tape-ultra-creamy-concealer-12N-fair-neutral__01.jpg?v=1767996026",
  ],
];
for (const [row, shade, asset] of tarteConcealers)
  add([row], {
    canonicalBrand: "Tarte",
    canonicalProductName: "Shape Tape Ultra Creamy Concealer",
    productPageUrl:
      "https://tartecosmetics.com/products/shape-tape-creamy-concealer",
    imageUrl: `https://cdn.shopify.com/s/files/1/0898/4972/4950/files/${asset}`,
    sourceDomain: "tartecosmetics.com",
    confidence: "HIGH",
    imageVariantMatch: "EXACT",
    researchNotes: `Official product data confirms ${shade} and exact packshot.`,
  });

add([157], {
  canonicalBrand: "Murad",
  canonicalProductName: "Essential-C Cleanser",
  productPageUrl: "https://www.murad.com/products/new-essential-c-cleanser",
  imageUrl:
    "https://www.murad.com/cdn/shop/files/690352_EssC_Cleanser_Site_Murad_Carousel_1_Soldier.png?v=1762439991",
  sourceDomain: "murad.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  researchNotes: "Exact official cleanser page and packshot confirmed.",
});
for (const [row, name, page, image] of [
  [
    215,
    "Modern Renaissance Eyeshadow Palette",
    "https://www.anastasiabeverlyhills.com/products/modern-renaissance-palette",
    "",
  ],
  [
    216,
    "Rose Metals Eyeshadow Palette",
    "https://www.anastasiabeverlyhills.com/products/rose-metals-palette",
    "https://www.anastasiabeverlyhills.com/cdn/shop/files/RoseMetalsPaletteABH_092622_RoseMetalPalette_WEB-Standard_Hero_optimized.jpg?v=1762270056&width=2000",
  ],
  [
    217,
    "Nouveau Eyeshadow Palette",
    "https://www.anastasiabeverlyhills.com/products/nouveau-palette",
    "https://www.anastasiabeverlyhills.com/cdn/shop/files/NouveauPaletteABH_060122_Nouveau_WEB-Standard_Open_Hero_optimized.jpg?v=1762270048&width=2000",
  ],
])
  add([row], {
    canonicalBrand: "Anastasia Beverly Hills",
    canonicalProductName: name,
    productPageUrl: page,
    imageUrl: image,
    sourceDomain: "anastasiabeverlyhills.com",
    confidence: "HIGH",
    imageVariantMatch: "EXACT",
    researchNotes: image
      ? "Exact official palette page and official product image confirmed."
      : "Exact official palette page confirmed; a direct product asset was not accepted.",
  });

add([149], {
  canonicalBrand: "Isle of Paradise",
  canonicalProductName: "Face + Body Bronzing Brush",
  productPageUrl:
    "https://theisleofparadise.com/products/face-body-bronzing-brush",
  imageUrl:
    "https://cdn.shopify.com/s/files/1/0977/7302/7641/files/89103100_IOPBronzingBrush_01.jpg?v=1773156212",
  sourceDomain: "theisleofparadise.com",
  confidence: "HIGH",
  identityResolved: true,
  imageVariantMatch: "EXACT",
  proposedCategoryPath: "Makeup > Tools & Accessories",
  researchNotes:
    "Exact official product name resolves the previously unknown brand as Isle of Paradise; official packshot selected.",
});
add([153], {
  canonicalBrand: "Sol de Janeiro",
  canonicalProductName: "Cheirosa 62 Perfume Mist - 240 ml",
  productPageUrl:
    "https://soldejaneiro.com/products/cheirosa-62-hair-body-fragrance-mist",
  imageUrl:
    "https://cdn.shopify.com/s/files/1/2826/2250/files/Cheriosa62_perfume_Mist_240mL_Sol_de_Janeiro_0-webp.webp?v=1720730189",
  sourceDomain: "soldejaneiro.com",
  confidence: "HIGH",
  identityResolved: true,
  imageVariantMatch: "EXACT",
  proposedCategoryPath: "Body Care > Fragrance & Body Mist",
  researchNotes:
    "Official page confirms the 240 ml large size of Cheirosa 62 Perfume Mist and exact packshot.",
});
add([242], {
  canonicalBrand: "NARS",
  canonicalProductName: "Powder Blush - 956 Foreplay",
  productPageUrl:
    "https://www.narscosmetics.com/USA/foreplay-powder-blush/0194251140520.html",
  imageUrl:
    "https://www.narscosmetics.com/dw/image/v2/BBSK_PRD/on/demandware.static/-/Sites-itemmaster_NARS/default/dwc3adb9e3/2025/January/Blush/NARS_SP25_Blush_PDPCrop_Soldier_Swatch_AllureBeautySeal_Foreplay_GLBL.jpg?sw=856&sh=750&sm=fit",
  sourceDomain: "narscosmetics.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  researchNotes:
    "Exact official 956 Foreplay blush page and packshot confirmed.",
});

add([50], {
  canonicalBrand: "Sephora Collection",
  canonicalProductName: "Pillow Dream Makeup Sponge Set",
  productPageUrl:
    "https://www.sephora.com/ca/fr/product/dream-makeup-sponge-set-P520103",
  imageUrl: "",
  sourceDomain: "sephora.com",
  confidence: "HIGH",
  readySetStatus: "CONFIRMED_READY_SET",
  componentStatus: "COMPONENTS_INCOMPLETE",
  proposedCategoryPath: "Makeup > Tools & Accessories",
  researchNotes:
    "Exact authorized Sephora fixed sponge-set page confirmed; direct image and exact piece inventory remain pending.",
});
add([135], {
  canonicalBrand: "Redken",
  canonicalProductName:
    "Acidic Color Gloss Heat Protection Leave-In Treatment - 200 ml",
  productPageUrl:
    "https://www.redken.com/hair-care/acidic-color-gloss-heat-protection-leave-in-treatment.html",
  imageUrl: "",
  sourceDomain: "redken.com",
  confidence: "HIGH",
  imageVariantMatch: "EXACT",
  proposedCategoryPath: "Haircare > Treatments",
  researchNotes:
    "Exact official 200 ml leave-in heat-protection treatment page confirmed; direct asset was not accepted.",
});
add([172], {
  canonicalBrand: "Goli Nutrition",
  canonicalProductName: "Apple Cider Vinegar Gummies",
  productPageUrl: "https://goli.com/pages/goli-acv",
  imageUrl: "",
  sourceDomain: "goli.com",
  confidence: "HIGH",
  proposedCategoryPath: "Supplements > Wellness Supplements",
  researchNotes:
    "Official product page confirms the standard Apple Cider Vinegar Gummies; page social image was only a logo and was rejected.",
});
add([173], {
  canonicalBrand: "Goli Nutrition",
  canonicalProductName: "Zero Sugar Apple Cider Vinegar Gummies",
  productPageUrl: "https://goli.com/pages/shop-zero-sugar-acv",
  imageUrl: "",
  sourceDomain: "goli.com",
  confidence: "HIGH",
  proposedCategoryPath: "Supplements > Wellness Supplements",
  researchNotes:
    "Official page confirms the distinct zero-sugar ACV product; logo-only social image was rejected.",
});
add([226, 227], {
  canonicalBrand: "NYX Professional Makeup",
  canonicalProductName: "Lip Lingerie Lip Liner Stain",
  productPageUrl:
    "https://www.nyxcosmetics.com/lip/lip-liner/lip-lingerie-lip-liner-stain/NYX_1162.html",
  imageUrl: "",
  sourceDomain: "nyxcosmetics.com",
  confidence: "HIGH",
  identityResolved: true,
  researchNotes:
    "Official page confirms Cuff Me and After Hours as shades of the same liner-stain formula; direct shade assets remain pending.",
});
add([262, 263, 264], {
  canonicalBrand: "Milk Makeup",
  canonicalProductName: "Odyssey Hydrating Non-Sticky Lip Oil Gloss",
  productPageUrl:
    "https://www.boots.com/milk-makeup-odyssey-lip-gloss-6-5ml-10343509",
  imageUrl: "",
  sourceDomain: "boots.com",
  confidence: "HIGH",
  identityResolved: true,
  researchNotes:
    "Boots and Space NK corroborate Quest, Soul Search, and Werk Trip as shades of the same 6.5 ml Odyssey Lip Oil Gloss; direct shade assets remain pending.",
});
add([319], {
  canonicalBrand: "BYOMA",
  canonicalProductName: "So Hydrated Set",
  productPageUrl: "https://uk.byoma.com/collections/shop-kits",
  imageUrl: "",
  sourceDomain: "uk.byoma.com",
  confidence: "HIGH",
  readySetStatus: "CONFIRMED_READY_SET",
  componentStatus: "COMPONENTS_INCOMPLETE",
  proposedCategoryPath: "Skincare > Sets & Kits",
  researchNotes:
    "Official kit collection confirms So Hydrated as a fixed commercial set; exact components and direct asset remain incomplete.",
});
add([320], {
  canonicalBrand: "BYOMA",
  canonicalProductName: "So Clear Set",
  productPageUrl: "https://uk.byoma.com/collections/shop-kits",
  imageUrl: "",
  sourceDomain: "uk.byoma.com",
  confidence: "HIGH",
  readySetStatus: "CONFIRMED_READY_SET",
  componentStatus: "COMPONENTS_INCOMPLETE",
  proposedCategoryPath: "Skincare > Sets & Kits",
  researchNotes:
    "Official kit collection confirms So Clear as a fixed commercial set; exact components and direct asset remain incomplete.",
});

const concreteAmbiguities = new Map([
  [
    9,
    "The title does not identify which discontinued Lip & Lash set edition or component sizes are stocked.",
  ],
  [
    14,
    "First Aid Beauty currently sells multiple facial sunscreens; the workbook provides no SPF, formula, or size.",
  ],
  [
    37,
    "“Gateway Set” does not map to a unique Sephora Collection set title or edition.",
  ],
  [
    52,
    "Size Up mascara has documented Black, Brown, and Blue shades, but no Gray shade; the workbook color may be a packaging note or transcription error.",
  ],
  [
    58,
    "Sephora Collection sells multiple mascara formulas and the workbook supplies no line name.",
  ],
  [
    59,
    "“Glossed” does not uniquely identify a Sephora Collection gloss product or set.",
  ],
  [
    61,
    "Cream Lip Stain is a multi-shade line and the workbook omits the shade.",
  ],
  [
    64,
    "The entry appears to combine contour shades 1 and 2 but does not establish whether this is one palette, two units, or variants.",
  ],
  [77, "“Lip Matte” omits Huda Beauty formula, shade, and size."],
  [
    81,
    "The pink Huda mascara packaging does not uniquely distinguish the mascara formula.",
  ],
  [
    82,
    "The black Huda mascara packaging does not uniquely distinguish the mascara formula.",
  ],
  [
    117,
    "Positive Light Silky Touch Highlighter is confirmed, but the workbook omits its inventory-bearing shade.",
  ],
  [
    120,
    "The family is confirmed, but “#12 Light Warm” does not map deterministically to Rare Beauty’s official shade codes; quantity is also missing.",
  ],
  [
    121,
    "The family is confirmed, but “#11 Light Cool” does not map deterministically to Rare Beauty’s official shade codes; quantity is also missing.",
  ],
  [
    128,
    "The row appears to combine a Rare Beauty item with a Sephora makeup bag but does not define a documented fixed set or separate units.",
  ],
  [
    139,
    "The row combines Pure Gold and Rose Gold bronzing drops without defining whether it is one set, two products, or selectable variants.",
  ],
  [
    155,
    "“Multi Vitamin C” does not uniquely distinguish Murad’s serum, oil, or discontinued vitamin-C products.",
  ],
  [
    163,
    "Green Murad packaging is not enough to distinguish the Retinol Youth Renewal serum, night cream, or eye serum.",
  ],
  [
    169,
    "The under-eye corrector identity is likely Bye Bye Under Eye, but the formula and required shade are not specified.",
  ],
  [
    170,
    "“Airbrush 113” does not match a currently corroborated IT Brushes product number; #113 and #114 results conflict.",
  ],
  [
    174,
    "One workbook row combines standard Sleep and Extra Strength Sleep with two prices, so it is not one deterministic sellable record.",
  ],
  [
    176,
    "“Habit Hair Growth” lacks a corroborated manufacturer/formula/count and may refer to more than one supplement brand.",
  ],
  [
    207,
    "The Skin 2.0 eye-pad title is truncated after “Vitamin,” so the exact formula cannot be established.",
  ],
  [
    212,
    "The row records five brow pencils across three shades as one item, but no documented fixed set or per-shade stock allocation is defined.",
  ],
  [
    219,
    "Luminous Foundation is a multi-shade line and the workbook supplies only 30 ml, with no shade.",
  ],
  [
    240,
    "The Real Techniques brush row supplies no collection, kit name, or brush number.",
  ],
  [
    252,
    "Powermatte Lipstick is a multi-shade line and this row has no shade, making its SKU and relationship to Thunder Kiss indeterminate.",
  ],
  [
    255,
    "Powermatte High-Intensity Lip Pencil is a multi-shade line and the workbook omits the shade.",
  ],
  [
    256,
    "Soft Matte Advanced Perfecting Powder requires a shade; none is supplied.",
  ],
  [
    257,
    "Aura Illuminating Face & Body Powder could not be matched to a unique current or archived NARS SKU.",
  ],
  [
    258,
    "Soft Matte Complete Foundation is confirmed, but “Medium 3” is insufficient to distinguish legacy M3 Stromboli from current MD3 Cadiz naming.",
  ],
  [
    268,
    "“Milk Primer” could be Hydro Grip, Pore Eclipse, or another Milk Makeup primer; formula and size are omitted.",
  ],
  [
    270,
    "“MAC Prep + Prime” is a product family, not a unique SKU; formula and size are omitted.",
  ],
  [
    274,
    "Locked Kiss is a multi-shade lipstick line and the workbook omits the shade.",
  ],
  [
    277,
    "MAC sells numerous eyeshadow palettes; no palette name, colorway, or pan count is supplied.",
  ],
  [
    280,
    "The official Supergoop product is Glowscreen SPF 40, while the workbook states 45PF; this could be a transcription error or a different regional product.",
  ],
  [
    287,
    "Vanish Blush Stick is a multi-shade line and the workbook omits the shade.",
  ],
  [
    298,
    "Colored Clay CC Undereye Corrector is shade-bearing and the workbook omits the shade.",
  ],
]);

function unresolvedReason(record) {
  if (concreteAmbiguities.has(record.sourceRow))
    return concreteAmbiguities.get(record.sourceRow);
  if (/\b(set|kit|duo|trio|bundle|calendar)\b/i.test(record.originalName))
    return "The title suggests a fixed set, but an exact authorized listing, edition, and/or component inventory could not be corroborated without risking a seasonal-set mismatch.";
  return "No authorized source yielded both an unambiguous exact SKU identity and a policy-compliant direct image; retained for review to avoid a wrong size, shade, formula, or edition.";
}

const document = JSON.parse(await readFile(file, "utf8"));
for (const record of document.records) {
  record.researchAttempted = true;
  if (evidence.has(record.sourceRow))
    Object.assign(record, evidence.get(record.sourceRow));
  else record.researchNotes = unresolvedReason(record);
  record.imageStatus = !record.imageUrl
    ? "IMAGE_MISSING"
    : record.imageVariantMatch === "EXACT"
      ? "IMAGE_APPROVED"
      : "IMAGE_REVIEW";
}
await writeFile(file, `${JSON.stringify(document, null, 2)}\n`);
console.log(
  `Applied ${evidence.size} evidence records across ${document.records.length} authoritative rows.`
);
