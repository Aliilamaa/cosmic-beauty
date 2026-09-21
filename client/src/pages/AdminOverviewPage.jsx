import { useEffect, useRef, useState } from "react";
import AdminIcon from "../components/AdminIcon.jsx";
import { Link } from "react-router-dom";
import OrderStatusBadge from "../components/OrderStatusBadge.jsx";
import ProductThumbnail from "../components/ProductThumbnail.jsx";
import { useAuth } from "../hooks/useAuth.js";
import { useRealtime } from "../hooks/useRealtime.js";
import { PASSIVE_REQUEST } from "../services/api.js";
import * as overviewApi from "../services/adminOverviewApi.js";
import { formatLocalDateTime } from "../utils/dateTime.js";
import { formatDisplayOrderNumber } from "../utils/orderDisplay.js";
import { centsStringToDollars } from "../utils/money.js";

// Money arrives as exact decimal strings and is formatted without Number().
const money = (value, currency = "USD") =>
  `${currency} ${centsStringToDollars(value)}`;
// Order totals come through the Orders projection, which already bounds them.
const orderMoney = (value) => `USD ${centsStringToDollars(value)}`;

/**
 * One dashboard statistic.
 *
 * A circular icon well, the figure at display size, and the whole card as
 * the link -- the reference reads at a glance because the number is the
 * loudest thing on it and the title is a quiet label above, which is the
 * reverse of how this card used to be weighted.
 */
function SummaryCard({
  title,
  value,
  detail,
  to,
  icon,
  tone = "",
  primary = false,
}) {
  const headingId = `overview-card-${title.replaceAll(" ", "-").toLowerCase()}`;
  /* A section with a real heading, not a link wrapping everything. Making
     the whole card an <a> did give a big target, but it cost the h3 and the
     region landmark -- the page lost its heading outline and a screen
     reader lost the named region for each figure. The link is restored as a
     stretched overlay instead: full-card target, semantics intact. */
  return (
    <section
      className={`admin-stat-card${primary ? " is-primary" : ""}${tone ? ` ${tone}` : ""}`}
      aria-labelledby={headingId}
    >
      <span className={`admin-stat-icon ${tone}`.trim()} aria-hidden="true">
        <AdminIcon name={icon} />
      </span>
      <span className="admin-stat-body">
        <h3 className="admin-stat-title" id={headingId}>
          {title}
        </h3>
        <span className="admin-stat-figure">{value}</span>
        {detail ? <span className="admin-stat-detail">{detail}</span> : null}
      </span>
      {to ? (
        <>
          <Link
            className="admin-stat-link"
            to={to}
            state={{ fromOverview: true }}
          >
            <span className="visually-hidden">View {title}</span>
          </Link>
          <AdminIcon name="chevron" className="admin-stat-chevron" />
        </>
      ) : null}
    </section>
  );
}

export default function AdminOverviewPage() {
  const { user } = useAuth();
  const { subscribe } = useRealtime();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshCount, setRefreshCount] = useState(0);
  const [backgroundRevision, setBackgroundRevision] = useState(0);
  const lastInteractiveRequest = useRef(null);
  const sequence = useRef(0);
  const errorRef = useRef(null);

  // Fires on both a manual refresh() and a WS-triggered refreshSilently();
  // only the former flips `loading` (before this effect even runs), so a
  // background refetch never shows the "Loading Overview…" status region.
  // The same latest-request guard the Revenue page uses, so an older
  // response can never overwrite a newer refresh either way.
  useEffect(() => {
    const request = ++sequence.current;
    const isCurrent = () => request === sequence.current;
    const passive = lastInteractiveRequest.current === refreshCount;
    lastInteractiveRequest.current = refreshCount;
    overviewApi
      .getOverview(passive ? PASSIVE_REQUEST : undefined)
      .then(
        (response) => {
          if (!isCurrent()) return;
          setData(response);
          setError("");
        },
        (requestError) => {
          if (!isCurrent()) return;
          setError(requestError.message || "The Overview could not be loaded.");
          window.requestAnimationFrame(() => {
            if (isCurrent()) errorRef.current?.focus();
          });
        }
      )
      .finally(() => {
        if (isCurrent()) setLoading(false);
      });
  }, [refreshCount, backgroundRevision]);

  function refresh() {
    setLoading(true);
    setError("");
    setRefreshCount((count) => count + 1);
  }

  // Same refetch as refresh(), minus the loading flag flip -- for a
  // WS-triggered background refresh, never a user action.
  function refreshSilently() {
    setBackgroundRevision((count) => count + 1);
  }

  // Any of these means some figure on this dashboard is now stale; the
  // event carries no data, so the response is always the same: refetch the
  // whole Overview. revenue.updated never arrives for Staff -- the server
  // filters it, this page does not need to.
  useEffect(() => {
    const unsubscribers = [
      subscribe("order.created", refreshSilently),
      subscribe("order.updated", refreshSilently),
      subscribe("revenue.updated", refreshSilently),
    ];
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  }, [subscribe]);

  const orders = data?.orders ?? null;
  const inventory = data?.inventory ?? null;
  const pendingCod = data?.pendingCod ?? null;
  const recentOrders = data?.recentOrders ?? null;
  // A section renders only when the server sent it. The client performs no
  // permission logic of its own.
  const revenue = data?.revenue;
  const unavailable = data?.unavailable ?? [];

  return (
    <div className="admin-overview">
      <div className="section-heading admin-overview-heading">
        <div>
          <h2 id="overview-title">
            Welcome, {user.name || user.username || "Admin"}
          </h2>
          <p>Operational summary for your store.</p>
        </div>
      </div>

      <div className="status-region" role="status" aria-live="polite">
        {loading ? <p>Loading Overview…</p> : null}
      </div>

      {error ? (
        <div className="admin-order-error">
          <p ref={errorRef} className="form-error" role="alert" tabIndex={-1}>
            {error}
          </p>
          <button type="button" className="secondary" onClick={refresh}>
            Retry
          </button>
        </div>
      ) : null}

      {unavailable.length && !error ? (
        <p className="admin-overview-partial" role="status">
          Some sections could not be loaded right now. Everything else is up to
          date.
        </p>
      ) : null}

      {data ? (
        <>
          <div className="admin-stat-row">
            {orders ? (
              <SummaryCard
                title="New Orders"
                value={orders.needsConfirmation}
                detail={`${orders.outForDelivery} out for delivery`}
                icon="orders"
                to="/admin/orders?status=placed"
              />
            ) : null}
            {orders ? (
              <SummaryCard
                title="Orders in Progress"
                value={orders.ordersInProgress}
                detail="Accepted, pending payment"
                icon="orders"
                to="/admin/orders?status=confirmed&paymentStatus=pending"
              />
            ) : null}
            {inventory ? (
              <SummaryCard
                title="Low stock"
                value={inventory.lowStockCount ?? 0}
                detail="Below their restock threshold"
                icon="alert"
                tone="is-warning"
                to="/admin/inventory?stockState=low_stock"
              />
            ) : null}
            {inventory ? (
              <SummaryCard
                title="Restock needed"
                value={inventory.outOfStockCount ?? 0}
                detail="Sold out products"
                icon="alert"
                tone="is-danger"
                to="/admin/inventory?stockState=sold_out"
              />
            ) : null}
            {revenue ? (
              <SummaryCard
                primary
                title="Revenue this month"
                value={money(revenue.revenueCents, revenue.currency)}
                detail={`${revenue.month} · delivery fees excluded`}
                icon="revenue"
                to="/admin/revenue"
              />
            ) : null}
          </div>

          <div className="admin-overview-columns">
            <section
              className="panel admin-overview-recent"
              aria-labelledby="overview-recent-title"
            >
              <div className="section-heading">
                <h3 id="overview-recent-title">Recent Orders</h3>
                <Link className="secondary" to="/admin/orders">
                  View all Orders
                </Link>
              </div>
              <div className="table-wrap" aria-busy={loading}>
                {recentOrders?.length ? (
                  <table className="admin-overview-table">
                    <caption className="sr-only">
                      The ten most recent Orders, newest first.
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Order</th>
                        <th scope="col">Customer</th>
                        <th scope="col">Placed</th>
                        <th scope="col">Total</th>
                        <th scope="col">Status</th>
                        <th scope="col">Payment</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentOrders.map((order) => (
                        <tr key={order.id}>
                          <td data-label="Order">
                            {/* The friendly number is the only order reference
                                shown here -- trackingId stays the underlying
                                id (used in Order Detail and public tracking)
                                but has no reason to appear in this summary. */}
                            <Link
                              className="admin-id-chip"
                              to={`/admin/orders/${order.id}`}
                            >
                              {order.displayOrderNumber
                                ? formatDisplayOrderNumber(
                                    order.displayOrderNumber
                                  )
                                : order.trackingId}
                            </Link>
                          </td>
                          <td data-label="Customer">{order.customerName}</td>
                          <td data-label="Placed">
                            <time dateTime={order.placedAt}>
                              {formatLocalDateTime(order.placedAt)}
                            </time>
                          </td>
                          <td
                            data-label="Total"
                            className="admin-overview-money"
                          >
                            {orderMoney(order.totalCents)}
                          </td>
                          <td data-label="Status">
                            <OrderStatusBadge value={order.status} />
                          </td>
                          <td data-label="Payment">
                            <OrderStatusBadge
                              kind="payment"
                              value={order.paymentStatus}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p>No Orders yet.</p>
                )}
              </div>
            </section>

            <div className="admin-overview-side">
              <section
                className="panel admin-overview-stock"
                aria-labelledby="overview-stock-title"
              >
                <div className="section-heading">
                  <h3 id="overview-stock-title">Inventory alerts</h3>
                  <Link className="secondary" to="/admin/inventory">
                    View all
                  </Link>
                </div>
                {inventory?.lowStock?.length ? (
                  <ul className="admin-overview-stock-list">
                    {inventory.lowStock.map((item) => (
                      <li key={item.sellableId}>
                        <span className="admin-overview-stock-thumb">
                          <ProductThumbnail
                            image={item.primaryImage}
                            productName={item.productName}
                            size="list"
                          />
                        </span>
                        <span className="admin-overview-stock-name">
                          <Link to={`/admin/products/${item.productId}`}>
                            {item.productName}
                          </Link>
                          <small>{item.sku}</small>
                        </span>
                        <span className="admin-overview-stock-count">
                          {item.availableQuantity} left
                        </span>
                        <small className="admin-overview-stock-meta">
                          {item.threshold === null
                            ? "Not set"
                            : `threshold ${item.threshold}`}
                        </small>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>Nothing is running low.</p>
                )}
              </section>

              {pendingCod ? (
                <SummaryCard
                  title="Pending COD payments"
                  value={pendingCod.orderCount}
                  detail={
                    pendingCod.amountCents
                      ? `${money(pendingCod.amountCents)} awaiting collection`
                      : "Delivered, awaiting Mark Paid"
                  }
                  icon="cash"
                  to="/admin/orders?status=delivered&paymentStatus=pending"
                />
              ) : null}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
