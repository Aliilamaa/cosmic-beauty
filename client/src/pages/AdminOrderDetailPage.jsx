import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import AdminIcon from "../components/AdminIcon.jsx";
import ConfirmActionDialog from "../components/ConfirmActionDialog.jsx";
import OrderStatusBadge from "../components/OrderStatusBadge.jsx";
import { useAuth } from "../hooks/useAuth.js";
import { useRealtime } from "../hooks/useRealtime.js";
import { PASSIVE_REQUEST } from "../services/api.js";
import { ToastContext } from "../hooks/useToast.js";
import * as ordersApi from "../services/adminOrdersApi.js";
import { formatLocalDateTime } from "../utils/dateTime.js";
import { formatDisplayOrderNumber } from "../utils/orderDisplay.js";
import { centsToDollars } from "../utils/money.js";
import {
  mutationErrorToast,
  refreshWarningToast,
  successToast,
} from "../utils/mutationFeedback.js";
import {
  deliveryAreaLabel,
  inventoryStatusLabel,
  orderStatusLabel,
  paymentMethodLabel,
  paymentStatusLabel,
} from "../utils/orderLabels.js";

const money = (value) => `USD ${centsToDollars(Number(value))}`;

/* Presentation-only tone maps. Neither reads or changes any status: they
   name the chip an existing status should wear, using the shared
   .admin-data-chip vocabulary the rest of the console already speaks. */

/* Inventory is a lifecycle, not a health signal: stock is reserved, then
   finalised, or returned when an Order does not complete. Finalised is the
   one terminal good state, so it is the only success. "Returned" is a
   correct outcome of a denial or refund rather than a fault, so it stays
   neutral instead of borrowing a warning it has not earned. */
const INVENTORY_TONE = {
  consumed: "is-success",
  deducted: "is-plum",
  restocked: "is-neutral",
};

/* The Total's tone follows the money, not the arithmetic. Paid is the only
   state where the figure is revenue in hand; refunded is money that went
   back out and must never read as a positive; anything else is still owed
   and stays quiet. */
function totalTone(paymentStatus) {
  if (paymentStatus === "refunded" || paymentStatus === "failed")
    return "is-danger";
  if (paymentStatus === "paid") return "is-success";
  return "is-plum";
}
const NEXT_STATUS = {
  placed: ["confirmed", "Confirm", "Confirming…"],
  confirmed: ["out_for_delivery", "Mark Out for delivery", "Updating…"],
  out_for_delivery: ["delivered", "Mark Delivered", "Updating…"],
};

/* What each recorded event settled on, as a tone. Presentation only: it reads
   the value the history already stores and never decides it. Ordinary
   lifecycle steps stay plum so that the two that actually need attention --
   money received, or an Order that ended badly -- are the ones carrying
   colour. */
const HISTORY_TONE = {
  order_status: {
    delivered: "is-success",
    denied: "is-danger",
    cancelled: "is-danger",
    refunded: "is-danger",
    placed: "is-neutral",
  },
  payment_status: {
    paid: "is-success",
    pending: "is-warning",
    failed: "is-danger",
    refunded: "is-danger",
  },
};

function historyLabel(event) {
  const payment = event.event_type === "payment_status";
  const inventory = event.event_type === "inventory_status";
  const format = inventory
    ? inventoryStatusLabel
    : payment
      ? paymentStatusLabel
      : orderStatusLabel;
  return {
    kind: inventory
      ? "Inventory (internal)"
      : payment
        ? "Payment"
        : "Order status",
    from: event.from_value ? format(event.from_value) : "",
    to: format(event.to_value),
    tone: HISTORY_TONE[event.event_type]?.[event.to_value] ?? "is-plum",
  };
}

export default function AdminOrderDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { subscribe } = useRealtime();
  /* Read through the context rather than useToast(): the hook throws when no
     ToastProvider is mounted, and a missing provider should degrade instead
     of crashing. A success is now the toast and nothing else -- the inline
     green line is gone -- so it announces; failures stay announce:false at
     their call sites, where the focused error block already speaks them. */
  const toast = useContext(ToastContext);
  const showToast = (options) => toast?.showToast?.({ ...options });
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmDeliveryFailed, setConfirmDeliveryFailed] = useState(false);
  const [confirmReturnStock, setConfirmReturnStock] = useState(false);
  const [confirmRefund, setConfirmRefund] = useState(false);
  const [confirmProgress, setConfirmProgress] = useState(null);
  const mutationPending = useRef(false);
  const request = useRef(0);
  const errorRef = useRef(null);

  const load = useCallback(
    async (options) => {
      const sequence = ++request.current;
      setLoading(true);
      try {
        const response = await ordersApi.getOrder(id, options);
        if (sequence !== request.current) return;
        setDetail(response);
        setError("");
        return true;
      } catch (requestError) {
        if (sequence === request.current)
          setError(requestError.message || "Order could not be loaded.");
        return false;
      } finally {
        if (sequence === request.current) setLoading(false);
      }
    },
    [id]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => {
      window.clearTimeout(timer);
      request.current += 1;
    };
  }, [load]);

  // A push for this specific Order (matched by entityId) reloads it; the
  // event itself carries no data. A push for a different Order is ignored --
  // this page never refetches on someone else's update. While a local
  // mutation is in flight (including its own post-mutation load()),
  // mutationPending is already true for exactly that window, so a push is
  // suppressed here rather than racing the mutation's own authoritative
  // reload -- that reload already fetches the latest state, and normal
  // passive reloads resume as soon as it (and mutationPending) settles.
  useEffect(
    () =>
      subscribe("order.updated", (event) => {
        if (event.entityId === id && !mutationPending.current)
          void load(PASSIVE_REQUEST);
      }),
    [subscribe, id, load]
  );

  useEffect(() => {
    if (!error) return undefined;
    const frame = window.requestAnimationFrame(() => errorRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [error]);

  /* Every Order mutation goes through here -- status progression, Mark
     Paid, Deny, Refund -- so this is the one place that knows the true
     terminal outcome and the only place that raises a toast for one. The
     focused error block already announces a failure, so failure toasts are
     raised announce:false.

     `action` is the verb phrase used when the mutation fails, written to
     read after "Couldn't". */
  async function mutate(work, successMessage, action = "update the Order") {
    if (mutationPending.current || !detail) return false;
    mutationPending.current = true;
    const key = `order:${id}:mutate`;
    setPending(true);
    setError("");
    try {
      await work(detail.order.version);
      /* The reload is required by this flow: the badges, the available
         actions and the history all come from it. A success claimed before
         it settled would point at a screen that no longer matches the
         Order, so a failed reload downgrades the outcome to a warning. */
      const refreshed = await load();
      showToast(
        refreshed
          ? successToast(successMessage, { key })
          : refreshWarningToast(successMessage, { key })
      );
      return true;
    } catch (requestError) {
      if (requestError.code === "ORDER_CONFLICT") {
        await load();
        setError(
          "This Order changed. Review its current state before acting again."
        );
        showToast({
          tone: "warning",
          message: `Couldn't ${action}. This Order changed — review its current state before acting again.`,
          key,
          announce: false,
        });
      } else {
        if (requestError.status === 409) await load();
        setError(requestError.message || "The Order could not be updated.");
        showToast(
          mutationErrorToast(action, requestError, { key, announce: false })
        );
      }
      return false;
    } finally {
      mutationPending.current = false;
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
  /* Fulfilment is open to both roles; money is not. This mirrors the server
     exactly -- PATCH /orders/:id/status now allows admin+staff, while
     /payment and /refund still do not -- so the UI never offers an action
     the API would refuse. Deny is retired for new Orders: Cancel replaces
     it, reachable from `placed` or `confirmed` -- before dispatch, where an
     Order is always unpaid. Once it is out for delivery the answer to "it
     didn't work out" is Delivery Failed, not Cancel. */
  const mayFulfil = isAdmin || user?.role === "staff";
  const mayCancel = mayFulfil && ["placed", "confirmed"].includes(order.status);
  const mayMarkDeliveryFailed =
    mayFulfil && order.status === "out_for_delivery";
  /* Internal inventory action, not a fulfilment step: it never appears until
     the courier has failed a delivery, and it disappears again the moment
     its own reload reports the stock already restocked -- so a second click
     is never possible, not even by racing the request twice. It does not
     touch order.status; the customer's Order stays Delivery Failed. */
  const mayReturnStock =
    mayFulfil &&
    order.status === "delivery_failed" &&
    order.inventoryStatus === "deducted";
  const mayMarkPaid =
    isAdmin &&
    order.paymentMethod === "cash_on_delivery" &&
    order.paymentStatus === "pending" &&
    order.status === "delivered";
  /* Mirrors refundOrder's own guard exactly, so the action never appears where
     the server would refuse it. The payment-method clause is what keeps Whish
     out: refunding Whish means asking Whish to return the money, which has no
     provider integration yet. `denied` stays in this list for a historical
     Order that reached it before Deny was retired -- Cancel is not
     refundable, because a cancelled Order was never paid. */
  const mayRefund =
    isAdmin &&
    order.paymentMethod === "cash_on_delivery" &&
    order.paymentStatus === "paid" &&
    ["delivered", "denied"].includes(order.status);
  const hasActions = Boolean(
    (mayFulfil && next) ||
    mayCancel ||
    mayMarkDeliveryFailed ||
    mayReturnStock ||
    mayMarkPaid ||
    mayRefund
  );

  return (
    <section className="panel admin-order-detail" aria-labelledby="order-title">
      <div className="section-heading admin-order-heading">
        <div>
          <div className="admin-order-heading-row">
            <button
              type="button"
              className="admin-back-link"
              onClick={() => navigate("/admin/orders")}
            >
              <AdminIcon name="chevron" className="admin-back-link-icon" />
              Back to Orders
            </button>
            {/* The tracking id is carried in the accessible name rather than
                the visible text. It has to be there: the summary card below
                is also headed "Order", and two headings answering to the
                same name is a real navigation problem for anyone moving by
                heading. The visible word is still the start of that name,
                and the id itself is right underneath as a real, selectable
                chip. */}
            <h2 id="order-title" aria-label={`Order ${order.trackingId}`}>
              Order{" "}
              {order.displayOrderNumber
                ? formatDisplayOrderNumber(order.displayOrderNumber)
                : ""}
            </h2>
          </div>
          {/* #{displayOrderNumber} above is the normal human-facing
              reference now; trackingId stays visible once, explicitly
              labeled, since support/lookup genuinely needs it -- not as a
              second competing "order name". */}
          <p className="admin-order-tracking-id">
            Tracking ID:{" "}
            <span className="admin-id-chip">{order.trackingId}</span>
          </p>
          <p className="admin-order-placed">
            Placed{" "}
            <time dateTime={order.placedAt}>
              {formatLocalDateTime(order.placedAt)}
            </time>
          </p>
          <div className="admin-order-heading-badges">
            <OrderStatusBadge value={order.status} />
            <OrderStatusBadge kind="payment" value={order.paymentStatus} />
          </div>
        </div>
        {hasActions ? (
          <div className="button-row admin-order-actions">
            {mayFulfil && next ? (
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  next[0] !== "confirmed"
                    ? setConfirmProgress(next[0])
                    : mutate(
                        (version) =>
                          ordersApi.updateOrderStatus(id, {
                            expectedVersion: version,
                            status: next[0],
                          }),
                        `Order is now ${orderStatusLabel(next[0])}.`,
                        `move this Order to ${orderStatusLabel(next[0])}`
                      )
                }
              >
                {pending ? next[2] : next[1]}
              </button>
            ) : null}
            {mayMarkDeliveryFailed ? (
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() => setConfirmDeliveryFailed(true)}
              >
                Delivery Failed
              </button>
            ) : null}
            {mayReturnStock ? (
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() => setConfirmReturnStock(true)}
              >
                Confirm Returned Stock
              </button>
            ) : null}
            {mayMarkPaid ? (
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() => setConfirmProgress("paid")}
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
            {/* Quiet danger rather than a solid red block: Cancel Order sits
                in a row with Confirm/Mark Out for delivery/Refund, and a
                filled red slab there reads as the page's primary action
                when it is the last resort. The shared class carries the
                same danger tokens the chips and badges already use. */}
            {mayCancel ? (
              <button
                type="button"
                className="danger button-danger-quiet"
                disabled={pending}
                onClick={() => setConfirmCancel(true)}
              >
                Cancel Order
              </button>
            ) : null}
          </div>
        ) : null}
        {mayReturnStock ? (
          <p className="block-muted admin-order-internal-note">
            Internal: confirms the stock physically came back. It does not
            change the Order status shown to the customer.
          </p>
        ) : null}
        {!hasActions && !isAdmin ? (
          /* Staff are no longer blanket read-only -- they drive fulfilment
             on the route above -- so this only ever appears once there is
             genuinely nothing left to do (e.g. a terminal Order), and its
             wording no longer claims Admins alone manage status. */
          <p className="admin-order-readonly">
            No further action is available for this Order. Admins manage payment
            and refunds.
          </p>
        ) : null}
      </div>
      {error ? (
        <p className="form-error" role="alert" tabIndex={-1} ref={errorRef}>
          {error}
        </p>
      ) : null}
      <div className="admin-order-summary-grid">
        <section
          className="admin-order-card"
          aria-labelledby="order-summary-title"
        >
          <h3 id="order-summary-title">Order</h3>
          <dl>
            <div>
              <dt>Status</dt>
              {/* The same badge the heading and the Orders list use, so one
                  status never wears two different colours on one screen. */}
              <dd>
                <OrderStatusBadge value={order.status} />
              </dd>
            </div>
            <div>
              <dt>Payment</dt>
              {/* Method is a fact, status is a state: only the state is
                  chipped, so the row reads "how" then "where it stands". */}
              <dd className="admin-order-payment-value">
                <span>{paymentMethodLabel(order.paymentMethod)}</span>
                <OrderStatusBadge kind="payment" value={order.paymentStatus} />
              </dd>
            </div>
            <div>
              <dt>Inventory</dt>
              <dd>
                <span
                  className={`admin-data-chip ${
                    INVENTORY_TONE[order.inventoryStatus] ?? "is-neutral"
                  }`}
                >
                  {inventoryStatusLabel(order.inventoryStatus)}
                </span>
              </dd>
            </div>
            <div className="admin-order-figure-row">
              <dt>Total</dt>
              <dd className="admin-order-figure">{money(order.totalCents)}</dd>
            </div>
          </dl>
        </section>
        <section
          className="admin-order-card"
          aria-labelledby="order-customer-title"
        >
          <h3 id="order-customer-title">Customer</h3>
          {/* Deliberately unchipped. The customer block is identity, not
              state -- a badge here would compete with the Order card's real
              statuses for no gain. Hierarchy carries it instead: the name
              leads, the contact details recede but stay readable. */}
          <p className="admin-order-identity admin-order-wrap">
            {order.customer.fullName}
          </p>
          <p className="admin-order-contact admin-order-wrap">
            {order.customer.email}
            <br />
            {order.customer.phone}
          </p>
        </section>
        <section
          className="admin-order-card"
          aria-labelledby="order-delivery-title"
        >
          <h3 id="order-delivery-title">Delivery</h3>
          <p className="admin-order-address admin-order-wrap">
            {order.customer.address}
            <br />
            <span className="admin-order-contact">{order.customer.area}</span>
          </p>
          <dl>
            <div>
              <dt>Area</dt>
              <dd>
                <span className="admin-data-chip is-neutral">
                  {deliveryAreaLabel(order.deliveryArea)}
                </span>
              </dd>
            </div>
            <div>
              <dt>Delivery fee</dt>
              {/* The same warning tone the console gives a fee everywhere
                  else: a cost added to the order, not revenue. */}
              <dd>
                <span className="admin-data-chip is-warning">
                  {money(order.deliveryFeeCents)}
                </span>
              </dd>
            </div>
          </dl>
          {order.customer.notes ? (
            <p className="admin-order-wrap">
              <strong>Notes:</strong> {order.customer.notes}
            </p>
          ) : null}
        </section>
      </div>
      <section
        className="admin-order-items"
        aria-labelledby="order-items-title"
      >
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
            <dd>
              <span className="admin-data-chip is-plum">
                {money(order.subtotalCents)}
              </span>
            </dd>
          </div>
          <div>
            <dt>Delivery</dt>
            <dd>
              <span className="admin-data-chip is-warning">
                {money(order.deliveryFeeCents)}
              </span>
            </dd>
          </div>
          <div className="total">
            <dt>Total</dt>
            {/* Tone follows the money: success only once it is actually
                paid, danger when it has been refunded back out, quiet plum
                while it is still owed. A refunded order must never render
                its total in the same green as revenue received. */}
            <dd>
              <span
                className={`admin-data-chip admin-order-total-chip ${totalTone(
                  order.paymentStatus
                )}`}
              >
                {money(order.totalCents)}
              </span>
            </dd>
          </div>
        </dl>
      </section>
      <section
        className="admin-order-history-panel"
        aria-labelledby="order-history-title"
      >
        <h3 id="order-history-title">History</h3>
        {history.length ? (
          <ol className="admin-order-history">
            {history.map((event) => {
              const entry = historyLabel(event);
              return (
                <li
                  key={event.id}
                  className={`admin-order-history-entry ${entry.tone}`}
                >
                  {/* Decorative: the tone repeats what the sentence beside it
                      already says, so it is hidden rather than announced as a
                      second, wordless copy of the same fact. */}
                  <span
                    className="admin-order-history-mark"
                    aria-hidden="true"
                  />
                  <div className="admin-order-history-body">
                    <p className="admin-order-history-event">
                      <strong>{entry.kind}</strong>:{" "}
                      {entry.from ? `${entry.from} → ` : ""}
                      {entry.to}
                    </p>
                    <time
                      className="admin-order-history-time"
                      dateTime={event.occurred_at}
                    >
                      {formatLocalDateTime(event.occurred_at)}
                    </time>
                    {event.reason ? (
                      <p className="admin-order-wrap admin-order-history-reason">
                        {event.reason}
                      </p>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="admin-order-history-empty">No history available.</p>
        )}
      </section>
      {confirmProgress ? (
        <ConfirmActionDialog
          title={
            confirmProgress === "paid"
              ? "Mark payment as paid?"
              : `Mark ${orderStatusLabel(confirmProgress)}?`
          }
          message={
            confirmProgress === "paid"
              ? "Only confirm once the Cash on Delivery payment has been received. This records payment and cannot be undone here."
              : confirmProgress === "delivered"
                ? "Only confirm once the customer has received the Order. This finalizes its inventory and cannot be undone. Payment is recorded separately."
                : "Only confirm once the Order has been dispatched. It can no longer be cancelled; an unsuccessful delivery must be marked Delivery Failed."
          }
          confirmLabel={
            pending
              ? "Updating…"
              : confirmProgress === "paid"
                ? "Mark Paid"
                : `Mark ${orderStatusLabel(confirmProgress)}`
          }
          pending={pending}
          onCancel={() => !pending && setConfirmProgress(null)}
          onConfirm={async () => {
            const payment = confirmProgress === "paid";
            await mutate(
              (version) =>
                (payment
                  ? ordersApi.updateOrderPayment
                  : ordersApi.updateOrderStatus)(id, {
                  expectedVersion: version,
                  status: confirmProgress,
                }),
              payment
                ? "Payment marked Paid."
                : `Order is now ${orderStatusLabel(confirmProgress)}.`,
              payment
                ? "mark this payment Paid"
                : `move this Order to ${orderStatusLabel(confirmProgress)}`
            );
            setConfirmProgress(null);
          }}
        />
      ) : null}
      {confirmCancel ? (
        <ConfirmActionDialog
          title="Cancel this Order?"
          message="Cancelling returns its stock to inventory. This cannot be undone."
          confirmLabel={pending ? "Cancelling…" : "Cancel Order"}
          danger
          pending={pending}
          reasonLabel="Reason (optional)"
          onCancel={() => !pending && setConfirmCancel(false)}
          onConfirm={async (reason) => {
            await mutate(
              (version) =>
                ordersApi.updateOrderStatus(id, {
                  expectedVersion: version,
                  status: "cancelled",
                  ...(reason ? { reason } : {}),
                }),
              "Order cancelled and stock returned.",
              "cancel this Order"
            );
            setConfirmCancel(false);
          }}
        />
      ) : null}

      {confirmDeliveryFailed ? (
        <ConfirmActionDialog
          title="Mark this delivery as failed?"
          message="The Order becomes terminal. Its stock stays out of inventory until Confirm Returned Stock is used once the items are physically back."
          confirmLabel={pending ? "Marking…" : "Delivery Failed"}
          danger
          pending={pending}
          reasonLabel="Reason (optional)"
          onCancel={() => !pending && setConfirmDeliveryFailed(false)}
          onConfirm={async (reason) => {
            await mutate(
              (version) =>
                ordersApi.updateOrderStatus(id, {
                  expectedVersion: version,
                  status: "delivery_failed",
                  ...(reason ? { reason } : {}),
                }),
              "Order marked Delivery failed.",
              "mark this delivery failed"
            );
            setConfirmDeliveryFailed(false);
          }}
        />
      ) : null}

      {/* Internal inventory action: it never touches order.status, so its
          own success message says only what actually changed. */}
      {confirmReturnStock ? (
        <ConfirmActionDialog
          title="Confirm Returned Stock?"
          message="Only confirm once the items have physically come back. This credits inventory and does not change the Order status shown to the customer."
          confirmLabel={pending ? "Confirming…" : "Confirm Returned Stock"}
          pending={pending}
          reasonLabel="Reason (optional)"
          onCancel={() => !pending && setConfirmReturnStock(false)}
          onConfirm={async (reason) => {
            await mutate(
              (version) =>
                ordersApi.confirmReturnedStock(id, {
                  expectedVersion: version,
                  ...(reason ? { reason } : {}),
                }),
              "Stock returned to inventory.",
              "confirm returned stock"
            );
            setConfirmReturnStock(false);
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
          message={`This refunds the full ${money(order.totalCents)} payment for ${order.trackingId}. Its fulfilment status stays ${orderStatusLabel(order.status)}; only the payment will show Refunded. This cannot be undone.`}
          confirmLabel={pending ? "Refunding…" : "Refund Order"}
          danger
          pending={pending}
          onCancel={() => !pending && setConfirmRefund(false)}
          onConfirm={async () => {
            /* Refund used to raise its own success toast on top of mutate's
               notice. It now goes through the same unified path as every
               other Order action, so there is exactly one toast and it is
               the one that waited for the reload. */
            await mutate(
              (version) =>
                ordersApi.refundOrder(id, { expectedVersion: version }),
              "Order refunded.",
              "refund this Order"
            );
            setConfirmRefund(false);
          }}
        />
      ) : null}
    </section>
  );
}
