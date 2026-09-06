/**
 * The prepared brand-logo pack, resolved through Vite.
 *
 * The assets were already in the repository but lived outside the client
 * source tree, so the bundler never saw them and nothing could reference one
 * -- which is why none of them has ever rendered. They are now committed
 * under src/assets/brands, keyed by the same normalised slug the pack itself
 * uses, and resolved here so the build emits exactly the files that are used.
 *
 * Matching is by slug equality and nothing else. A brand whose slug has no
 * asset simply has no logo; nothing is guessed from a name, because a wrong
 * logo beside a real brand is worse than no logo at all.
 */
const MODULES = import.meta.glob("../assets/brands/*.{svg,png,webp,jpg,jpeg}", {
  query: "?url",
  import: "default",
  eager: true,
});

const LOGOS = new Map(
  Object.entries(MODULES).map(([path, url]) => [
    path
      .split("/")
      .pop()
      .replace(/\.[^.]+$/, ""),
    url,
  ])
);

/**
 * Assets that exist but cannot be shown, and why.
 *
 * Established by rendering all 64 committed files on the cream the Brands
 * row actually uses, and by opening the doubtful ones at their natural
 * size. Two failures turned up, and neither is fixable in CSS:
 *
 * - light: the mark is white or near-white, drawn for a dark header. On
 *   ivory it renders as an empty tile. The pack holds no dark variant for
 *   any of them -- checked against brand-logos/manifest.csv and the
 *   originals/ and web/ directories -- and recolouring somebody's
 *   trademark is not ours to do.
 * - truncated: the file itself is cut off. cosrx.png is 129x27 and ends at
 *   "COSR"; toy-factory.png reads "toyfacto"; natures-truth.png stops at
 *   "NATURE'S TRU". Nothing downstream can restore pixels that were never
 *   saved.
 *
 * Same judgement the matcher already makes about a missing asset: a wrong
 * or invisible logo beside a real brand is worse than no logo at all. These
 * brands stay reachable -- Shop still filters to them by slug -- they are
 * simply not advertised by a broken mark. Delete an entry the day a good
 * asset lands.
 */
export const UNUSABLE_LOGOS = new Map([
  ["byoma", "light"],
  ["cala", "light"],
  ["elf-cosmetics", "light"],
  ["huda-beauty", "light, truncated"],
  ["laura-mercier", "light"],
  ["maybelline", "light"],
  ["melt-cosmetics", "light"],
  ["peter-thomas-roth", "light"],
  ["plum-beauty", "light"],
  ["sephora-collection", "light"],
  ["too-faced", "light"],
  ["wet-brush", "light, truncated"],
  ["cosrx", "truncated"],
  ["natures-truth", "truncated"],
  ["pinky-b-beauty", "truncated"],
  ["toy-factory", "truncated"],
]);

/** The committed logo for this brand slug, or null when none is usable. */
export function brandLogoUrl(slug) {
  if (typeof slug !== "string" || UNUSABLE_LOGOS.has(slug)) return null;
  return LOGOS.get(slug) || null;
}

/** How many brand logos the pack actually provides. */
export const brandLogoCount = LOGOS.size;

/**
 * The brands to show, in the order the catalogue gives them: real catalogue
 * brands that have a real asset, de-duplicated by slug, capped so the
 * homepage shows a curated row rather than the entire pack.
 */
export function brandsWithLogos(brands = [], limit = 10) {
  const seen = new Set();
  const matched = [];
  for (const brand of brands) {
    const slug = brand?.slug;
    if (!slug || seen.has(slug)) continue;
    const logo = brandLogoUrl(slug);
    if (!logo) continue;
    seen.add(slug);
    matched.push({ ...brand, logo });
    if (matched.length >= limit) break;
  }
  return matched;
}

/**
 * The brand slug a name will resolve to.
 *
 * Mirrors the server's `slugify` (server/utils/catalogValidation.js) exactly,
 * because that is what `publicBrandSlugs` runs over the brand name to produce
 * the key this pack is filed under. Duplicated rather than shared: the client
 * and server have no shared module boundary in this project, and the rule is
 * four lines of pure string handling with no branching.
 *
 * The server appends a short id suffix when two brands slugify identically.
 * That cannot be known before the row exists, so a preview computed here is
 * the base slug -- right in every case except an unsaved duplicate name, where
 * the authoritative slug arrives with the saved brand anyway.
 */
export function brandSlugFor(name) {
  return String(name ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Why a slug has no logo, so the UI can say something specific instead of
 * "no logo": either the pack has no file at all, or it has one that is
 * knowingly unusable (see UNUSABLE_LOGOS above).
 */
export function brandLogoStatus(slug) {
  if (!slug) return { state: "none" };
  if (UNUSABLE_LOGOS.has(slug))
    return { state: "unusable", reason: UNUSABLE_LOGOS.get(slug) };
  return LOGOS.has(slug) ? { state: "matched" } : { state: "none" };
}

/**
 * Every logo in the pack that can actually be shown, slug-sorted.
 *
 * Used by the picker in the Add/Edit Brand modal so an admin can see what the
 * pack covers rather than guessing whether a name will match.
 */
export function availableBrandLogos() {
  return [...LOGOS.entries()]
    .filter(([slug]) => !UNUSABLE_LOGOS.has(slug))
    .map(([slug, url]) => ({ slug, url }))
    .sort((left, right) => left.slug.localeCompare(right.slug));
}
