import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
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
  const { items, updateQuantity, removeItem, identity } = useCart();
  const [customer, setCustomer] = useState(blank);
  const [deliveryArea, setDeliveryArea] = useState(null);
  const [paymentMethod, setPaymentMethod] = useState(null);
  const [state, setState] = useState({
    data: null,
    error: null,
    loading: false,
  });
  const [notice, setNotice] = useState("");
  const formRef = useRef(null);
  const payload = useMemo(
    () => ({ items, customer, deliveryArea, paymentMethod }),
    [items, customer, deliveryArea, paymentMethod]
  );
  useEffect(() => {
    if (!items.length) return undefined;
    let active = true;
    const timer = setTimeout(() => {
      setState((current) => ({ ...current, loading: true, error: null }));
      storefrontApi.validateCheckout(payload).then(
        (data) => active && setState({ data, error: null, loading: false }),
        (error) =>
          active &&
          setState((current) => ({ ...current, error, loading: false }))
      );
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [items, payload]);
  const data = state.data;
  const navigation = data?.navigation ?? { categories: [], brands: [] };
  const setField = (field) => (event) =>
    setCustomer((value) => ({ ...value, [field]: event.target.value }));
  async function placeOrder(event) {
    event.preventDefault();
    setNotice("");
    setState((value) => ({ ...value, loading: true, error: null }));
    try {
      const fresh = await storefrontApi.validateCheckout(payload);
      setState({ data: fresh, error: null, loading: false });
      if (fresh.readyToPlace) setNotice("Order placement is coming soon.");
      else
        window.requestAnimationFrame(() =>
          formRef.current?.querySelector('[aria-invalid="true"]')?.focus()
        );
    } catch (error) {
      setState((value) => ({ ...value, error, loading: false }));
    }
  }
  if (!items.length)
    return (
      <div className="storefront-page">
        <StorefrontHeader categories={[]} brands={[]} />
        <main className="storefront-empty-cart">
          <h1>Your cart is empty</h1>
          <Link to="/shop">Return to Shop</Link>
        </main>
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
                  value={customer.fullName}
                  maxLength="120"
                  onChange={setField("fullName")}
                  aria-invalid={Boolean(data?.fieldErrors.fullName)}
                />
              </label>
              {data?.fieldErrors.fullName ? (
                <p className="storefront-field-error">
                  {data.fieldErrors.fullName}
                </p>
              ) : null}
              <label>
                WhatsApp Number <span>*</span>
                <div className="storefront-phone-input">
                  <span>+961</span>
                  <input
                    value={customer.phone}
                    inputMode="tel"
                    maxLength="12"
                    onChange={setField("phone")}
                    aria-invalid={Boolean(data?.fieldErrors.phone)}
                  />
                </div>
              </label>
              {data?.fieldErrors.phone ? (
                <p className="storefront-field-error">
                  {data.fieldErrors.phone}
                </p>
              ) : null}
              <label>
                Email <span>*</span>
                <input
                  type="email"
                  value={customer.email}
                  maxLength="254"
                  onChange={setField("email")}
                  aria-invalid={Boolean(data?.fieldErrors.email)}
                />
              </label>
              {data?.fieldErrors.email ? (
                <p className="storefront-field-error">
                  {data.fieldErrors.email}
                </p>
              ) : null}
              <label>
                Delivery Address <span>*</span>
                <textarea
                  value={customer.address}
                  maxLength="500"
                  onChange={setField("address")}
                  aria-invalid={Boolean(data?.fieldErrors.address)}
                />
              </label>
              {data?.fieldErrors.address ? (
                <p className="storefront-field-error">
                  {data.fieldErrors.address}
                </p>
              ) : null}
              <label>
                Area/Region <span>*</span>
                <input
                  value={customer.area}
                  maxLength="120"
                  onChange={setField("area")}
                  aria-invalid={Boolean(data?.fieldErrors.area)}
                />
              </label>
              {data?.fieldErrors.area ? (
                <p className="storefront-field-error">
                  {data.fieldErrors.area}
                </p>
              ) : null}
              <label>
                Delivery Notes{" "}
                <textarea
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
                <p className="storefront-field-error">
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
                          disabled={item.quantity <= 1}
                          onClick={() => updateQuantity(key, item.quantity - 1)}
                        >
                          −
                        </button>
                        <span>{item.quantity}</span>
                        <button
                          type="button"
                          disabled={item.quantity >= 99}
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
                />
                <span>
                  <strong>Whish Money</strong>
                  <small>Payment instructions will be provided later.</small>
                </span>
              </label>
              {data?.fieldErrors.paymentMethod ? (
                <p className="storefront-field-error">
                  {data.fieldErrors.paymentMethod}
                </p>
              ) : null}
            </fieldset>
            {state.error ? (
              <p role="alert" className="storefront-field-error">
                {state.error.message}
              </p>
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
    </div>
  );
}
