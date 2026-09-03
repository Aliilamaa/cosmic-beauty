import { useState } from "react";
import { Link } from "react-router-dom";
import { brandsWithLogos } from "../utils/brandLogos.js";

/**
 * One brand tile. The logo is decorative because the link is already named
 * by its own text, so a screen reader announces the brand once rather than
 * twice. If the asset fails to load, the tile falls back to that name -- a
 * broken logo costs one tile, never the section.
 */
function BrandTile({ brand }) {
  const [failed, setFailed] = useState(false);
  return (
    <li className="storefront-brand-tile">
      <Link to={`/shop?brand=${brand.slug}`} aria-label={`Shop ${brand.name}`}>
        {failed ? (
          <span className="storefront-brand-fallback">{brand.name}</span>
        ) : (
          <img
            src={brand.logo}
            alt=""
            loading="lazy"
            onError={() => setFailed(true)}
          />
        )}
      </Link>
    </li>
  );
}

/**
 * The homepage Brands row.
 *
 * Every brand shown is one the catalogue actually returned and one the
 * prepared pack actually has an asset for; nothing is invented and nothing is
 * matched by guesswork. Logos are normalised by their container -- a fixed
 * tile height with the image contained inside it -- so a wide wordmark and a
 * tall monogram sit on the same line without either being stretched or
 * cropped to force a uniform box.
 */
export default function BrandLogoGrid({ brands = [], limit = 10 }) {
  const shown = brandsWithLogos(brands, limit);
  if (!shown.length) return null;
  return (
    <ul className="storefront-brand-logos">
      {shown.map((brand) => (
        <BrandTile key={brand.slug} brand={brand} />
      ))}
    </ul>
  );
}
