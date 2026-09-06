import { Link } from "react-router-dom";
import { centsToDollars } from "../utils/money.js";
import { storefrontImageUrl } from "../services/storefrontApi.js";
import { useCart } from "../context/CartContext.jsx";

function priceRange(minimum, maximum) {
  if (!Number.isSafeInteger(minimum)) return "Price unavailable";
  const minimumLabel = `USD ${centsToDollars(minimum)}`;
  return minimum === maximum || !Number.isSafeInteger(maximum)
    ? minimumLabel
    : `From ${minimumLabel}`;
}

export default function StorefrontProductCard({ product, eager = false }) {
  const { addItem } = useCart();
  const productPath = `/products/${product.slug}`;
  /* `available` only ever arrives false on the Shop listing -- every other
     query that feeds this card (Landing, related, recommendations) still
     filters sold-out products out server-side, so this component needs no
     extra prop to keep the marking Shop-only. */
  const soldOut = product.available === false;
  return (
    <article
      className={`storefront-product-card${soldOut ? " is-sold-out" : ""}`}
    >
      <Link className="storefront-product-media" to={productPath}>
        {product.primaryImage ? (
          <img
            src={storefrontImageUrl(
              product.primaryImage.id,
              "thumbnail",
              product.primaryImage.version
            )}
            alt={product.primaryImage.altText || product.name}
            width="360"
            height="420"
            loading={eager ? "eager" : "lazy"}
          />
        ) : (
          <span
            className="storefront-image-placeholder"
            role="img"
            aria-label={`No image for ${product.name}`}
          >
            COSMIC BEAUTY
          </span>
        )}
        {soldOut ? (
          <span className="storefront-sold-out-ribbon" aria-hidden="true">
            Sold out
          </span>
        ) : null}
      </Link>
      <div className="storefront-product-copy">
        <p className="storefront-product-brand">
          {product.brand?.name || "Cosmic Beauty"}
        </p>
        <h3>
          <Link to={productPath} title={product.name}>
            {product.name}
          </Link>
        </h3>
        <div className="storefront-product-price">
          {product.onSale ? (
            <del>
              {priceRange(
                product.minimumRegularPriceCents,
                product.maximumRegularPriceCents
              )}
            </del>
          ) : null}
          <span>
            {product.setType === "custom" &&
            product.customSetPricingMode !== "manual"
              ? "From "
              : ""}
            {priceRange(
              product.minimumPriceCents,
              product.setType === "custom"
                ? product.minimumPriceCents
                : product.maximumPriceCents
            )}
          </span>
        </div>
        {soldOut ? (
          <button
            type="button"
            className="storefront-card-action is-sold-out-action"
            disabled
            aria-label={`${product.name} is sold out`}
          >
            SOLD OUT
          </button>
        ) : product.actionType === "choose_options" ? (
          <Link className="storefront-card-action" to={productPath}>
            {product.setType === "custom" ? "BUILD SET" : "CHOOSE OPTIONS"}
          </Link>
        ) : (
          <button
            type="button"
            className="storefront-card-action"
            onClick={() =>
              addItem(
                { slug: product.slug, quantity: 1, selections: [] },
                product.name
              )
            }
            aria-label={`Add ${product.name} to cart`}
          >
            ADD TO CART
          </button>
        )}
      </div>
    </article>
  );
}
