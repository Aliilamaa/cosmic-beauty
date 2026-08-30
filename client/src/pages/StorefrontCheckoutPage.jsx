import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import StorefrontFooter from "../components/StorefrontFooter.jsx";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import { useCart } from "../context/CartContext.jsx";
import * as storefrontApi from "../services/storefrontApi.js";
import { centsToDollars } from "../utils/money.js";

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
  const {
    items,
    updateQuantity,
    removeItem,
    identity,
    reconcileValidatedCart,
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
  const [retryCount, setRetryCount] = useState(0);
  const [emptyShell, setEmptyShell] = useState(null);
  const formRef = useRef(null);
  const payload = useMemo(
    () => ({ items, customer, deliveryArea, paymentMethod }),
    [items, customer, deliveryArea, paymentMethod]
  );
  useEffect(() => {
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
  }, [items, payload, reconcileValidatedCart, retryCount]);
  const data = state.data;
  const navigation = data?.navigation ?? { categories: [], brands: [] };
  const setField = (field) => (event) =>
    setCustomer((value) => ({ ...value, [field]: event.target.value }));
  async function placeOrder(event) {
    event.preventDefault();
    setNotice("");
    setState({ data: null, loading: true, error: null });
    try {
      const fresh = await storefrontApi.validateCheckout(payload);
      reconcileValidatedCart(fresh);
      setState({ data: fresh, error: null, loading: false });
      if (fresh.readyToPlace) setNotice("Order placement is coming soon.");
      else
        window.requestAnimationFrame(() =>
          formRef.current?.querySelector('[aria-invalid="true"]')?.focus()
        );
    } catch (error) {
      setState({ data: null, error, loading: false });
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
        <StorefrontFooter storeDetails={emptyShell?.storeDetails} />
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
        <form ref={formRef} onSubmit={placeOrder} noValidate>
          <div className="storefront-checkout-main">
            <section className="storefront-checkout-card">
              <h2>Customer</h2>
              <label>
                Full Name <span>*</span>
                <input
                  name="name"
                  autoComplete="name"
                  value={customer.fullName}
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
                          disabled={
                            item.quantity >= 99 || row?.canIncrement === false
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
              <label className="storefront-choice">
                <input
                  type="radio"
                  name="payment"
                  checked={paymentMethod === "whish"}
                  onChange={() => setPaymentMethod("whish")}
                  aria-invalid={Boolean(data?.fieldErrors.paymentMethod)}
                  aria-describedby={
                    data?.fieldErrors.paymentMethod
                      ? "checkout-payment-error"
                      : undefined
                  }
                />
                <span>
                  <strong>Whish Money</strong>
                  <small>Payment instructions will be provided later.</small>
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
            <button
              className="storefront-primary-action"
              disabled={!data?.readyToPlace || state.loading}
              type="submit"
            >
              {state.loading ? "Validating…" : "Place Order"}
            </button>
            <p className="storefront-checkout-note">
              Final placement and payment are not active yet.
            </p>
            <p aria-live="polite">{notice}</p>
          </aside>
        </form>
      </main>
      <StorefrontFooter storeDetails={data?.storeDetails} />
    </div>
  );
}
