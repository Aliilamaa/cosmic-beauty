import { useState } from "react";
import { useNavigate } from "react-router-dom";
import CartRemoveButton from "../components/CartRemoveButton.jsx";
import PageTitle from "../components/PageTitle.jsx";
import { useCart } from "../context/CartContext.jsx";
import * as storefrontApi from "../services/storefrontApi.js";
import { quantityState } from "../utils/cartQuantity.js";
import { centsToDollars } from "../utils/money.js";

const money = (value) => `USD ${centsToDollars(value)}`;

export default function StorefrontCartPage() {
  const navigate = useNavigate();
  const [quantityDraft, setQuantityDraft] = useState(null);
  const {
    items,
    updateQuantity,
    removeItem,
    identity,
    validation,
    retryValidation,
    canIncrementFor,
  } = useCart();
  const data = validation.data;
  const rows = data?.items ?? [];
  return (
    <>
      <PageTitle section="Cart" />
      <main id="main" className="storefront-cart-page">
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
            <button
              type="button"
              className="storefront-primary-action"
              onClick={() => navigate("/shop")}
            >
              Continue Shopping
            </button>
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
                  const quantity = quantityState({
                    key,
                    quantity: item.quantity,
                    row,
                    canIncrementFor,
                  });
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
                        {/* The components, not the questions that produced
                            them: a group is named "Choose your X", which is
                            builder wording with nothing left to choose here. */}
                        {row?.componentSelections?.length ? (
                          <ul className="storefront-cart-line-components">
                            {row.componentSelections.map((choice) => (
                              <li key={choice.sku}>
                                {choice.productName}
                                {choice.requiredQuantity > 1
                                  ? ` ×${choice.requiredQuantity}`
                                  : ""}
                              </li>
                            ))}
                          </ul>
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
                            aria-label={
                              item.quantity <= 1
                                ? `Remove ${row?.product?.name || "item"} from cart`
                                : `Decrease ${row?.product?.name || "item"} quantity`
                            }
                            onClick={() =>
                              updateQuantity(key, item.quantity - 1)
                            }
                          >
                            −
                          </button>
                          <input
                            aria-label={`Quantity for ${row?.product?.name || "item"}`}
                            inputMode="numeric"
                            value={
                              quantityDraft?.key === key
                                ? quantityDraft.value
                                : item.quantity
                            }
                            onChange={(event) =>
                              setQuantityDraft({
                                key,
                                value: event.target.value,
                              })
                            }
                            onBlur={() => {
                              if (quantityDraft?.key !== key) return;
                              const next = Number(quantityDraft.value);
                              if (
                                Number.isInteger(next) &&
                                next >= 1 &&
                                next <= 99
                              )
                                updateQuantity(key, next);
                              setQuantityDraft(null);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                event.currentTarget.blur();
                              } else if (event.key === "Escape") {
                                setQuantityDraft(null);
                              }
                            }}
                          />
                          <button
                            type="button"
                            aria-label={`Increase ${row?.product?.name || "item"} quantity`}
                            disabled={quantity.atMax}
                            onClick={() =>
                              updateQuantity(key, item.quantity + 1)
                            }
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <div className="storefront-cart-line-end">
                        <CartRemoveButton
                          productName={row?.product?.name}
                          onClick={() => removeItem(key)}
                        />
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
                {data?.allPurchasable &&
                !validation.loading &&
                !validation.error ? (
                  <button
                    type="button"
                    className="storefront-primary-action"
                    onClick={() => navigate("/checkout")}
                  >
                    PROCEED TO CHECKOUT
                  </button>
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
    </>
  );
}
