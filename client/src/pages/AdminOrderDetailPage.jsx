import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import ConfirmActionDialog from "../components/ConfirmActionDialog.jsx";
import OrderStatusBadge from "../components/OrderStatusBadge.jsx";
import { useAuth } from "../hooks/useAuth.js";
import { ToastContext } from "../hooks/useToast.js";
import * as ordersApi from "../services/adminOrdersApi.js";
import { centsToDollars } from "../utils/money.js";
import {
  deliveryAreaLabel,
  inventoryStatusLabel,
  orderStatusLabel,
  paymentMethodLabel,
  paymentStatusLabel,
} from "../utils/orderLabels.js";

const money = (value) => `USD ${centsToDollars(Number(value))}`;
const NEXT_STATUS = {
  placed: ["confirmed", "Confirm", "Confirming…"],
  confirmed: ["out_for_delivery", "Mark Out for delivery", "Updating…"],
  out_for_delivery: ["delivered", "Mark Delivered", "Updating…"],
};

function historyLabel(event) {
  const format =
    event.event_type === "payment_status"
      ? paymentStatusLabel
      : orderStatusLabel;
  return {
    kind: event.event_type === "payment_status" ? "Payment" : "Order status",
    from: event.from_value ? format(event.from_value) : "",
    to: format(event.to_value),
  };
}

export default function AdminOrderDetailPage() {
  const { id } = useParams();
  const { user } = useAuth();
  /* Read through the context rather than useToast(): the hook throws when no
     ToastProvider is mounted. The inline status region below is what actually
     announces every outcome, so the toast is a courtesy on top of it and a
     missing provider degrades instead of crashing. */
  const toast = useContext(ToastContext);
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [confirmDeny, setConfirmDeny] = useState(false);
  const [confirmRefund, setConfirmRefund] = useState(false);
  const request = useRef(0);
  const errorRef = useRef(null);

  const load = useCallback(async () => {
    const sequence = ++request.current;
    setLoading(true);
    try {
      const response = await ordersApi.getOrder(id);
      if (sequence !== request.current) return;
      setDetail(response);
      setError("");
    } catch (requestError) {
      if (sequence === request.current)
        setError(requestError.message || "Order could not be loaded.");
    } finally {
      if (sequence === request.current) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => {
      window.clearTimeout(timer);
      request.current += 1;
    };
  }, [load]);

  async function mutate(work, successMessage) {
    if (pending || !detail) return false;
    setPending(true);
    setError("");
    setNotice("");
    try {
      await work(detail.order.version);
      await load();
      setNotice(successMessage);
      return true;
    } catch (requestError) {
      if (requestError.code === "ORDER_CONFLICT") {
        await load();
        setError(
          "This Order changed. Review its current state before acting again."
        );
      } else {
        if (requestError.status === 409) await load();
        setError(requestError.message || "The Order could not be updated.");
      }
      window.requestAnimationFrame(() => errorRef.current?.focus());
      return false;
    } finally {
      setPending(false);
    }
  }

  if (loading && !detail)
    return (
      <section className="panel" role="status">
        <p>Loading Order…</p>
      </section>
    );
  if (!detail)
    return (
      <section className="panel">
        <p className="form-error" role="alert">
          {error || "Order not found."}
        </p>
        <button type="button" className="secondary" onClick={() => void load()}>
          Retry
        </button>
      </section>
    );

  const { order, items = [], components = [], history = [] } = detail;
  const next = NEXT_STATUS[order.status];
  const isAdmin = user?.role === "admin";
  const mayDeny = ["placed", "confirmed", "out_for_delivery"].includes(
    order.status
  );
  const mayMarkPaid =
    order.paymentMethod === "cash_on_delivery" &&
    order.paymentStatus === "pending" &&
    order.status === "delivered";
  /* Mirrors refundOrder's own guard exactly, so the action never appears where
     the server would refuse it. The payment-method clause is what keeps Whish
     out: refunding Whish means asking Whish to return the money, which has no
     provider integration yet. */
  const mayRefund =
    order.paymentMethod === "cash_on_delivery" &&
    order.paymentStatus === "paid" &&
    ["delivered", "denied"].includes(order.status);
  const hasActions = isAdmin && (next || mayDeny || mayMarkPaid || mayRefund);

  return (
    <section className="panel admin-order-detail" aria-labelledby="order-title">
      <div className="section-heading admin-order-heading">
        <div>
          <Link to="/admin/orders">← Back to Orders</Link>
          <h2 id="order-title">
            Order{" "}
            <span className="admin-order-tracking">{order.trackingId}</span>
          </h2>
          <p>
            Placed{" "}
            <time dateTime={order.placedAt}>
              {new Date(order.placedAt).toLocaleString()}
            </time>
          </p>
          <div className="admin-order-heading-badges">
            <OrderStatusBadge value={order.status} />
            <OrderStatusBadge kind="payment" value={order.paymentStatus} />
          </div>
        </div>
        {hasActions ? (
          <div className="button-row admin-order-actions">
            {next ? (
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  mutate(
                    (version) =>
                      ordersApi.updateOrderStatus(id, {
                        expectedVersion: version,
                        status: next[0],
                      }),
                    `Order is now ${orderStatusLabel(next[0])}.`
                  )
                }
              >
                {pending ? next[2] : next[1]}
              </button>
            ) : null}
            {mayMarkPaid ? (
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() =>
                  mutate(
                    (version) =>
                      ordersApi.updateOrderPayment(id, {
                        expectedVersion: version,
                        status: "paid",
                      }),
                    "Payment marked Paid."
                  )
                }
              >
                {pending ? "Marking Paid…" : "Mark Paid"}
              </button>
            ) : null}
            {mayRefund ? (
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() => setConfirmRefund(true)}
              >
                Refund
              </button>
            ) : null}
            {mayDeny ? (
              <button
                type="button"
                className="danger"
                disabled={pending}
                onClick={() => setConfirmDeny(true)}
              >
                Deny
              </button>
            ) : null}
          </div>
        ) : !isAdmin ? (
          <p className="admin-order-readonly">
            Read-only access — Admins manage Order status and payment.
          </p>
        ) : null}
      </div>
      <div className="status-region" role="status" aria-live="polite">
        {notice ? <p className="success-message">{notice}</p> : null}
      </div>
      {error ? (
        <p className="form-error" role="alert" tabIndex={-1} ref={errorRef}>
          {error}
        </p>
      ) : null}
      <div className="admin-order-summary-grid">
        <section aria-labelledby="order-summary-title">
          <h3 id="order-summary-title">Order</h3>
          <dl>
            <div>
              <dt>Status</dt>
              <dd>{orderStatusLabel(order.status)}</dd>
            </div>
            <div>
              <dt>Payment</dt>
              <dd>
                {paymentMethodLabel(order.paymentMethod)} ·{" "}
                {paymentStatusLabel(order.paymentStatus)}
              </dd>
            </div>
            <div>
              <dt>Inventory</dt>
              <dd>{inventoryStatusLabel(order.inventoryStatus)}</dd>
            </div>
            <div>
              <dt>Total</dt>
              <dd>{money(order.totalCents)}</dd>
            </div>
          </dl>
        </section>
        <section aria-labelledby="order-customer-title">
          <h3 id="order-customer-title">Customer</h3>
          <p className="admin-order-wrap">
            {order.customer.fullName}
            <br />
            {order.customer.email}
            <br />
            {order.customer.phone}
          </p>
        </section>
        <section aria-labelledby="order-delivery-title">
          <h3 id="order-delivery-title">Delivery</h3>
          <p className="admin-order-wrap">
            {order.customer.address}
            <br />
            {order.customer.area}
          </p>
          <dl>
            <div>
              <dt>Area</dt>
              <dd>{deliveryAreaLabel(order.deliveryArea)}</dd>
            </div>
            <div>
              <dt>Delivery fee</dt>
              <dd>{money(order.deliveryFeeCents)}</dd>
            </div>
          </dl>
          {order.customer.notes ? (
            <p className="admin-order-wrap">
              <strong>Notes:</strong> {order.customer.notes}
            </p>
          ) : null}
        </section>
      </div>
      <section aria-labelledby="order-items-title">
        <h3 id="order-items-title">Items</h3>
        <div className="table-wrap">
          <table className="admin-order-items-table">
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Quantity</th>
                <th scope="col">Unit price</th>
                <th scope="col">Total</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const setComponents = components.filter(
                  (component) => component.order_item_id === item.id
                );
                return (
                  <tr key={item.id}>
                    <td>
                      <strong>{item.product_name_snapshot}</strong>
                      {item.selected_options_snapshot?.length ? (
                        <small className="block-muted">
                          {item.selected_options_snapshot
                            .map(
                              ({ optionName, value }) =>
                                `${optionName}: ${value}`
                            )
                            .join(" · ")}
                        </small>
                      ) : null}
                      {setComponents.length ? (
                        <small className="block-muted">
                          Includes:{" "}
                          {setComponents
                            .map(
                              (component) =>
                                `${component.product_name_snapshot} × ${component.total_quantity}`
                            )
                            .join(" · ")}
                        </small>
                      ) : null}
                    </td>
                    <td>{item.quantity}</td>
                    <td>{money(item.unit_price_cents)}</td>
                    <td>{money(item.line_total_cents)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <section className="admin-order-totals" aria-label="Order totals">
        <dl>
          <div>
            <dt>Subtotal</dt>
            <dd>{money(order.subtotalCents)}</dd>
          </div>
          <div>
            <dt>Delivery</dt>
            <dd>{money(order.deliveryFeeCents)}</dd>
          </div>
          <div className="total">
            <dt>Total</dt>
            <dd>{money(order.totalCents)}</dd>
          </div>
        </dl>
      </section>
      <section aria-labelledby="order-history-title">
        <h3 id="order-history-title">History</h3>
        {history.length ? (
          <ol className="admin-order-history">
            {history.map((event) => {
              const entry = historyLabel(event);
              return (
                <li key={event.id}>
                  <strong>{entry.kind}</strong>:{" "}
                  {entry.from ? `${entry.from} → ` : ""}
                  {entry.to}{" "}
                  <time dateTime={event.occurred_at}>
                    {new Date(event.occurred_at).toLocaleString()}
                  </time>
                  {event.reason ? (
                    <p className="admin-order-wrap">{event.reason}</p>
                  ) : null}
                </li>
              );
            })}
          </ol>
        ) : (
          <p>No history available.</p>
        )}
      </section>
      {confirmDeny ? (
        <ConfirmActionDialog
          title="Deny this Order?"
          message="Denying this Order will return its reserved stock to inventory. This cannot be undone."
          confirmLabel={pending ? "Denying…" : "Deny Order"}
          danger
          pending={pending}
          onCancel={() => !pending && setConfirmDeny(false)}
          onConfirm={async () => {
            await mutate(
              (version) =>
                ordersApi.updateOrderStatus(id, {
                  expectedVersion: version,
                  status: "denied",
                }),
              "Order denied and stock returned."
            );
            setConfirmDeny(false);
          }}
        />
      ) : null}

      {/* The amount is stated so "full refund" is a figure rather than a
          claim, and it is read from the Order the server returned -- there is
          no amount input, because the reversal is calculated from the payment
          being reversed and nothing a client sends could change it. */}
      {confirmRefund ? (
        <ConfirmActionDialog
          title="Refund this Order?"
          message={`This refunds the full ${money(order.totalCents)} payment for ${order.trackingId}. The Order and its payment will both show Refunded. This cannot be undone.`}
          confirmLabel={pending ? "Refunding…" : "Refund Order"}
          danger
          pending={pending}
          onCancel={() => !pending && setConfirmRefund(false)}
          onConfirm={async () => {
            const refunded = await mutate(
              (version) =>
                ordersApi.refundOrder(id, { expectedVersion: version }),
              "Order refunded."
            );
            if (refunded)
              toast?.showToast?.({
                tone: "success",
                message: "Order refunded.",
              });
            setConfirmRefund(false);
          }}
        />
      ) : null}
    </section>
  );
}
