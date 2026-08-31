import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import StorefrontFooter from "../components/StorefrontFooter.jsx";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import { useCart } from "../context/CartContext.jsx";
import * as storefrontApi from "../services/storefrontApi.js";
import { centsToDollars } from "../utils/money.js";

const money = (value) => `USD ${centsToDollars(value)}`;

export default function StorefrontCartPage() {
  const {
    items,
    updateQuantity,
    removeItem,
    identity,
    validation,
    retryValidation,
  } = useCart();
  const [emptyShell, setEmptyShell] = useState(null);
  useEffect(() => {
    if (items.length) return undefined;
    let active = true;
    storefrontApi.getLanding().then(
      (data) => active && setEmptyShell(data),
      () => active && setEmptyShell(null)
    );
    return () => {
      active = false;
    };
  }, [items]);
  const data = validation.data;
  const navigation = data?.navigation ?? {
    categories: emptyShell?.categories ?? [],
    brands: emptyShell?.brands ?? [],
  };
  const rows = data?.items ?? [];
  const storeDetails = data?.storeDetails ?? emptyShell?.storeDetails;
  return (
    <div className="storefront-page">
      <StorefrontHeader
        categories={navigation.categories}
        brands={navigation.brands}
        instagramUrl={storeDetails?.instagramUrl}
      />
      <main className="storefront-cart-page">
        <div className="storefront-cart-heading">
          <h1>Your Cart</h1>
          {items.length ? (
            <span>
              {items.reduce((sum, item) => sum + item.quantity, 0)} items
            </span>
          ) : null}
        </div>
        {!items.length ? (
          <section className="storefront-empty-cart">
            <span className="storefront-state-mark" aria-hidden="true" />
            <h2>Your cart is empty</h2>
            <p>Discover something you’ll love.</p>
            <Link className="storefront-primary-action" to="/shop">
              Continue Shopping
            </Link>
          </section>
        ) : (
          <>
            {validation.error ? (
              <div role="alert" className="storefront-form-alert">
                <p>{validation.error.message}</p>
                <button type="button" onClick={retryValidation}>
                  Try again
                </button>
              </div>
            ) : null}
            <div
              className="storefront-cart-layout"
              aria-busy={validation.loading}
            >
              <section
                className="storefront-cart-lines"
                aria-label="Cart items"
              >
                {items.map((item, index) => {
                  const row = rows.find(
                    (candidate) => candidate.index === index
                  );
                  const key = identity(item);
                  return (
                    <article
                      className={`storefront-cart-line ${row?.status === "unavailable" ? "is-invalid" : ""}`}
                      key={key}
                    >
                      <div className="storefront-cart-line-image">
                        {row?.product?.primaryImage ? (
                          <img
                            src={storefrontApi.storefrontImageUrl(
                              row.product.primaryImage.id,
                              "thumbnail",
                              row.product.primaryImage.version
                            )}
                            alt={
                              row.product.primaryImage.altText ||
                              row.product.name
                            }
                            loading="lazy"
                          />
                        ) : (
                          <span className="storefront-image-placeholder">
                            COSMIC BEAUTY
                          </span>
                        )}
                      </div>
                      <div className="storefront-cart-line-copy">
                        {row?.product?.brand ? (
                          <p>{row.product.brand.name}</p>
                        ) : null}
                        <h2>{row?.product?.name || "Unavailable item"}</h2>
                        {row?.selections?.length ? (
                          <p>
                            {row.selections
                              .map(
                                (value) => `${value.optionName}: ${value.value}`
                              )
                              .join(" · ")}
                          </p>
                        ) : null}
                        {row?.status === "unavailable" ? (
                          <p className="storefront-field-error" role="alert">
                            {row.message}
                          </p>
                        ) : null}
                        {row?.status === "valid" ? (
                          <strong>
                            {row.salePriceCents !== null ? (
                              <>
                                <del>{money(row.regularPriceCents)}</del>{" "}
                              </>
                            ) : null}
                            {money(row.unitPriceCents)}
                          </strong>
                        ) : null}
                        <div className="storefront-quantity-control">
                          <button
                            type="button"
                            aria-label={`Decrease ${row?.product?.name || "item"} quantity`}
                            disabled={item.quantity <= 1}
                            onClick={() =>
                              updateQuantity(key, item.quantity - 1)
                            }
                          >
                            −
                          </button>
                          <input
                            aria-label={`Quantity for ${row?.product?.name || "item"}`}
                            inputMode="numeric"
                            value={item.quantity}
                            onChange={(event) => {
                              const next = Number(event.target.value);
                              if (Number.isInteger(next))
                                updateQuantity(key, next);
                            }}
                          />
                          <button
                            type="button"
                            aria-label={`Increase ${row?.product?.name || "item"} quantity`}
                            disabled={
                              item.quantity >= 99 || row?.canIncrement === false
                            }
                            onClick={() =>
                              updateQuantity(key, item.quantity + 1)
                            }
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <div className="storefront-cart-line-end">
                        <button type="button" onClick={() => removeItem(key)}>
                          Remove
                        </button>
                        {row?.status === "valid" ? (
                          <strong>{money(row.lineTotalCents)}</strong>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </section>
              <aside className="storefront-cart-summary">
                <h2>Order Summary</h2>
                <div>
                  <span>Subtotal</span>
                  <strong>{money(data?.subtotalCents ?? 0)}</strong>
                </div>
                <p>Delivery is calculated at checkout.</p>
                {data?.allPurchasable && !validation.loading ? (
                  <Link className="storefront-primary-action" to="/checkout">
                    PROCEED TO CHECKOUT
                  </Link>
                ) : (
                  <button
                    className="storefront-primary-action"
                    type="button"
                    disabled
                  >
                    PROCEED TO CHECKOUT
                  </button>
                )}
              </aside>
            </div>
          </>
        )}
      </main>
      <StorefrontFooter
        storeDetails={storeDetails}
        publishedPolicySlugs={emptyShell?.publishedPolicySlugs}
      />
    </div>
  );
}
