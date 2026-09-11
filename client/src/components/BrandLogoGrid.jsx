import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { logoSources } from "../utils/storefrontBrandLogo.js";

/* Below this a grid stops helping: four logos across five tracks leaves a
   ragged part-row that reads as missing content rather than as a short
   list. A centred row states the true count instead. */
const COMPACT_ROW_MAX = 4;

/**
 * One brand tile.
 *
 * The logo is decorative because the button has an accessible shop label,
 * so a screen reader announces the brand once rather than twice. A source
 * that fails to load steps to the next one in the chain -- an upload falls
 * back to the pack match if there is one -- and once the chain is exhausted
 * the tile removes itself rather than showing a name or a broken-image icon.
 * Cosmic Beauty's brand row is logo-only; a text tile is not a fallback
 * here, it is a different design the section does not use.
 */
function BrandTile({ brand, sources }) {
  const navigate = useNavigate();
  const [index, setIndex] = useState(0);
  if (index >= sources.length) return null;
  return (
    <li className="storefront-brand-tile">
      <button
        type="button"
        className="storefront-brand-action"
        aria-label={`Shop ${brand.name}`}
        onClick={() => navigate(`/shop?brand=${brand.slug}`)}
      >
        {/* A declared box so the browser reserves the tile before the file
            arrives. The pack mixes wide wordmarks with square monograms, so
            no single ratio is true for all of them -- 120x30 states the
            rendered height exactly and a typical wordmark width, and CSS
            (`width: auto; max-width: 100%; height: 30px`) still decides the
            final size once the real one is known. An uploaded logo shares
            the same box: `object-fit: contain` keeps it from distorting or
            overflowing, and a transparent source stays transparent since
            nothing here paints a background behind it. */}
        <img
          key={sources[index]}
          src={sources[index]}
          alt=""
          width="120"
          height="30"
          loading="lazy"
          onError={() => setIndex((current) => current + 1)}
        />
      </button>
    </li>
  );
}

/**
 * The homepage Brands row.
 *
 * Every brand shown is one the catalogue actually returned and one with a
 * real source to render -- an uploaded logo or a packed match; nothing is
 * invented and nothing is matched by guesswork. Logos are normalised by
 * their container -- a fixed tile height with the image contained inside
 * it -- so a wide wordmark and a tall monogram sit on the same line without
 * either being stretched or cropped to force a uniform box.
 */
export default function BrandLogoGrid({ brands = [], limit = 10 }) {
  const seen = new Set();
  const shown = [];
  for (const brand of brands) {
    if (!brand?.slug || seen.has(brand.slug)) continue;
    const sources = logoSources(brand);
    if (!sources.length) continue;
    seen.add(brand.slug);
    shown.push({ brand, sources });
    if (shown.length >= limit) break;
  }
  if (!shown.length) return null;
  const compact = shown.length <= COMPACT_ROW_MAX;
  return (
    <ul className={`storefront-brand-logos${compact ? " is-compact-row" : ""}`}>
      {shown.map(({ brand, sources }) => (
        <BrandTile key={brand.slug} brand={brand} sources={sources} />
      ))}
    </ul>
  );
}
