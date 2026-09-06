/**
 * The cover photo on a top-level category card.
 *
 * These are FIXED local assets, not uploads and not a remote image service:
 * `client/src/assets/categories/*.webp`, built once from the product
 * photography already in this repo (catalog-import/images) and imported here
 * so Vite fingerprints and serves them like any other bundled asset.
 *
 * A category resolves to a photo by keyword on its name, so "Makeup" gets the
 * makeup photo on every load, on every machine. Anything unrecognised gets
 * `default.webp` -- one deliberate fallback image, never a random pick.
 *
 * catalog_categories still has no image column and this component does not
 * add one. When per-category uploads arrive, the change is to prefer
 * `item.imageUrl` here and keep this map as the fallback.
 */
import bodyCare from "../assets/categories/body-care.webp";
import defaultCover from "../assets/categories/default.webp";
import eyes from "../assets/categories/eyes.webp";
import face from "../assets/categories/face.webp";
import fragrance from "../assets/categories/fragrance.webp";
import haircare from "../assets/categories/haircare.webp";
import lips from "../assets/categories/lips.webp";
import makeup from "../assets/categories/makeup.webp";
import nails from "../assets/categories/nails.webp";
import skincare from "../assets/categories/skincare.webp";
import supplements from "../assets/categories/supplements.webp";
import tools from "../assets/categories/tools.webp";

/* First keyword found in the name wins, so the order matters: "Makeup
   Brushes" should read as tools, and "Lip Balm" as lips rather than as the
   broader Makeup photo. */
const RULES = [
  {
    photo: tools,
    match: ["tool", "brush", "sponge", "blender", "applicator", "accessor"],
  },
  { photo: nails, match: ["nail", "manicure", "pedicure"] },
  { photo: lips, match: ["lip"] },
  { photo: eyes, match: ["eye", "brow", "lash", "mascara"] },
  {
    photo: fragrance,
    match: ["fragrance", "perfume", "cologne", "scent", "eau de"],
  },
  {
    photo: haircare,
    match: ["hair", "shampoo", "conditioner", "styling", "scalp"],
  },
  {
    photo: supplements,
    match: ["supplement", "vitamin", "wellness", "ingestible", "nutrition"],
  },
  {
    photo: bodyCare,
    match: ["body", "bath", "shower", "hand", "foot", "sun", "deodorant"],
  },
  {
    photo: skincare,
    match: [
      "skincare",
      "skin care",
      "serum",
      "cleanser",
      "moistur",
      "mask",
      "toner",
      "treatment",
    ],
  },
  {
    photo: face,
    match: [
      "face",
      "foundation",
      "concealer",
      "blush",
      "bronzer",
      "powder",
      "primer",
    ],
  },
  {
    photo: makeup,
    match: ["makeup", "make-up", "cosmetic", "colour", "color"],
  },
];

function coverPhotoFor(name = "") {
  const key = name.trim().toLowerCase();
  return (
    RULES.find(({ match }) => match.some((term) => key.includes(term)))
      ?.photo ?? defaultCover
  );
}

/**
 * Decorative: the category name sits directly above this in the card head,
 * so the photo repeats information rather than adding any. An empty alt is
 * the correct choice -- a described one would make every card announce its
 * name twice.
 */
export default function CategoryCoverArt({ name }) {
  return (
    <div className="category-cover">
      <img
        src={coverPhotoFor(name)}
        alt=""
        loading="lazy"
        decoding="async"
        width="1200"
        height="675"
      />
    </div>
  );
}
