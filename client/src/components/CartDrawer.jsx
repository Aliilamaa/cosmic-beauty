import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "react-router-dom";
import { useCart } from "../context/CartContext.jsx";
import { useScrollLock } from "../hooks/useScrollLock.js";
import * as storefrontApi from "../services/storefrontApi.js";
import { centsToDollars } from "../utils/money.js";
import {
  quantityState,
  remainingLabel,
  shouldShowRemaining,
} from "../utils/cartQuantity.js";

const money = (value) =>
  Number.isSafeInteger(value) ? `USD ${centsToDollars(value)}` : "—";

export default function CartDrawer({ open, onClose, triggerRef }) {
  const {
    items,
    itemCount,
    updateQuantity,
    removeItem,
    addItem,
    identity,
    validation,
    retryValidation,
    maxQuantityFor,
    remainingFor,
  } = useCart();
  const drawerRef = useRef(null);
  const closingRef = useRef(false);
  const [recommendations, setRecommendations] = useState([]);

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    const drawer = drawerRef.current;
    const reduced = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)"
    )?.matches;
    if (!drawer?.animate || reduced) {
      onClose();
      return;
    }
    closingRef.current = true;
    drawer
      .animate(
        [
          { transform: "translateX(0)", opacity: 1 },
          { transform: "translateX(100%)", opacity: 0.8 },
        ],
        { duration: 180, easing: "ease-in", fill: "forwards" }
      )
      .finished.catch(() => {})
      .finally(() => {
        closingRef.current = false;
        onClose();
      });
  }, [onClose]);

  /* The page scroll lock is held through the shared counter rather than by
     saving and restoring document.body.style.overflow here: this drawer can
     be open at the same time as the menu drawer or the Shop filter sheet,
     and two components each restoring "whatever was there when I opened"
     is how the page ended up permanently locked. */
  useScrollLock(open);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const trigger = triggerRef.current;
    const focusFrame = window.requestAnimationFrame(() =>
      drawerRef.current?.querySelector("button")?.focus()
    );
    const keydown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        requestClose();
        return;
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("keydown", keydown);
      trigger?.focus();
    };
  }, [open, requestClose, triggerRef]);

  function trapFocus(event) {
    if (event.key !== "Tab") return;
    const controls = Array.from(
      drawerRef.current?.querySelectorAll(
        'a[href], button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])'
      ) ?? []
    ).filter((control) => !control.hidden);
    const explicitFirst = drawerRef.current?.querySelector("[data-cart-first]");
    const explicitLast = drawerRef.current?.querySelector("[data-cart-last]");
    const first = explicitFirst || controls[0];
    const last = controls.at(-1);
    if (!first || !last) return;
    const active =
      event.target instanceof HTMLElement
        ? event.target
        : document.activeElement;
    if (!drawerRef.current?.contains(active)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    } else if (!event.shiftKey && explicitLast && active === explicitLast) {
      event.preventDefault();
      (explicitFirst || first).focus();
    } else if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    storefrontApi.getProducts({ sort: "recommended", page: 1, limit: 8 }).then(
      (result) => active && setRecommendations(result.products ?? []),
      () => active && setRecommendations([])
    );
    return () => {
      active = false;
    };
  }, [open]);

  const cart = validation.data;
  const rows = cart?.items ?? [];
  const suggestions = useMemo(() => {
    const cartSlugs = new Set(items.map(({ slug }) => slug));
    return recommendations
      .filter(({ slug }) => !cartSlugs.has(slug))
      .slice(0, 3);
  }, [items, recommendations]);
  if (!open) return null;
  return (
    <div className="storefront-cart-drawer-layer">
      {/* Hidden from assistive technology: it duplicated the accessible name
          of the drawer's own close button, so the cart exposed two controls
          called "Close cart". The visible one is the discoverable route out;
          Escape is the other. */}
      <button
        type="button"
        className="storefront-cart-drawer-backdrop"
        aria-hidden="true"
        tabIndex={-1}
        onClick={requestClose}
      />
      <aside
        ref={drawerRef}
        className="storefront-cart-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cart-drawer-title"
        onKeyDown={trapFocus}
      >
        <header>
          <div>
            <h2 id="cart-drawer-title">Your cart</h2>
            <span>{itemCount} items</span>
          </div>
          <button
            type="button"
            aria-label="Close cart"
            onClick={requestClose}
            autoFocus
            data-cart-first
          >
            ×
          </button>
        </header>
        <div className="storefront-cart-drawer-scroll">
          {!items.length ? (
            <div className="storefront-cart-drawer-empty">
              <p>Your cart is empty.</p>
              <Link to="/shop" onClick={requestClose}>
                Add more items
              </Link>
            </div>
          ) : (
            <section aria-label="Cart items">
              {items.map((item, index) => {
                const row = rows.find((candidate) => candidate.index === index);
                const key = identity(item);
                const { atMax, remaining } = quantityState({
                  key,
                  quantity: item.quantity,
                  row,
                  maxQuantityFor,
                  remainingFor,
                });
                return (
                  <article
                    className={
                      row?.status === "unavailable" ? "is-invalid" : ""
                    }
                    key={key}
                  >
                    <div className="storefront-cart-drawer-image">
                      {row?.product?.primaryImage ? (
                        <img
                          src={storefrontApi.storefrontImageUrl(
                            row.product.primaryImage.id,
                            "thumbnail",
                            row.product.primaryImage.version
                          )}
                          alt={
                            row.product.primaryImage.altText || row.product.name
                          }
                          loading="lazy"
                        />
                      ) : (
                        <span className="storefront-image-placeholder">CB</span>
                      )}
                    </div>
                    <div className="storefront-cart-drawer-copy">
                      <strong>
                        {row?.product?.name || "Unavailable item"}
                      </strong>
                      {row?.selections?.length ? (
                        <small>
                          {row.selections.map(({ value }) => value).join(" · ")}
                        </small>
                      ) : null}
                      {row?.componentSelections?.length ? (
                        <small>
                          {row.componentSelections
                            .map(
                              (choice) =>
                                `${choice.groupName}: ${choice.productName}`
                            )
                            .join(" · ")}
                        </small>
                      ) : null}
                      {row?.status === "valid" ? (
                        <span>
                          {row.salePriceCents !== null ? (
                            <del>{money(row.regularPriceCents)}</del>
                          ) : null}{" "}
                          {money(row.unitPriceCents)}
                        </span>
                      ) : (
                        <small className="storefront-field-error">
                          {row?.message || "Validating item…"}
                        </small>
                      )}
                      <div className="storefront-cart-drawer-stepper">
                        <button
                          type="button"
                          aria-label={`Decrease ${row?.product?.name || "item"} quantity`}
                          disabled={item.quantity <= 1}
                          onClick={() => updateQuantity(key, item.quantity - 1)}
                        >
                          −
                        </button>
                        <span aria-label={`Quantity ${item.quantity}`}>
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          aria-label={`Increase ${row?.product?.name || "item"} quantity`}
                          disabled={atMax}
                          onClick={() => updateQuantity(key, item.quantity + 1)}
                        >
                          +
                        </button>
                      </div>
                      {/* Counted from the quantity on screen, so it moves with
                          the stepper rather than with the network. */}
                      {shouldShowRemaining(remaining) ? (
                        <p
                          className="storefront-quantity-remaining"
                          aria-live="polite"
                        >
                          <strong>{remainingLabel(remaining)}</strong>
                        </p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className="storefront-cart-drawer-remove"
                      aria-label={`Remove ${row?.product?.name || "item"} from cart`}
                      onClick={() => removeItem(key)}
                    >
                      Remove
                    </button>
                  </article>
                );
              })}
            </section>
          )}
          {validation.error ? (
            <div className="storefront-form-alert" role="alert">
              <p>{validation.error.message}</p>
              <button type="button" onClick={retryValidation}>
                Try again
              </button>
            </div>
          ) : null}
          {suggestions.length ? (
            <section
              className="storefront-cart-recommendations"
              aria-labelledby="cart-recommendations-title"
            >
              <h3 id="cart-recommendations-title">People also bought</h3>
              {suggestions.map((product) => (
                <article key={product.slug}>
                  <Link to={`/products/${product.slug}`} onClick={requestClose}>
                    {product.primaryImage ? (
                      <img
                        src={storefrontApi.storefrontImageUrl(
                          product.primaryImage.id,
                          "thumbnail",
                          product.primaryImage.version
                        )}
                        alt={product.primaryImage.altText || product.name}
                        loading="lazy"
                      />
                    ) : (
                      <span className="storefront-image-placeholder">CB</span>
                    )}
                  </Link>
                  <div>
                    <Link
                      to={`/products/${product.slug}`}
                      onClick={requestClose}
                    >
                      {product.name}
                    </Link>
                    <span>
                      {product.onSale ? (
                        <del>{money(product.minimumRegularPriceCents)}</del>
                      ) : null}{" "}
                      {money(product.minimumPriceCents)}
                    </span>
                  </div>
                  {product.actionType === "choose_options" ? (
                    <Link
                      className="storefront-cart-recommendation-add"
                      to={`/products/${product.slug}`}
                      onClick={requestClose}
                      aria-label={`Choose options for ${product.name}`}
                    >
                      +
                    </Link>
                  ) : (
                    <button
                      type="button"
                      className="storefront-cart-recommendation-add"
                      aria-label={`Add ${product.name} to cart`}
                      onClick={() =>
                        addItem(
                          { slug: product.slug, quantity: 1, selections: [] },
                          product.name
                        )
                      }
                    >
                      +
                    </button>
                  )}
                </article>
              ))}
            </section>
          ) : null}
          {items.length ? (
            <Link
              className="storefront-cart-add-more"
              to="/shop"
              onClick={requestClose}
            >
              Add more items
            </Link>
          ) : null}
        </div>
        {items.length ? (
          <footer>
            <div>
              <span>Subtotal</span>
              <strong>{money(cart?.subtotalCents ?? 0)}</strong>
            </div>
            {cart?.allPurchasable &&
            !validation.loading &&
            !validation.error ? (
              <Link
                className="storefront-primary-action"
                to="/checkout"
                onClick={requestClose}
                aria-label="Checkout"
                data-cart-last
              >
                Checkout
              </Link>
            ) : (
              <button
                type="button"
                className="storefront-primary-action"
                aria-label="Checkout"
                disabled
                data-cart-last
              >
                Checkout
              </button>
            )}
          </footer>
        ) : null}
      </aside>
    </div>
  );
}
