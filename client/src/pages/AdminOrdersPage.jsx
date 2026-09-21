import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import BackToOverviewLink from "../components/BackToOverviewLink.jsx";
import OrderStatusBadge from "../components/OrderStatusBadge.jsx";
import { useRealtime } from "../hooks/useRealtime.js";
import { PASSIVE_REQUEST } from "../services/api.js";
import * as ordersApi from "../services/adminOrdersApi.js";
import { formatLocalDateTime } from "../utils/dateTime.js";
import { formatDisplayOrderNumber } from "../utils/orderDisplay.js";
import { centsToDollars } from "../utils/money.js";
import {
  ORDER_STATUS_VALUES,
  PAYMENT_STATUS_VALUES,
  orderStatusLabel,
  paymentMethodLabel,
  paymentStatusLabel,
} from "../utils/orderLabels.js";

const LIMIT = 10;
const money = (value) => `USD ${centsToDollars(value)}`;

export default function AdminOrdersPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [orders, setOrders] = useState([]);
  const [searchDraft, setSearchDraft] = useState("");
  const [filters, setFilters] = useState(() => {
    const status = searchParams.get("status");
    const paymentStatus = searchParams.get("paymentStatus");
    return {
      q: "",
      status: ORDER_STATUS_VALUES.includes(status) ? status : "",
      paymentStatus: PAYMENT_STATUS_VALUES.includes(paymentStatus)
        ? paymentStatus
        : "",
    };
  });
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [backgroundRevision, setBackgroundRevision] = useState(0);
  const lastInteractiveRequest = useRef(null);
  const sequence = useRef(0);
  // Set right before a WS-triggered retry and read (then cleared) at the
  // start of the fetch effect below, so that one refetch skips the loading
  // flash while every user-triggered one (filter, page, manual Retry) still
  // shows it.
  const silentRefresh = useRef(false);
  const { subscribe } = useRealtime();

  // A push signal only ever means "refetch" -- the socket carries no order
  // data of its own, so bumping the existing debounced-fetch trigger is the
  // whole integration.
  useEffect(() => {
    const unsubscribeCreated = subscribe("order.created", () => {
      silentRefresh.current = true;
      setBackgroundRevision((count) => count + 1);
    });
    const unsubscribeUpdated = subscribe("order.updated", () => {
      silentRefresh.current = true;
      setBackgroundRevision((count) => count + 1);
    });
    return () => {
      unsubscribeCreated();
      unsubscribeUpdated();
    };
  }, [subscribe]);

  // Consume the URL's status/paymentStatus once: they seed the initial
  // filters (from the Overview stat cards) but must not fight the filter
  // dropdowns the moment the admin changes them locally.
  useEffect(() => {
    if (!searchParams.has("status") && !searchParams.has("paymentStatus"))
      return;
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("status");
        next.delete("paymentStatus");
        return next;
      },
      // This is itself a navigation (a replace), which by default drops
      // location.state -- carrying it forward keeps fromOverview alive so
      // BackToOverviewLink still renders after the URL is cleaned up.
      { replace: true, state: location.state }
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const request = ++sequence.current;
    const silent = silentRefresh.current;
    silentRefresh.current = false;
    const previous = lastInteractiveRequest.current;
    if (
      !previous ||
      previous.filters !== filters ||
      previous.page !== page ||
      previous.retry !== retry
    )
      lastInteractiveRequest.current = { filters, page, retry, active: true };
    const timer = setTimeout(() => {
      // A queued push never turns a changed user selection/retry passive.
      const passive = !lastInteractiveRequest.current.active;
      lastInteractiveRequest.current.active = false;
      if (!silent) setLoading(true);
      ordersApi
        .listOrders(
          { ...filters, page, limit: LIMIT },
          passive ? PASSIVE_REQUEST : undefined
        )
        .then(
          (response) => {
            if (request !== sequence.current) return;
            setOrders(response.orders ?? []);
            setPagination(response.pagination ?? { total: 0 });
            setError("");
          },
          (requestError) => {
            if (request !== sequence.current) return;
            setError(requestError.message || "Orders could not be loaded.");
          }
        )
        .finally(() => {
          if (request === sequence.current) setLoading(false);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [filters, page, retry, backgroundRevision]);

  const total = pagination.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / LIMIT));
  const firstRow = total === 0 ? 0 : (page - 1) * LIMIT + 1;
  const lastRow = Math.min(page * LIMIT, total);
  const resultSummary = loading
    ? "Loading Orders…"
    : error || total === 0
      ? ""
      : `Showing ${firstRow}–${lastRow} of ${total} ${total === 1 ? "Order" : "Orders"}.`;

  function filter(key, value) {
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(1);
  }

  function applySearch(event) {
    event.preventDefault();
    const q = searchDraft.trim();
    setFilters((current) => (current.q === q ? current : { ...current, q }));
    setPage(1);
  }

  function clearSearch() {
    setSearchDraft("");
    setFilters((current) => (current.q ? { ...current, q: "" } : current));
    setPage(1);
  }

  return (
    <section
      className="panel admin-orders-page admin-wide"
      aria-labelledby="orders-title"
    >
      <BackToOverviewLink />
      <div className="section-heading">
        <div>
          <h2 id="orders-title">Orders</h2>
          <p>Review customer Orders and their fulfillment state.</p>
        </div>
      </div>
      <form
        className="catalog-filters admin-order-filters"
        role="search"
        onSubmit={applySearch}
      >
        <label>
          Search
          <input
            type="search"
            value={searchDraft}
            placeholder="Order number or phone"
            onChange={(event) => setSearchDraft(event.target.value)}
          />
        </label>
        <button type="submit" className="admin-order-search-button">
          Search
        </button>
        {searchDraft || filters.q ? (
          <button
            type="button"
            className="secondary admin-order-search-button"
            onClick={clearSearch}
          >
            Clear search
          </button>
        ) : null}
        <label>
          Order status
          <select
            value={filters.status}
            onChange={(event) => filter("status", event.target.value)}
          >
            <option value="">All statuses</option>
            {ORDER_STATUS_VALUES.filter(
              (status) => !["denied", "refunded"].includes(status)
            ).map((status) => (
              <option key={status} value={status}>
                {orderStatusLabel(status)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Payment status
          <select
            value={filters.paymentStatus}
            onChange={(event) => filter("paymentStatus", event.target.value)}
          >
            <option value="">All payments</option>
            {PAYMENT_STATUS_VALUES.map((status) => (
              <option key={status} value={status}>
                {paymentStatusLabel(status)}
              </option>
            ))}
          </select>
        </label>
      </form>
      <div className="status-region" role="status" aria-live="polite">
        {resultSummary ? <p>{resultSummary}</p> : null}
      </div>
      {error ? (
        <div className="admin-order-error">
          <p className="form-error" role="alert">
            {error}
          </p>
          <button
            type="button"
            className="secondary"
            onClick={() => setRetry((value) => value + 1)}
          >
            Retry
          </button>
        </div>
      ) : null}
      <div
        className="table-wrap admin-orders-table-wrap admin-mobile-record-wrap"
        aria-busy={loading}
      >
        {orders.length ? (
          <table className="admin-orders-table admin-mobile-record-table">
            <caption className="sr-only">Orders, newest first.</caption>
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Customer</th>
                <th scope="col">Total</th>
                <th scope="col">Payment</th>
                <th scope="col">Placed</th>
                <th scope="col">Order status</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => (
                <tr
                  key={order.id}
                  className="admin-order-row"
                  onClick={() => navigate(`/admin/orders/${order.id}`)}
                >
                  <td
                    className="admin-mobile-record-primary"
                    data-label="Order"
                  >
                    <button
                      type="button"
                      className="admin-order-tracking admin-id-chip"
                      onClick={(event) => {
                        event.stopPropagation();
                        navigate(`/admin/orders/${order.id}`);
                      }}
                    >
                      {order.displayOrderNumber
                        ? formatDisplayOrderNumber(order.displayOrderNumber)
                        : order.trackingId}
                    </button>
                  </td>
                  <td
                    className="admin-mobile-record-primary"
                    data-label="Customer"
                  >
                    <span className="admin-order-customer">
                      {order.customer.fullName}
                    </span>
                  </td>
                  <td data-label="Total">{money(order.totalCents)}</td>
                  <td className="admin-order-payment-cell" data-label="Payment">
                    <span className="admin-order-payment-method">
                      {paymentMethodLabel(order.paymentMethod)}
                    </span>
                    <OrderStatusBadge
                      kind="payment"
                      value={order.paymentStatus}
                    />
                  </td>
                  <td data-label="Placed">
                    <time dateTime={order.placedAt}>
                      {formatLocalDateTime(order.placedAt)}
                    </time>
                  </td>
                  <td className="admin-order-status-cell" data-label="Status">
                    <OrderStatusBadge value={order.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : !loading && !error ? (
          <p>No matching Orders.</p>
        ) : null}
      </div>
      <nav className="pagination" aria-label="Orders pagination">
        <button
          type="button"
          className="secondary"
          disabled={loading || page <= 1}
          onClick={() => setPage((value) => value - 1)}
        >
          Previous
        </button>
        <span>
          Page {page} of {totalPages}
        </span>
        <button
          type="button"
          className="secondary"
          disabled={loading || page >= totalPages}
          onClick={() => setPage((value) => value + 1)}
        >
          Next
        </button>
      </nav>
    </section>
  );
}
