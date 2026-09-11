import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import PageTitle from "../components/PageTitle.jsx";
import { useCart } from "../context/CartContext.jsx";
import { centsToDollars } from "../utils/money.js";
import { loadConfirmation } from "../utils/orderSession.js";
import {
  deliveryAreaLabel,
  orderStatusLabel,
  paymentMethodLabel,
  paymentStatusLabel,
} from "../utils/orderLabels.js";

const money = (value) => `USD ${centsToDollars(value)}`;

export default function StorefrontOrderConfirmationPage() {
  const navigate = useNavigate();
  const { items: cartItems } = useCart();
  const [confirmation] = useState(loadConfirmation);
  const [copyStatus, setCopyStatus] = useState("");

  useEffect(() => {
    if (!confirmation) {
      navigate(cartItems.length ? "/checkout" : "/shop", { replace: true });
      return undefined;
    }
    return undefined;
  }, [cartItems.length, confirmation, navigate]);

  if (!confirmation) return null;

  async function copyTrackingId() {
    try {
      await navigator.clipboard.writeText(confirmation.trackingId);
      setCopyStatus("Tracking ID copied.");
    } catch {
      setCopyStatus("Copy failed. Select the tracking ID to copy it.");
    }
  }

  return (
    <>
      <PageTitle section="Order Confirmation" />
      <main
        id="main"
        className="storefront-confirmation-shell storefront-confirmation-page"
      >
        <header>
          {/* Replaces the decorative .storefront-state-mark that used to sit
              here: a 42x3px pink bar which, being a block box inside a
              centre-aligned header, did not centre and hung off the left as
              an unlabelled dash. Decorative and hidden from assistive tech --
              the success is stated in the text beneath it, so the mark is
              never the only thing carrying the news. */}
          <svg
            className="storefront-success-check"
            viewBox="0 0 52 52"
            role="presentation"
            aria-hidden="true"
            focusable="false"
          >
            <circle cx="26" cy="26" r="24" />
            <path d="M15 27.5 22.5 35 37.5 19" />
          </svg>
          <p>Order placed successfully</p>
          <h1>Thank you for your Order.</h1>
          <p>Your Cash on Delivery Order has been received.</p>
        </header>
        <section
          className="storefront-checkout-card"
          aria-labelledby="tracking-title"
        >
          <h2 id="tracking-title">Tracking ID</h2>
          <p className="storefront-confirmation-hint">
            Keep this reference. Our team uses it for any question about your
            Order.
          </p>
          <div className="storefront-confirmation-tracking">
            <code>{confirmation.trackingId}</code>
            <button type="button" onClick={copyTrackingId}>
              Copy tracking ID
            </button>
          </div>
          <p role="status" aria-live="polite">
            {copyStatus}
          </p>
          <dl>
            <div>
              <dt>Order status</dt>
              <dd>{orderStatusLabel(confirmation.status)}</dd>
            </div>
            <div>
              <dt>Placed</dt>
              <dd>
                <time dateTime={confirmation.placedAt}>
                  {new Date(confirmation.placedAt).toLocaleString()}
                </time>
              </dd>
            </div>
            <div>
              <dt>Delivery</dt>
              <dd>{deliveryAreaLabel(confirmation.deliveryArea)}</dd>
            </div>
            <div>
              <dt>Payment</dt>
              <dd>
                {paymentMethodLabel(confirmation.paymentMethod)} ·{" "}
                {paymentStatusLabel(confirmation.paymentStatus)}
              </dd>
            </div>
          </dl>
        </section>
        <section
          className="storefront-checkout-card"
          aria-labelledby="confirmation-items-title"
        >
          <h2 id="confirmation-items-title">Items</h2>
          <div className="storefront-confirmation-items">
            {confirmation.items.map((item, index) => (
              <article key={`${item.name}-${index}`}>
                <div>
                  <strong>{item.name}</strong>
                  {item.selections.length ? (
                    <small>
                      {item.selections
                        .map(
                          ({ optionName, value }) => `${optionName}: ${value}`
                        )
                        .join(" · ")}
                    </small>
                  ) : null}
                  <small>
                    Quantity {item.quantity} · {money(item.unitPriceCents)} each
                  </small>
                </div>
                <strong>{money(item.lineTotalCents)}</strong>
              </article>
            ))}
          </div>
          <dl className="storefront-confirmation-totals">
            <div>
              <dt>Subtotal</dt>
              <dd>{money(confirmation.subtotalCents)}</dd>
            </div>
            <div>
              <dt>Delivery</dt>
              <dd>{money(confirmation.deliveryFeeCents)}</dd>
            </div>
            <div className="total">
              <dt>Total</dt>
              <dd>{money(confirmation.totalCents)}</dd>
            </div>
          </dl>
        </section>
        <section
          className="storefront-checkout-card"
          aria-labelledby="next-steps-title"
        >
          <h2 id="next-steps-title">What happens next</h2>
          {/* Confirmed facts only. No contact promise and no delivery
              estimate: neither is something this page is in a position to
              commit the shop to. */}
          <ul className="storefront-confirmation-next">
            <li>Keep your Tracking ID to check your Order status.</li>
            <li>You can track your Order at any time from Track Order.</li>
            <li>Payment will be collected on delivery.</li>
          </ul>
        </section>
        <div className="storefront-confirmation-actions">
          <button
            type="button"
            className="storefront-primary-action"
            onClick={() => navigate("/track-order")}
          >
            Track Order
          </button>
          <button
            type="button"
            className="storefront-secondary-action"
            onClick={() => navigate("/shop")}
          >
            Continue Shopping
          </button>
        </div>
      </main>
    </>
  );
}
