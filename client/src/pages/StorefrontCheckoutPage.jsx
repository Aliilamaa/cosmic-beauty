import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import StorefrontFooter from "../components/StorefrontFooter.jsx";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import { useCart } from "../context/CartContext.jsx";
import * as storefrontApi from "../services/storefrontApi.js";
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

export default function StorefrontCheckoutPage() {
  const navigate = useNavigate();
  const {
    items,
    updateQuantity,
    removeItem,
    identity,
    reconcileValidatedCart,
    removePurchasedItems,
  } = useCart();
  const [customer, setCustomer] = useState(blank);
  const [deliveryArea, setDeliveryArea] = useState(null);
  const [paymentMethod, setPaymentMethod] = useState(null);
  const [state, setState] = useState({
    data: null,
    error: null,
    loading: false,
  });
  const [notice, setNotice] = useState("");
  const [placementError, setPlacementError] = useState(null);
  const [placing, setPlacing] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [emptyShell, setEmptyShell] = useState(null);
  const formRef = useRef(null);
  const placementPending = useRef(false);
  const placementErrorRef = useRef(null);
  function failPlacement(message, retryable) {
    setPlacementError({ message, retryable });
    setNotice(message);
    window.requestAnimationFrame(() => placementErrorRef.current?.focus());
  }
  const payload = useMemo(
    () => ({ items, customer, deliveryArea, paymentMethod }),
    [items, customer, deliveryArea, paymentMethod]
  );
  useEffect(() => {
    if (placing) return undefined;
    if (!items.length) {
      let active = true;
      storefrontApi.getLanding().then(
        (data) => active && setEmptyShell(data),
        () => active && setEmptyShell(null)
      );
      return () => {
        active = false;
      };
    }
    let active = true;
    const timer = setTimeout(() => {
      setState({ data: null, loading: true, error: null });
      storefrontApi.validateCheckout(payload).then(
        (data) => {
          if (!active) return;
          reconcileValidatedCart(data);
          setState({ data, error: null, loading: false });
        },
        (error) => active && setState({ data: null, error, loading: false })
      );
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [items, payload, placing, reconcileValidatedCart, retryCount]);
  const data = state.data;
  const navigation = data?.navigation ?? { categories: [], brands: [] };
  const setField = (field) => (event) =>
    setCustomer((value) => ({ ...value, [field]: event.target.value }));
  async function placeOrder(event) {
    event.preventDefault();
    if (placementPending.current) return;
    placementPending.current = true;
    setPlacing(true);
    setNotice("Placing your Order…");
    setPlacementError(null);
    try {
      const fresh = await storefrontApi.validateCheckout(payload);
      reconcileValidatedCart(fresh);
      if (!fresh.readyToPlace) {
        setState({ data: fresh, error: null, loading: false });
        setNotice("Check the highlighted Checkout details before continuing.");
        window.requestAnimationFrame(() =>
          formRef.current?.querySelector('[aria-invalid="true"]')?.focus()
        );
        return;
      }
      const submittedItems = fresh.items.map((row) => ({
        slug: row.reference.slug,
        quantity: row.effectiveQuantity,
        selections: row.reference.selections ?? [],
      }));
      const placement = await resolvePlacement({
        items: submittedItems,
        customer: fresh.customer,
        deliveryArea,
        paymentMethod,
      });
      setState({ data: fresh, error: null, loading: false });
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
          data: { ...(current.data ?? {}), fieldErrors: fields },
          error: null,
          loading: false,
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
          "Whish is temporarily unavailable. Choose Cash on Delivery.",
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
      <div className="storefront-page">
        <StorefrontHeader
          categories={emptyShell?.categories ?? []}
          brands={emptyShell?.brands ?? []}
          instagramUrl={emptyShell?.storeDetails?.instagramUrl}
        />
        <main className="storefront-empty-cart">
          <span className="storefront-state-mark" aria-hidden="true" />
          <h1>Your cart is empty.</h1>
          <Link to="/shop">Continue Shopping</Link>
        </main>
        <StorefrontFooter
          storeDetails={emptyShell?.storeDetails}
          publishedPolicySlugs={emptyShell?.publishedPolicySlugs}
        />
      </div>
    );
  return (
    <div className="storefront-page storefront-checkout-page">
      <StorefrontHeader
        categories={navigation.categories}
        brands={navigation.brands}
        instagramUrl={data?.storeDetails?.instagramUrl}
      />
      <main className="storefront-checkout-shell">
        <div className="storefront-checkout-title">
          <Link to="/cart">‹ Back to Cart</Link>
          <h1>Checkout</h1>
        </div>
        <form
          ref={formRef}
          onSubmit={placeOrder}
          noValidate
          aria-busy={placing}
        >
          <div className="storefront-checkout-main">
            <section className="storefront-checkout-card">
              <h2>Customer</h2>
              <label>
                Full Name <span>*</span>
                <input
                  name="name"
                  autoComplete="name"
                  value={customer.fullName}
                  disabled={placing}
                  maxLength="120"
                  onChange={setField("fullName")}
                  aria-invalid={Boolean(data?.fieldErrors.fullName)}
                  aria-describedby={
                    data?.fieldErrors.fullName
                      ? "checkout-name-error"
                      : undefined
                  }
                />
              </label>
              {data?.fieldErrors.fullName ? (
                <p id="checkout-name-error" className="storefront-field-error">
                  {data.fieldErrors.fullName}
                </p>
              ) : null}
              <label>
                WhatsApp Number <span>*</span>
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
                    aria-invalid={Boolean(data?.fieldErrors.phone)}
                    aria-describedby={
                      data?.fieldErrors.phone
                        ? "checkout-phone-error"
                        : undefined
                    }
                  />
                </div>
              </label>
              {data?.fieldErrors.phone ? (
                <p id="checkout-phone-error" className="storefront-field-error">
                  {data.fieldErrors.phone}
                </p>
              ) : null}
              <label>
                Email <span>*</span>
                <input
                  type="email"
                  name="email"
                  autoComplete="email"
                  value={customer.email}
                  disabled={placing}
                  maxLength="254"
                  onChange={setField("email")}
                  aria-invalid={Boolean(data?.fieldErrors.email)}
                  aria-describedby={
                    data?.fieldErrors.email ? "checkout-email-error" : undefined
                  }
                />
              </label>
              {data?.fieldErrors.email ? (
                <p id="checkout-email-error" className="storefront-field-error">
                  {data.fieldErrors.email}
                </p>
              ) : null}
              <label>
                Delivery Address <span>*</span>
                <textarea
                  name="street-address"
                  autoComplete="street-address"
                  value={customer.address}
                  disabled={placing}
                  maxLength="500"
                  onChange={setField("address")}
                  aria-invalid={Boolean(data?.fieldErrors.address)}
                  aria-describedby={
                    data?.fieldErrors.address
                      ? "checkout-address-error"
                      : undefined
                  }
                />
              </label>
              {data?.fieldErrors.address ? (
                <p
                  id="checkout-address-error"
                  className="storefront-field-error"
                >
                  {data.fieldErrors.address}
                </p>
              ) : null}
              <label>
                Area/Region <span>*</span>
                <input
                  name="address-level1"
                  autoComplete="address-level1"
                  value={customer.area}
                  disabled={placing}
                  maxLength="120"
                  onChange={setField("area")}
                  aria-invalid={Boolean(data?.fieldErrors.area)}
                  aria-describedby={
                    data?.fieldErrors.area ? "checkout-area-error" : undefined
                  }
                />
              </label>
              {data?.fieldErrors.area ? (
                <p id="checkout-area-error" className="storefront-field-error">
                  {data.fieldErrors.area}
                </p>
              ) : null}
              <label>
                Delivery Notes{" "}
                <textarea
                  name="delivery-notes"
                  value={customer.notes}
                  disabled={placing}
                  maxLength="500"
                  onChange={setField("notes")}
                />
              </label>
            </section>
            <fieldset className="storefront-checkout-card">
              <legend>
                Delivery Area <span>*</span>
              </legend>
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
                    aria-invalid={Boolean(data?.fieldErrors.deliveryArea)}
                    aria-describedby={
                      data?.fieldErrors.deliveryArea
                        ? "checkout-delivery-error"
                        : undefined
                    }
                  />
                  <span>
                    <strong>{option.label}</strong>
                    {Number.isSafeInteger(option.feeCents) ? (
                      <small>{money(option.feeCents)} delivery</small>
                    ) : null}
                  </span>
                </label>
              ))}
              {data?.fieldErrors.deliveryArea ? (
                <p
                  id="checkout-delivery-error"
                  className="storefront-field-error"
                >
                  {data.fieldErrors.deliveryArea}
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
                      {row?.selections?.length ? (
                        <small>
                          {row.selections
                            .map((value) => value.value)
                            .join(" · ")}
                        </small>
                      ) : null}
                      <div className="storefront-quantity-control">
                        <button
                          type="button"
                          aria-label={`Decrease ${row?.product?.name || "item"} quantity`}
                          disabled={placing || item.quantity <= 1}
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
                            item.quantity >= 99 ||
                            row?.canIncrement === false
                          }
                          onClick={() => updateQuantity(key, item.quantity + 1)}
                        >
                          +
                        </button>
                      </div>
                      {row?.status === "unavailable" ? (
                        <small className="storefront-field-error">
                          {row.message}
                        </small>
                      ) : null}
                      {row?.status === "valid" ? (
                        <small>
                          {money(row.unitPriceCents)} each ·{" "}
                          {money(row.lineTotalCents)}
                        </small>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      aria-label="Remove item"
                      disabled={placing}
                      onClick={() => removeItem(key)}
                    >
                      ×
                    </button>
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
            <fieldset className="storefront-checkout-payment">
              <legend>
                Payment Method <span>*</span>
              </legend>
              <label className="storefront-choice">
                <input
                  type="radio"
                  name="payment"
                  checked={paymentMethod === "cash_on_delivery"}
                  disabled={placing}
                  onChange={() => setPaymentMethod("cash_on_delivery")}
                  aria-invalid={Boolean(data?.fieldErrors.paymentMethod)}
                  aria-describedby={
                    data?.fieldErrors.paymentMethod
                      ? "checkout-payment-error"
                      : undefined
                  }
                />
                <span>
                  <strong>Cash on Delivery</strong>
                  <small>Pay when your order arrives.</small>
                </span>
              </label>
              <label className="storefront-choice storefront-choice-unavailable">
                <input
                  type="radio"
                  name="payment"
                  checked={false}
                  readOnly
                  disabled
                  aria-describedby="checkout-whish-unavailable"
                />
                <span>
                  <strong>Whish Money</strong>
                  <small id="checkout-whish-unavailable">
                    <span className="storefront-unavailable-pill">
                      Temporarily unavailable
                    </span>
                    Online payment is coming soon.
                  </small>
                </span>
              </label>
              {data?.fieldErrors.paymentMethod ? (
                <p
                  id="checkout-payment-error"
                  className="storefront-field-error"
                >
                  {data.fieldErrors.paymentMethod}
                </p>
              ) : null}
            </fieldset>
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
              disabled={!data?.readyToPlace || state.loading || placing}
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
      <StorefrontFooter storeDetails={data?.storeDetails} />
    </div>
  );
}
