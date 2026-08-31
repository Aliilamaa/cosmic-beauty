import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import OrderStatusBadge from "../components/OrderStatusBadge.jsx";
import * as ordersApi from "../services/adminOrdersApi.js";
import { centsToDollars } from "../utils/money.js";
import {
  ORDER_STATUS_VALUES,
  PAYMENT_STATUS_VALUES,
  orderStatusLabel,
  paymentMethodLabel,
  paymentStatusLabel,
} from "../utils/orderLabels.js";

const LIMIT = 25;
const money = (value) => `USD ${centsToDollars(value)}`;

export default function AdminOrdersPage() {
  const [orders, setOrders] = useState([]);
  const [filters, setFilters] = useState({
    q: "",
    status: "",
    paymentStatus: "",
  });
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const sequence = useRef(0);

  useEffect(() => {
    const request = ++sequence.current;
    const timer = setTimeout(() => {
      setLoading(true);
      ordersApi
        .listOrders({ ...filters, page, limit: LIMIT })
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
  }, [filters, page, retry]);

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

  return (
    <section className="panel admin-orders-page" aria-labelledby="orders-title">
      <div className="section-heading">
        <div>
          <h2 id="orders-title">Orders</h2>
          <p>Review customer Orders and their fulfillment state.</p>
        </div>
      </div>
      <div className="catalog-filters admin-order-filters">
        <label>
          Search
          <input
            type="search"
            value={filters.q}
            placeholder="Tracking ID, customer, email, or phone"
            onChange={(event) => filter("q", event.target.value)}
          />
        </label>
        <label>
          Order status
          <select
            value={filters.status}
            onChange={(event) => filter("status", event.target.value)}
          >
            <option value="">All statuses</option>
            {ORDER_STATUS_VALUES.map((status) => (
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
      </div>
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
      <div className="table-wrap admin-orders-table-wrap" aria-busy={loading}>
        {orders.length ? (
          <table className="admin-orders-table">
            <caption className="sr-only">
              Orders, newest first. Scroll horizontally to see every column.
            </caption>
            <thead>
              <tr>
                <th scope="col">Tracking ID</th>
                <th scope="col">Customer</th>
                <th scope="col">Placed</th>
                <th scope="col">Total</th>
                <th scope="col">Payment</th>
                <th scope="col">Order status</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => (
                <tr key={order.id}>
                  <td>
                    <Link
                      className="admin-order-tracking"
                      to={`/admin/orders/${order.id}`}
                    >
                      {order.trackingId}
                    </Link>
                  </td>
                  <td>
                    <span className="admin-order-customer">
                      {order.customer.fullName}
                    </span>
                  </td>
                  <td>
                    <time dateTime={order.placedAt}>
                      {new Date(order.placedAt).toLocaleString()}
                    </time>
                  </td>
                  <td>{money(order.totalCents)}</td>
                  <td>
                    {paymentMethodLabel(order.paymentMethod)}
                    <OrderStatusBadge
                      kind="payment"
                      value={order.paymentStatus}
                    />
                  </td>
                  <td>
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
