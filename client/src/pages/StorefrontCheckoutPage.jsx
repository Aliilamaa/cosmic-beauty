import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import CartRemoveButton from "../components/CartRemoveButton.jsx";
import PageTitle from "../components/PageTitle.jsx";
import { useCart } from "../context/CartContext.jsx";
import * as storefrontApi from "../services/storefrontApi.js";
import {
  quantityState,
  remainingLabel,
  shouldShowRemaining,
} from "../utils/cartQuantity.js";
import { centsToDollars } from "../utils/money.js";
import {
  clearPlacement,
  resolvePlacement,
  saveConfirmation,
} from "../utils/orderSession.js";

const blank = {
  fullName: "",
  phone: "",
  email: "",
  address: "",
  area: "",
  notes: "",
};
const money = (value) =>
  Number.isSafeInteger(value) ? `USD ${centsToDollars(value)}` : "—";
// Cash on Delivery is the only method offered at launch. Whish stays reserved
// in the schema and is still rejected by the server; only the customer-facing
// choice is withdrawn.
const PAYMENT_METHOD = "cash_on_delivery";
// A validated summary is addressed by line index, so it describes exactly one
// basket. The signature records which basket the held summary belongs to.
const signatureOf = (items, identity) => items.map(identity).join("|");

/** What a customer is told when availability moved under their Checkout. */
function stockChangeMessage(rows) {
  const [row] = rows;
  if (
    rows.length === 1 &&
    row.status === "valid" &&
    Number.isInteger(row.effectiveQuantity)
  )
    return `Only ${row.effectiveQuantity} ${
      row.effectiveQuantity === 1 ? "item is" : "items are"
    } currently available for ${
      row.product?.name || "an item in your Cart"
    }. Your quantity has been updated — review your Cart and place the Order again.`;
  return "Availability changed while you were checking out. Your Cart has been updated — review it and place the Order again.";
}

export default function StorefrontCheckoutPage() {
  const navigate = useNavigate();
  const {
    items,
    updateQuantity,
    removeItem,
    identity,
    reconcileValidatedCart,
    removePurchasedItems,
    maxQuantityFor,
    remainingFor,
  } = useCart();
  const [customer, setCustomer] = useState(blank);
  const [deliveryArea, setDeliveryArea] = useState(null);
  const [state, setState] = useState({
    data: null,
    signature: "",
    error: null,
    loading: false,
    status: "idle",
  });
  const [notice, setNotice] = useState("");
  const [placementError, setPlacementError] = useState(null);
  const [placing, setPlacing] = useState(false);
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const formRef = useRef(null);
  const placementPending = useRef(false);
  const placementErrorRef = useRef(null);
  // Latest-request guard, matching the Revenue and Overview pages: an older
  // response must never overwrite the summary for a newer basket.
  const sequenceRef = useRef(0);
  function failPlacement(message, retryable) {
    setPlacementError({ message, retryable });
    setNotice(message);
    window.requestAnimationFrame(() => placementErrorRef.current?.focus());
  }
  const payload = useMemo(
    () => ({
      items,
      customer,
      deliveryArea,
      paymentMethod: PAYMENT_METHOD,
    }),
    [items, customer, deliveryArea]
  );
  useEffect(() => {
    if (placing) return undefined;
    if (!items.length) return undefined;
    let active = true;
    const request = ++sequenceRef.current;
    const isCurrent = () => active && request === sequenceRef.current;
    // Typing a delivery address revalidates the same basket. Holding the last
    // canonical summary -- marked busy -- keeps real product names and totals
    // on screen instead of momentarily reporting every line as unavailable.
    // The summary is released only when the basket's own line-up changes.
    const signature = signatureOf(items, identity);
    const timer = setTimeout(() => {
      setState((current) => ({
        data: current.signature === signature ? current.data : null,
        signature,
        loading: true,
        error: null,
        status: "revalidating",
      }));
      storefrontApi.validateCheckout(payload).then(
        (data) => {
          if (!isCurrent()) return;
          reconcileValidatedCart(data);
          setState({
            data,
            signature,
            error: null,
            loading: false,
            status: "settled",
          });
        },
        (error) => {
          if (!isCurrent()) return;
          setState((current) => ({
            data: current.signature === signature ? current.data : null,
            signature,
            error,
            loading: false,
            status: "failed",
          }));
        }
      );
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [identity, items, payload, placing, reconcileValidatedCart, retryCount]);
  const data = state.data;
  const fieldErrors = data?.fieldErrors ?? {};
  const visibleFieldErrors = attemptedSubmit
    ? fieldErrors
    : {
        paymentMethod: fieldErrors.paymentMethod,
        deliveryArea:
          data?.deliveryOptions?.length === 0
            ? fieldErrors.deliveryArea
            : undefined,
      };
  const setField = (field) => (event) =>
    setCustomer((value) => ({ ...value, [field]: event.target.value }));
  async function placeOrder(event) {
    event.preventDefault();
    if (placementPending.current) return;
    setAttemptedSubmit(true);
    placementPending.current = true;
    setPlacing(true);
    setNotice("Placing your Order…");
    setPlacementError(null);
    try {
      const fresh = await storefrontApi.validateCheckout(payload);
      reconcileValidatedCart(fresh);
      if (!fresh.readyToPlace) {
        setState((current) => ({
          ...current,
          data: fresh,
          error: null,
          loading: false,
          status: "settled",
        }));
        setNotice("Check the highlighted Checkout details before continuing.");
        window.requestAnimationFrame(() =>
          formRef.current?.querySelector('[aria-invalid="true"]')?.focus()
        );
        return;
      }
      /* Placement may only ever carry the quantity the customer agreed to.
         A line the revalidation just pulled down is corrected in the basket
         and reported here; the Order is placed on the next submit, against
         the figure now on screen. Substituting the reduced quantity silently
         is what let a Cart of five be placed as one without a word. */
      const corrected = fresh.items.filter(
        (row) =>
          row.status !== "valid" ||
          row.effectiveQuantity !== row.reference.quantity
      );
      if (corrected.length) {
        setState((current) => ({
          ...current,
          data: fresh,
          error: null,
          loading: false,
          status: "settled",
        }));
        failPlacement(stockChangeMessage(corrected), false);
        return;
      }
      const submittedItems = fresh.items.map((row) => ({
        slug: row.reference.slug,
        quantity: row.effectiveQuantity,
        selections: row.reference.selections ?? [],
        // A Custom Set is defined by the components the customer chose, so
        // they travel with the placement exactly as the basket holds them.
        ...(row.reference.componentSelections?.length
          ? { componentSelections: row.reference.componentSelections }
          : {}),
      }));
      const placement = await resolvePlacement({
        items: submittedItems,
        customer: fresh.customer,
        deliveryArea,
        paymentMethod: PAYMENT_METHOD,
      });
      setState((current) => ({
        ...current,
        data: fresh,
        error: null,
        loading: false,
        status: "settled",
      }));
      const result = await storefrontApi.placeOrder(
        placement.intent,
        placement.idempotencyKey
      );
      saveConfirmation(result.order);
      removePurchasedItems(placement.intent.items);
      clearPlacement();
      setNotice("Order placed successfully.");
      navigate("/order-confirmation", { replace: true });
    } catch (error) {
      const fields = error.details?.fields;
      if (fields && typeof fields === "object") {
        setState((current) => ({
          ...current,
          data: { ...(current.data ?? {}), fieldErrors: fields },
          error: null,
          loading: false,
          status: "invalid",
        }));
        setNotice("Check the highlighted Checkout details before continuing.");
        window.requestAnimationFrame(() =>
          formRef.current?.querySelector('[aria-invalid="true"]')?.focus()
        );
      } else if (error.code === "IDEMPOTENCY_CONFLICT") {
        clearPlacement();
        failPlacement(
          "Your Checkout changed. Review it before trying again.",
          false
        );
        setRetryCount((count) => count + 1);
      } else if (error.code === "PAYMENT_METHOD_UNAVAILABLE") {
        failPlacement(
          "That payment method is unavailable. Orders are Cash on Delivery.",
          false
        );
      } else if (
        [
          "ORDER_CART_CHANGED",
          "ORDER_ITEM_UNAVAILABLE",
          "ORDER_VARIATION_UNAVAILABLE",
          "ORDER_SET_UNAVAILABLE",
          "ORDER_STOCK_CONFLICT",
          "DELIVERY_UNAVAILABLE",
        ].includes(error.code)
      ) {
        failPlacement(
          "Your Cart or delivery availability changed. Review the updated Checkout.",
          false
        );
        setRetryCount((count) => count + 1);
      } else {
        failPlacement(
          error.code === "ORDER_THROTTLED"
            ? "Too many attempts. Please wait before trying again."
            : "We couldn't place your Order. Your Cart is safe; try again.",
          true
        );
      }
    } finally {
      placementPending.current = false;
      setPlacing(false);
    }
  }
  if (!items.length)
    return (
      <>
        <PageTitle section="Checkout" />
        <main
          id="main"
          className="storefront-empty-cart storefront-checkout-page"
        >
          <span className="storefront-state-mark" aria-hidden="true" />
          <h1>Your cart is empty.</h1>
          <button
            type="button"
            className="storefront-secondary-action"
            onClick={() => navigate("/shop")}
          >
            Continue Shopping
          </button>
        </main>
      </>
    );
  return (
    <>
      <PageTitle section="Checkout" />
      <main
        id="main"
        className="storefront-checkout-shell storefront-checkout-page"
      >
        <div className="storefront-checkout-title">
          <button
            type="button"
            className="storefront-secondary-action"
            onClick={() => navigate("/cart")}
          >
            ‹ Back to Cart
          </button>
          <h1>Checkout</h1>
        </div>
        <form
          ref={formRef}
          onSubmit={placeOrder}
          noValidate
          aria-busy={placing}
        >
          <div className="storefront-checkout-main">
            <section className="storefront-checkout-card storefront-checkout-fields">
              <h2>Customer</h2>
              <div className="storefront-field">
                <label>
                  <span className="storefront-field-label">
                    Full Name{" "}
                    <span className="required" aria-hidden="true">
                      *
                    </span>
                  </span>
                  <input
                    name="name"
                    autoComplete="name"
                    value={customer.fullName}
                    disabled={placing}
                    maxLength="120"
                    onChange={setField("fullName")}
                    aria-invalid={Boolean(visibleFieldErrors.fullName)}
                    aria-describedby={
                      visibleFieldErrors.fullName
                        ? "checkout-name-error"
                        : undefined
                    }
                  />
                </label>
                {visibleFieldErrors.fullName ? (
                  <p
                    id="checkout-name-error"
                    className="storefront-field-error"
                  >
                    {visibleFieldErrors.fullName}
                  </p>
                ) : null}
              </div>
              <div className="storefront-field">
                <label>
                  <span className="storefront-field-label">
                    WhatsApp Number{" "}
                    <span className="required" aria-hidden="true">
                      *
                    </span>
                  </span>
                  <div className="storefront-phone-input">
                    <span>+961</span>
                    <input
                      name="tel"
                      autoComplete="tel-national"
                      value={customer.phone}
                      disabled={placing}
                      inputMode="tel"
                      maxLength="12"
                      onChange={setField("phone")}
                      aria-invalid={Boolean(visibleFieldErrors.phone)}
                      aria-describedby={
                        visibleFieldErrors.phone
                          ? "checkout-phone-error"
                          : undefined
                      }
                    />
                  </div>
                </label>
                {visibleFieldErrors.phone ? (
                  <p
                    id="checkout-phone-error"
                    className="storefront-field-error"
                  >
                    {visibleFieldErrors.phone}
                  </p>
                ) : null}
              </div>
              <div className="storefront-field">
                <label>
                  <span className="storefront-field-label">
                    Email{" "}
                    <span className="required" aria-hidden="true">
                      *
                    </span>
                  </span>
                  <input
                    type="email"
                    name="email"
                    autoComplete="email"
                    value={customer.email}
                    disabled={placing}
                    maxLength="254"
                    onChange={setField("email")}
                    aria-invalid={Boolean(visibleFieldErrors.email)}
                    aria-describedby={
                      visibleFieldErrors.email
                        ? "checkout-email-error"
                        : undefined
                    }
                  />
                </label>
                {visibleFieldErrors.email ? (
                  <p
                    id="checkout-email-error"
                    className="storefront-field-error"
                  >
                    {visibleFieldErrors.email}
                  </p>
                ) : null}
              </div>
              <div className="storefront-field">
                <label>
                  <span className="storefront-field-label">
                    Area/Region{" "}
                    <span className="required" aria-hidden="true">
                      *
                    </span>
                  </span>
                  <input
                    name="address-level1"
                    autoComplete="address-level1"
                    value={customer.area}
                    disabled={placing}
                    maxLength="120"
                    onChange={setField("area")}
                    aria-invalid={Boolean(visibleFieldErrors.area)}
                    aria-describedby={
                      visibleFieldErrors.area ? "checkout-area-error" : undefined
                    }
                  />
                </label>
                {visibleFieldErrors.area ? (
                  <p
                    id="checkout-area-error"
                    className="storefront-field-error"
                  >
                    {visibleFieldErrors.area}
                  </p>
                ) : null}
              </div>
              {/* An address is long-form and a delivery note is free text, so
                  both keep a full row at every width rather than being halved
                  alongside a short field. */}
              <div className="storefront-field storefront-field-wide">
                <label>
                  <span className="storefront-field-label">
                    Delivery Address{" "}
                    <span className="required" aria-hidden="true">
                      *
                    </span>
                  </span>
                  <textarea
                    name="street-address"
                    autoComplete="street-address"
                    value={customer.address}
                    disabled={placing}
                    maxLength="500"
                    onChange={setField("address")}
                    aria-invalid={Boolean(visibleFieldErrors.address)}
                    aria-describedby={
                      visibleFieldErrors.address
                        ? "checkout-address-error"
                        : undefined
                    }
                  />
                </label>
                {visibleFieldErrors.address ? (
                  <p
                    id="checkout-address-error"
                    className="storefront-field-error"
                  >
                    {visibleFieldErrors.address}
                  </p>
                ) : null}
              </div>
              <div className="storefront-field storefront-field-wide storefront-field-notes">
                <label>
                  <span className="storefront-field-label">
                    Delivery Notes
                  </span>
                  <textarea
                    name="delivery-notes"
                    value={customer.notes}
                    disabled={placing}
                    maxLength="500"
                    onChange={setField("notes")}
                    aria-invalid={Boolean(visibleFieldErrors.notes)}
                    aria-describedby={
                      visibleFieldErrors.notes ? "checkout-notes-error" : undefined
                    }
                  />
                </label>
                {visibleFieldErrors.notes ? (
                  <p id="checkout-notes-error" className="storefront-field-error">
                    {visibleFieldErrors.notes}
                  </p>
                ) : null}
              </div>
            </section>
            <fieldset className="storefront-checkout-card">
              <legend>
                Delivery Area{" "}
                <span className="required" aria-hidden="true">
                  *
                </span>
              </legend>
              {/* Two tracks on desktop, one below it. The options themselves are
                  untouched: real radios, one name, one selection. */}
              <div className="storefront-delivery-options">
                {(
                  data?.deliveryOptions ?? [
                    { id: "beirut", label: "Inside Beirut" },
                    { id: "outside_beirut", label: "Outside Beirut" },
                  ]
                ).map((option) => (
                  <label className="storefront-choice" key={option.id}>
                    <input
                      type="radio"
                      name="delivery"
                      checked={deliveryArea === option.id}
                      disabled={placing}
                      onChange={() => setDeliveryArea(option.id)}
                      aria-invalid={Boolean(visibleFieldErrors.deliveryArea)}
                      aria-describedby={
                        visibleFieldErrors.deliveryArea
                          ? "checkout-delivery-error"
                          : undefined
                      }
                    />
                    <span>
                      {/* Decorative only: the option is named by its own label,
                          which comes from the configured delivery data.
                          Outside Beirut gets a truck, not the same bike
                          Inside Beirut uses -- the two must never share an
                          icon. */}
                      <strong>
                        <span aria-hidden="true">
                          {option.id === "outside_beirut" ? "🚚" : "🏍️"}
                        </span>{" "}
                        {option.label}
                      </strong>
                      {Number.isSafeInteger(option.feeCents) ? (
                        <small>{money(option.feeCents)} delivery</small>
                      ) : null}
                    </span>
                  </label>
                ))}
              </div>
              {visibleFieldErrors.deliveryArea ? (
                <p
                  id="checkout-delivery-error"
                  className="storefront-field-error"
                >
                  {visibleFieldErrors.deliveryArea}
                </p>
              ) : null}
            </fieldset>
          </div>
          <aside className="storefront-checkout-summary storefront-checkout-card">
            <h2>Order Summary</h2>
            <div className="storefront-checkout-items">
              {items.map((item, index) => {
                const row = data?.items.find((value) => value.index === index);
                const key = identity(item);
                return (
                  <article key={key}>
                    {row?.product?.primaryImage ? (
                      <img
                        src={storefrontApi.storefrontImageUrl(
                          row.product.primaryImage.id,
                          "thumbnail",
                          row.product.primaryImage.version
                        )}
                        alt=""
                        loading="lazy"
                      />
                    ) : (
                      <span className="storefront-image-placeholder">CB</span>
                    )}
                    <div>
                      <strong>
                        {row?.product?.name || "Unavailable item"}
                      </strong>
                      {row?.status === "valid" ? (
                        <small>
                          <span className="visually-hidden">Unit price: </span>
                          {money(row.unitPriceCents)}
                        </small>
                      ) : null}
                      {row?.selections?.length ? (
                        <small>
                          {row.selections
                            .map((value) => value.value)
                            .join(" · ")}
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
                      <span>Quantity</span>
                      <div className="storefront-quantity-control">
                        <button
                          type="button"
                          aria-label={
                            item.quantity <= 1
                              ? `Remove ${row?.product?.name || "item"} from cart`
                              : `Decrease ${row?.product?.name || "item"} quantity`
                          }
                          disabled={placing}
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
                          disabled={
                            placing ||
                            quantityState({
                              key,
                              quantity: item.quantity,
                              row,
                              maxQuantityFor,
                              remainingFor,
                            }).atMax
                          }
                          onClick={() => updateQuantity(key, item.quantity + 1)}
                        >
                          +
                        </button>
                      </div>
                      {row?.status === "valid" ? (
                        <small>
                          <span className="visually-hidden">Line total: </span>
                          {money(row.lineTotalCents)}
                        </small>
                      ) : null}
                      {shouldShowRemaining(remainingFor(key, item.quantity)) ? (
                        <p
                          className="storefront-quantity-remaining"
                          aria-live="polite"
                        >
                          <strong>
                            {remainingLabel(remainingFor(key, item.quantity))}
                          </strong>
                        </p>
                      ) : null}
                      {row?.status === "unavailable" ? (
                        <small className="storefront-field-error">
                          {row.message}
                        </small>
                      ) : null}
                    </div>
                    <CartRemoveButton
                      productName={row?.product?.name}
                      disabled={placing}
                      onClick={() => removeItem(key)}
                    />
                  </article>
                );
              })}
            </div>
            <dl>
              <div>
                <dt>Items</dt>
                <dd>{money(data?.subtotalCents)}</dd>
              </div>
              <div>
                <dt>Delivery</dt>
                <dd>{money(data?.deliveryFeeCents)}</dd>
              </div>
              <div className="total">
                <dt>Total</dt>
                <dd>{money(data?.totalCents)}</dd>
              </div>
            </dl>
            {/* Cash on Delivery is the only payment method offered, so this is
                a statement rather than a choice: a radio group with a single
                option is a control that cannot be operated. The submitted
                value is unchanged, and the server still rejects anything
                else. */}
            <section
              className="storefront-checkout-payment"
              aria-labelledby="checkout-payment-heading"
            >
              <h3 id="checkout-payment-heading">Payment Method</h3>
              <p className="storefront-choice storefront-choice-single">
                <strong>Cash on Delivery</strong>
                <small>Pay when your order arrives.</small>
              </p>
              {visibleFieldErrors.paymentMethod ? (
                <p
                  id="checkout-payment-error"
                  className="storefront-field-error"
                  role="alert"
                >
                  {visibleFieldErrors.paymentMethod}
                </p>
              ) : null}
            </section>
            {state.error ? (
              <div role="alert" className="storefront-form-alert">
                <p>{state.error.message}</p>
                <button
                  type="button"
                  onClick={() => setRetryCount((count) => count + 1)}
                >
                  Try again
                </button>
              </div>
            ) : null}
            {placementError ? (
              <div
                role="alert"
                className="storefront-form-alert"
                tabIndex={-1}
                ref={placementErrorRef}
              >
                <p>{placementError.message}</p>
                {placementError.retryable ? (
                  <button
                    type="button"
                    disabled={placing}
                    onClick={() => formRef.current?.requestSubmit()}
                  >
                    Try again
                  </button>
                ) : null}
              </div>
            ) : null}
            <button
              className="storefront-primary-action"
              disabled={
                !Array.isArray(data?.items) || !data?.allPurchasable || placing
              }
              type="submit"
            >
              {placing
                ? "Placing Order…"
                : state.loading
                  ? "Validating…"
                  : "Place Order"}
            </button>
            <p className="storefront-checkout-note">
              Cash on Delivery Orders are confirmed after successful placement.
            </p>
            <p aria-live="polite">{notice}</p>
          </aside>
        </form>
      </main>
    </>
  );
}
