import { brandLogoUrl } from "./brandLogos.js";
import { brandLogoImageUrl } from "../services/storefrontApi.js";

/**
 * The storefront's own logo resolution: a persisted upload first, the
 * bundled pack second. Kept out of utils/brandLogos.js on purpose -- that
 * module only ever answers "is there a packed file for this slug", which is
 * exactly the fallback it has always been and stays. The upload always
 * sorts first: a brand with both a stored logo and a packed match shows the
 * stored one, because it is the merchant's own chosen mark and the pack is
 * only ever a stand-in for a brand that has not uploaded one.
 *
 * A separate module rather than living in BrandLogoGrid.jsx so it can be
 * imported by both the grid and the landing page without either exporting
 * anything besides its component (react-refresh's own rule for that).
 */
export function logoSources(brand) {
  const sources = [];
  if (brand?.logo?.id) sources.push(brandLogoImageUrl(brand.logo.id));
  const packed = brandLogoUrl(brand?.slug);
  if (packed) sources.push(packed);
  return sources;
}

/** Whether a brand has anything at all to render -- an upload or a pack match. */
export function hasStorefrontLogo(brand) {
  return logoSources(brand).length > 0;
}
