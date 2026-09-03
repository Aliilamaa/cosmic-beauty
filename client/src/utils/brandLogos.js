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

/** The committed logo for this brand slug, or null when none exists. */
export function brandLogoUrl(slug) {
  return (typeof slug === "string" && LOGOS.get(slug)) || null;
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
