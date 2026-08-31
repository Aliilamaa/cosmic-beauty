import { useEffect, useRef, useState } from "react";
import StorefrontFooter from "../components/StorefrontFooter.jsx";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import * as storefrontApi from "../services/storefrontApi.js";
import { centsToDollars } from "../utils/money.js";

function safeCents(value) {
  if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function money(value, currency = "USD") {
  const cents = safeCents(value);
  return cents === null
    ? "Unavailable"
    : `${currency} ${centsToDollars(cents)}`;
}

function SnapshotSelections({ selections = [] }) {
  if (!selections.length) return null;
  return (
    <span className="storefront-snapshot-selections">
      {selections
        .map(({ optionName, value }) => `${optionName}: ${value}`)
        .join(" · ")}
    </span>
  );
}

export default function StorefrontTrackOrderPage() {
  const [shell, setShell] = useState(null);
  const [trackingId, setTrackingId] = useState("");
  const [phone, setPhone] = useState("");
  const [order, setOrder] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const pendingRef = useRef(false);
  const trackingRef = useRef(null);
  const errorRef = useRef(null);
  const statusHeadingRef = useRef(null);

  useEffect(() => {
    let active = true;
    storefrontApi.getLanding().then(
      (data) => active && setShell(data),
      () => active && setShell(null)
    );
    return () => {
      active = false;
    };
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError("");
    setAnnouncement("Tracking your Order.");
    try {
      const result = await storefrontApi.trackOrder({ trackingId, phone });
      setOrder(result.order);
      setAnnouncement(`Order status: ${result.order.statusLabel}.`);
      window.requestAnimationFrame(() => statusHeadingRef.current?.focus());
    } catch (requestError) {
      const message =
        requestError.code === "TRACK_ORDER_THROTTLED" ||
        requestError.status === 429
          ? "Too many tracking attempts. Please wait and try again."
          : requestError.code === "ORDER_NOT_FOUND" ||
              requestError.status === 404
            ? "We couldn't find an Order matching those details."
            : "We couldn't track your Order right now. Please try again.";
      setError(message);
      setAnnouncement("");
      window.requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  function trackAnother() {
    setOrder(null);
    setError("");
    setTrackingId("");
    setPhone("");
    setCopyStatus("");
    setAnnouncement("The Track Order form is ready.");
    window.requestAnimationFrame(() => trackingRef.current?.focus());
  }

  async function copyTrackingId() {
    try {
      await navigator.clipboard.writeText(order.trackingId);
      setCopyStatus("Tracking ID copied.");
    } catch {
      setCopyStatus("Copy failed. Select the Tracking ID to copy it.");
    }
  }

  return (
    <div className="storefront-page storefront-track-page">
      <StorefrontHeader
        categories={shell?.categories ?? []}
        brands={shell?.brands ?? []}
        instagramUrl={shell?.storeDetails?.instagramUrl}
      />
      <main className="storefront-track-shell">
        <p className="sr-only" role="status" aria-live="polite">
          {announcement}
        </p>
        {!order ? (
          <section className="storefront-checkout-card storefront-track-form-card">
            <header>
              <span className="storefront-state-mark" aria-hidden="true" />
              <h1>Track Your Order</h1>
              <p>
                Enter your Tracking ID and the phone number used at Checkout.
              </p>
            </header>
            <form onSubmit={submit} aria-busy={pending}>
              <div className="storefront-track-field">
                <label htmlFor="track-order-id">Tracking ID</label>
                <input
                  id="track-order-id"
                  ref={trackingRef}
                  required
                  autoComplete="off"
                  aria-describedby={`track-id-help${error ? " track-order-error" : ""}`}
                  value={trackingId}
                  onChange={(event) => setTrackingId(event.target.value)}
                  disabled={pending}
                />
                <small id="track-id-help">
                  Use the reference beginning with CB- from your confirmation.
                </small>
              </div>
              <div className="storefront-track-field">
                <label htmlFor="track-order-phone">Phone number</label>
                <input
                  id="track-order-phone"
                  required
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  aria-describedby={`track-phone-help${error ? " track-order-error" : ""}`}
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  disabled={pending}
                />
                <small id="track-phone-help">
                  Enter the same Lebanon phone number used at Checkout.
                </small>
              </div>
              {error ? (
                <p
                  ref={errorRef}
                  id="track-order-error"
                  className="storefront-form-error"
                  role="alert"
                  tabIndex={-1}
                >
                  {error}
                </p>
              ) : null}
              <button type="submit" disabled={pending}>
                {pending ? "Tracking…" : error ? "Try Again" : "Track Order"}
              </button>
            </form>
          </section>
        ) : (
          <section
            className="storefront-track-result"
            aria-labelledby="tracked-order-title"
          >
            <header>
              <p>Current Order status</p>
              <h1 ref={statusHeadingRef} id="tracked-order-title" tabIndex={-1}>
                {order.statusLabel}
              </h1>
            </header>
            <section
              className="storefront-track-reference"
              aria-labelledby="tracked-reference-title"
            >
              <div>
                <h2 id="tracked-reference-title">Tracking ID</h2>
                <code>{order.trackingId}</code>
                <small>
                  Placed{" "}
                  <time dateTime={order.placedAt}>
                    {new Date(order.placedAt).toLocaleString()}
                  </time>
                </small>
              </div>
              <button type="button" onClick={copyTrackingId}>
                Copy Tracking ID
              </button>
              <p role="status" aria-live="polite">
                {copyStatus}
              </p>
            </section>
            <section
              className="storefront-checkout-card"
              aria-labelledby="tracking-progress-title"
            >
              <h2 id="tracking-progress-title">Tracking</h2>
              <ol
                className="storefront-track-timeline"
                aria-label="Order progress"
              >
                {order.timeline.map((entry) => (
                  <li
                    key={entry.step}
                    className={`is-${entry.state}`}
                    aria-current={
                      entry.state === "current" ? "step" : undefined
                    }
                  >
                    <span
                      className="storefront-track-step-icon"
                      aria-hidden="true"
                    >
                      {entry.state === "complete"
                        ? "✓"
                        : entry.state === "current"
                          ? "•"
                          : ""}
                    </span>
                    <div>
                      <strong>{entry.label}</strong>
                      <span className="storefront-track-step-state">
                        {entry.state === "complete"
                          ? "Completed"
                          : entry.state === "current"
                            ? "Current status"
                            : "Upcoming"}
                      </span>
                      {entry.occurredAt ? (
                        <time dateTime={entry.occurredAt}>
                          {new Date(entry.occurredAt).toLocaleString()}
                        </time>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
            <section
              className="storefront-checkout-card"
              aria-labelledby="tracked-items-title"
            >
              <h2 id="tracked-items-title">Items</h2>
              <div className="storefront-track-items">
                {order.items.map((item, index) => (
                  <article key={`${item.name}-${index}`}>
                    <div>
                      <strong>{item.name}</strong>
                      <SnapshotSelections selections={item.selections} />
                      {item.components.map((component, componentIndex) => (
                        <small key={`${component.name}-${componentIndex}`}>
                          {component.name} × {component.quantity}
                          <SnapshotSelections
                            selections={component.selections}
                          />
                        </small>
                      ))}
                      <small>
                        Quantity {item.quantity} ·{" "}
                        {money(item.unitPriceCents, order.currency)} each
                      </small>
                    </div>
                    <strong>
                      {money(item.lineTotalCents, order.currency)}
                    </strong>
                  </article>
                ))}
              </div>
            </section>
            <section
              className="storefront-checkout-card storefront-track-payment"
              aria-labelledby="tracked-payment-title"
            >
              <h2 id="tracked-payment-title">Payment</h2>
              <dl>
                <div>
                  <dt>Payment method</dt>
                  <dd>{order.paymentMethodLabel}</dd>
                </div>
                <div>
                  <dt>Payment status</dt>
                  <dd>{order.paymentStatusLabel}</dd>
                </div>
              </dl>
            </section>
            <section
              className="storefront-checkout-card storefront-track-summary"
              aria-labelledby="tracked-summary-title"
            >
              <h2 id="tracked-summary-title">Order Summary</h2>
              <dl>
                <div>
                  <dt>Products subtotal</dt>
                  <dd>{money(order.subtotalCents, order.currency)}</dd>
                </div>
                <div>
                  <dt>Delivery</dt>
                  <dd>{money(order.deliveryFeeCents, order.currency)}</dd>
                </div>
                <div className="total">
                  <dt>Total</dt>
                  <dd>{money(order.totalCents, order.currency)}</dd>
                </div>
              </dl>
            </section>
            <button
              type="button"
              className="storefront-primary-action"
              onClick={trackAnother}
            >
              Track another Order
            </button>
          </section>
        )}
      </main>
      <StorefrontFooter
        storeDetails={shell?.storeDetails}
        publishedPolicySlugs={shell?.publishedPolicySlugs}
      />
    </div>
  );
}
