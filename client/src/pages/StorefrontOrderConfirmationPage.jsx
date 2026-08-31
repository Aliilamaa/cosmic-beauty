import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import StorefrontFooter from "../components/StorefrontFooter.jsx";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import { useCart } from "../context/CartContext.jsx";
import * as storefrontApi from "../services/storefrontApi.js";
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
  const [shell, setShell] = useState(null);
  const [copyStatus, setCopyStatus] = useState("");

  useEffect(() => {
    if (!confirmation) {
      navigate(cartItems.length ? "/checkout" : "/shop", { replace: true });
      return undefined;
    }
    let active = true;
    storefrontApi.getLanding().then(
      (data) => active && setShell(data),
      () => active && setShell(null)
    );
    return () => {
      active = false;
    };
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
    <div className="storefront-page storefront-confirmation-page">
      <StorefrontHeader
        categories={shell?.categories ?? []}
        brands={shell?.brands ?? []}
        instagramUrl={shell?.storeDetails?.instagramUrl}
      />
      <main className="storefront-confirmation-shell">
        <header>
          <span className="storefront-state-mark" aria-hidden="true" />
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
        <Link className="storefront-primary-action" to="/shop">
          Continue Shopping
        </Link>
      </main>
      <StorefrontFooter
        storeDetails={shell?.storeDetails}
        publishedPolicySlugs={shell?.publishedPolicySlugs}
      />
    </div>
  );
}
