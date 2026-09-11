import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { shouldShowRemaining } from "../utils/cartQuantity.js";
import { centsToDollars } from "../utils/money.js";
import { getProduct, storefrontImageUrl } from "../services/storefrontApi.js";
import { useCart } from "../context/CartContext.jsx";

function priceRange(minimum, maximum) {
  if (!Number.isSafeInteger(minimum)) return "Price unavailable";
  const minimumLabel = `USD ${centsToDollars(minimum)}`;
  return minimum === maximum || !Number.isSafeInteger(maximum)
    ? minimumLabel
    : `From ${minimumLabel}`;
}

export default function StorefrontProductCard({ product, eager = false }) {
  const navigate = useNavigate();
  const { addItem, items, identity, maxQuantityFor, remainingFor } =
    useCart();
  const [resolvingSet, setResolvingSet] = useState(false);
  const productPath = `/products/${product.slug}`;
  const customSet = product.setType === "custom";
  /* A listing row carries no component groups, so the only thing a card can
     read about a Custom Set is its price span: one price across the whole set
     means no priced alternative to pick, so nothing is being asked. Manual
     pricing flattens the span by definition and tells us nothing, so those
     keep the selection wording. Either way the CTA is only a label -- the
     groups themselves are read on click, below, before anything is added. */
  const setLooksPredetermined =
    customSet &&
    product.customSetPricingMode !== "manual" &&
    product.minimumPriceCents === product.maximumPriceCents;

  /* Resolve the set against the same detail payload the product page uses.
     Every group with exactly one sellable choice is chosen for the customer;
     anything still open hands them to the builder rather than guessing. */
  async function addSetOrBuild() {
    setResolvingSet(true);
    try {
      const { product: detail } = await getProduct(product.slug);
      const groups = detail.customSetGroups ?? [];
      const sellable = groups.map((group) =>
        group.choices.filter((choice) => choice.available)
      );
      if (!groups.length || sellable.some((choices) => choices.length !== 1)) {
        navigate(productPath);
        return;
      }
      const chosen = sellable.map(([choice]) => choice);
      addItem(
        {
          slug: product.slug,
          quantity: 1,
          selections: [],
          componentSelections: groups.map((group, index) => ({
            groupId: group.id,
            sku: chosen[index].sku,
          })),
        },
        product.name,
        {
          maxQuantity: chosen.every((choice) =>
            Number.isInteger(choice.maxQuantity)
          )
            ? Math.min(...chosen.map((choice) => choice.maxQuantity))
            : null,
        }
      );
    } catch {
      navigate(productPath);
    } finally {
      setResolvingSet(false);
    }
  }
  /* `available` only ever arrives false on the Shop listing -- every other
     query that feeds this card (Landing, related, recommendations) still
     filters sold-out products out server-side, so this component needs no
     extra prop to keep the marking Shop-only. */
  const soldOut = product.available === false;

  const key = identity({ slug: product.slug, selections: [] });
  const cartQuantity =
    items.find((item) => identity(item) === key)?.quantity ?? 0;
  // Never shown before the product is actually in the cart. maxQuantityFor
  // is the one ceiling CartContext knows for this line, whether learned
  // from the last validateCart response or seeded here by addItem below;
  // remainingFor subtracts the quantity already in the basket, so every
  // surface this card renders on shows the same number.
  const remaining =
    cartQuantity > 0 && maxQuantityFor(key) !== null
      ? remainingFor(key, cartQuantity)
      : null;
  const atMax = remaining === 0;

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
        {/* Directly below the name, as specified -- ahead of price and the
            action button, so it reads as a property of the product rather
            than a note on the button. */}
        {shouldShowRemaining(remaining) ? (
          <p className="storefront-card-stock" aria-live="polite">
            {atMax ? "Max in cart" : `Only ${remaining} left`}
          </p>
        ) : null}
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
            {/* "From" only when the set actually spans prices -- a set with
                one possible price is not a range. */}
            {customSet &&
            product.minimumPriceCents !== product.maximumPriceCents
              ? "From "
              : ""}
            {priceRange(
              product.minimumPriceCents,
              customSet ? product.minimumPriceCents : product.maximumPriceCents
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
        ) : customSet ? (
          <button
            type="button"
            className="storefront-card-action"
            disabled={resolvingSet}
            onClick={addSetOrBuild}
            aria-label={
              setLooksPredetermined
                ? `Add ${product.name} to cart`
                : `Choose the items in ${product.name}`
            }
          >
            {setLooksPredetermined ? "ADD TO CART" : "CHOOSE ITEMS"}
          </button>
        ) : product.actionType === "choose_options" ? (
          <button
            type="button"
            className="storefront-card-action"
            onClick={() => navigate(productPath)}
          >
            CHOOSE OPTIONS
          </button>
        ) : (
          <button
            type="button"
            className="storefront-card-action"
            disabled={atMax}
            onClick={() =>
              addItem(
                { slug: product.slug, quantity: 1, selections: [] },
                product.name,
                { maxQuantity: product.maxQuantity }
              )
            }
            aria-label={
              atMax
                ? `${product.name} is at the maximum quantity in your cart`
                : `Add ${product.name} to cart`
            }
          >
            {atMax ? "MAX IN CART" : "ADD TO CART"}
          </button>
        )}
      </div>
    </article>
  );
}
