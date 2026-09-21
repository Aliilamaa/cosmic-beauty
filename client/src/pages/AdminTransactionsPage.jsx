import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useRealtime } from "../hooks/useRealtime.js";
import { PASSIVE_REQUEST } from "../services/api.js";
import * as transactionsApi from "../services/adminTransactionsApi.js";
import { formatLocalDateTime } from "../utils/dateTime.js";
import { formatDisplayOrderNumber } from "../utils/orderDisplay.js";
import { centsStringToDollars } from "../utils/money.js";
import { paymentMethodLabel } from "../utils/orderLabels.js";

const LIMIT = 10;
// Ledger money is bigint, returned as exact decimal strings. Formatting it
// without Number() keeps values above Number.MAX_SAFE_INTEGER exact instead of
// rendering blank.
const money = (value, currency = "USD") =>
  `${currency} ${centsStringToDollars(value)}`;
const typeLabel = (value) =>
  value === "payment" ? "Payment" : value === "refund" ? "Refund" : value;

function dateBoundary(value, endOfDay) {
  if (!value) return "";
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(
    year,
    month - 1,
    day,
    endOfDay ? 23 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 999 : 0
  );
  return date.toISOString();
}

export default function AdminTransactionsPage() {
  const navigate = useNavigate();
  const [transactions, setTransactions] = useState([]);
  const [filters, setFilters] = useState({
    q: "",
    type: "",
    paymentMethod: "",
    from: "",
    to: "",
  });
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [backgroundRevision, setBackgroundRevision] = useState(0);
  const lastInteractiveRequest = useRef(null);
  const sequence = useRef(0);
  const errorRef = useRef(null);
  const resultsRef = useRef(null);
  const focusResultsAfterRetry = useRef(false);
  const hasFilters = Object.values(filters).some(Boolean);
  const invalidDateRange = Boolean(
    filters.from && filters.to && filters.from > filters.to
  );
  const { subscribe } = useRealtime();

  // Admin-only event -- Staff never receive it, the server filters it, this
  // page just reacts when it happens to arrive.
  useEffect(
    () =>
      subscribe("transaction.created", () =>
        setBackgroundRevision((count) => count + 1)
      ),
    [subscribe]
  );

  useEffect(() => {
    const request = ++sequence.current;
    const previous = lastInteractiveRequest.current;
    if (
      !previous ||
      previous.filters !== filters ||
      previous.page !== page ||
      previous.retry !== retry
    )
      lastInteractiveRequest.current = { filters, page, retry, active: true };
    if (invalidDateRange) return undefined;
    const timer = setTimeout(() => {
      const passive = !lastInteractiveRequest.current.active;
      lastInteractiveRequest.current.active = false;
      setLoading(true);
      transactionsApi
        .listTransactions(
          {
            q: filters.q,
            type: filters.type,
            paymentMethod: filters.paymentMethod,
            from: dateBoundary(filters.from, false),
            to: dateBoundary(filters.to, true),
            page,
            limit: LIMIT,
          },
          passive ? PASSIVE_REQUEST : undefined
        )
        .then(
          (response) => {
            if (request !== sequence.current) return;
            setTransactions(response.transactions ?? []);
            setPagination(response.pagination ?? { total: 0 });
            setError("");
            if (focusResultsAfterRetry.current) {
              focusResultsAfterRetry.current = false;
              window.requestAnimationFrame(() => resultsRef.current?.focus());
            }
          },
          (requestError) => {
            if (request !== sequence.current) return;
            setError(
              requestError.message || "Transactions could not be loaded."
            );
            window.requestAnimationFrame(() => errorRef.current?.focus());
          }
        )
        .finally(() => {
          if (request === sequence.current) setLoading(false);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [filters, invalidDateRange, page, retry, backgroundRevision]);

  const total = pagination.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / LIMIT));
  const resultStart = total ? (page - 1) * LIMIT + 1 : 0;
  const resultEnd = Math.min(page * LIMIT, total);
  function filter(key, value) {
    setError("");
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(1);
  }

  function clearFilters() {
    setFilters({ q: "", type: "", paymentMethod: "", from: "", to: "" });
    setPage(1);
  }

  function retryLoad() {
    focusResultsAfterRetry.current = true;
    setRetry((value) => value + 1);
  }

  return (
    <section
      className="panel admin-transactions-page admin-wide"
      aria-labelledby="transactions-title"
    >
      <div className="section-heading">
        <div>
          <h2 id="transactions-title">Transactions</h2>
          <p>Read-only financial events recorded when money is received.</p>
        </div>
      </div>
      <fieldset className="catalog-filters admin-transaction-filters">
        <legend className="sr-only">Filter Transactions</legend>
        <label>
          Search Tracking ID
          <input
            type="search"
            value={filters.q}
            onChange={(event) => filter("q", event.target.value)}
          />
        </label>
        <label>
          Type
          <select
            value={filters.type}
            onChange={(event) => filter("type", event.target.value)}
          >
            <option value="">All types</option>
            <option value="payment">Payment</option>
            <option value="refund">Refund</option>
          </select>
        </label>
        <label>
          Payment method
          <select
            value={filters.paymentMethod}
            onChange={(event) => filter("paymentMethod", event.target.value)}
          >
            <option value="">All methods</option>
            <option value="cash_on_delivery">Cash on Delivery</option>
            <option value="whish">Whish Money</option>
          </select>
        </label>
        <label>
          From
          <input
            type="date"
            value={filters.from}
            max={filters.to || undefined}
            aria-invalid={invalidDateRange}
            aria-describedby={
              invalidDateRange ? "transaction-date-error" : undefined
            }
            onChange={(event) => filter("from", event.target.value)}
          />
        </label>
        <label>
          To
          <input
            type="date"
            value={filters.to}
            min={filters.from || undefined}
            aria-invalid={invalidDateRange}
            aria-describedby={
              invalidDateRange ? "transaction-date-error" : undefined
            }
            onChange={(event) => filter("to", event.target.value)}
          />
        </label>
        {hasFilters ? (
          <button
            type="button"
            className="secondary admin-transaction-clear"
            onClick={clearFilters}
          >
            Clear filters
          </button>
        ) : null}
      </fieldset>
      {invalidDateRange ? (
        <p id="transaction-date-error" className="form-error" role="alert">
          From date must be on or before To date.
        </p>
      ) : null}
      <div
        ref={resultsRef}
        className="status-region"
        role="status"
        aria-live="polite"
        tabIndex={-1}
      >
        {loading && !invalidDateRange ? <p>Loading Transactions…</p> : null}
        {!loading && !error && !invalidDateRange && total ? (
          <p>
            Showing {resultStart}–{resultEnd} of {total} Transactions.
          </p>
        ) : null}
      </div>
      {error ? (
        <div className="admin-order-error">
          <p ref={errorRef} className="form-error" role="alert" tabIndex={-1}>
            {error}
          </p>
          <button type="button" className="secondary" onClick={retryLoad}>
            Retry
          </button>
        </div>
      ) : null}
      <div
        className="table-wrap admin-transactions-table-wrap admin-mobile-record-wrap"
        role="region"
        aria-label="Transactions table"
        tabIndex={0}
        aria-busy={loading && !invalidDateRange}
      >
        {transactions.length ? (
          <table className="admin-transactions-table admin-mobile-record-table">
            <caption className="sr-only">
              Immutable Transactions, newest first.
            </caption>
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Type</th>
                <th scope="col">Payment method</th>
                <th scope="col" className="admin-transaction-money">
                  Products subtotal
                </th>
                <th scope="col" className="admin-transaction-money">
                  Delivery fee
                </th>
                <th scope="col" className="admin-transaction-money">
                  Amount received
                </th>
                <th scope="col">Timestamp</th>
              </tr>
            </thead>
            <tbody>
              {transactions.map((transaction) => {
                const isRefund = transaction.type === "refund";
                return (
                  <tr
                    key={transaction.id}
                    className={isRefund ? "is-refund" : undefined}
                  >
                    <td
                      className="admin-mobile-record-primary"
                      data-label="Order"
                    >
                      <button
                        type="button"
                        className="admin-id-chip"
                        onClick={() =>
                          navigate(`/admin/transactions/${transaction.id}`)
                        }
                      >
                        {transaction.displayOrderNumber
                          ? formatDisplayOrderNumber(
                              transaction.displayOrderNumber
                            )
                          : transaction.trackingId}
                      </button>
                    </td>
                    <td data-label="Type">
                      <span
                        className={`admin-data-chip ${
                          isRefund ? "is-danger" : "is-neutral"
                        }`}
                      >
                        {typeLabel(transaction.type)}
                      </span>
                    </td>
                    <td data-label="Payment method">
                      {paymentMethodLabel(transaction.paymentMethod)}
                    </td>
                    <td
                      className="admin-transaction-money"
                      data-label="Subtotal"
                    >
                      <span className="admin-data-chip is-plum">
                        {money(transaction.subtotalCents, transaction.currency)}
                      </span>
                    </td>
                    <td
                      className="admin-transaction-money"
                      data-label="Delivery"
                    >
                      <span className="admin-data-chip is-warning">
                        {money(
                          transaction.deliveryFeeCents,
                          transaction.currency
                        )}
                      </span>
                    </td>
                    <td
                      className="admin-transaction-money admin-transaction-amount admin-mobile-record-primary"
                      data-label="Amount received"
                    >
                      <strong
                        className={`admin-data-chip ${
                          isRefund ? "is-danger" : "is-success"
                        }`}
                      >
                        {money(transaction.amountCents, transaction.currency)}
                      </strong>
                    </td>
                    <td data-label="Timestamp">
                      <time dateTime={transaction.occurredAt}>
                        {formatLocalDateTime(transaction.occurredAt)}
                      </time>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : !loading && !error && !invalidDateRange ? (
          <p>
            {hasFilters
              ? "No Transactions match these filters."
              : "No Transactions recorded yet."}
          </p>
        ) : null}
      </div>
      {totalPages > 1 && !invalidDateRange ? (
        <nav className="pagination" aria-label="Transactions pagination">
          <button
            type="button"
            className="secondary"
            disabled={loading || page <= 1}
            onClick={() => setPage((value) => value - 1)}
          >
            Previous page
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
            Next page
          </button>
        </nav>
      ) : null}
    </section>
  );
}
