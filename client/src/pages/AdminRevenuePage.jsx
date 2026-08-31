import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import * as revenueApi from "../services/adminRevenueApi.js";
import { centsStringToDollars } from "../utils/money.js";
import { paymentMethodLabel } from "../utils/orderLabels.js";

const LIMIT = 25;
// The API validates 2020-2100, so the controls must never be able to ask for
// anything outside it.
const MIN_MONTH = "2020-01";
const MAX_MONTH = "2100-12";
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const supportedMonth = (value) =>
  typeof value === "string" &&
  MONTH_PATTERN.test(value) &&
  value >= MIN_MONTH &&
  value <= MAX_MONTH;

// A static lookup, never a Date: the client names a calendar month and does no
// date or timezone work of any kind. The Number call parses a month index, not
// money.
const monthLabel = (value) =>
  MONTH_PATTERN.test(value ?? "")
    ? `${MONTH_NAMES[Number(value.slice(5, 7)) - 1]} ${value.slice(0, 4)}`
    : "";

// Pure YYYY-MM arithmetic. No Date, no UTC, no offset: period membership is
// decided entirely by the server.
function stepMonth(month, delta) {
  const [year, index] = month.split("-").map(Number);
  const absolute = year * 12 + (index - 1) + delta;
  const nextYear = Math.floor(absolute / 12);
  const nextIndex = absolute - nextYear * 12 + 1;
  return `${String(nextYear).padStart(4, "0")}-${String(nextIndex).padStart(2, "0")}`;
}

// Money arrives as exact decimal-string cents and is formatted without ever
// passing through Number. Revenue is the one screen that groups thousands,
// because it is the only one showing aggregated monthly totals.
const money = (value, currency) =>
  `${currency || "USD"} ${centsStringToDollars(value, { group: true })}`;

function toCents(value) {
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

const isPositive = (value) => {
  const cents = toCents(value);
  return cents !== null && cents > 0n;
};

// The only client arithmetic in Revenue, and it is deliberately not money: an
// exact BigInt ratio scaled to basis points, whose bounded 0-10000 result is
// the single value converted to a Number for a CSS width. Every currency
// figure on this page still renders verbatim from the server string.
function share(partCents, wholeCents) {
  const part = toCents(partCents);
  const whole = toCents(wholeCents);
  if (part === null || whole === null || whole <= 0n || part < 0n) return null;
  return Number((part * 10000n) / whole) / 100;
}

// A label must never claim a real amount is nothing, or that a part is the
// whole. The exact cases are decided from the amounts themselves, because the
// ratio truncates to zero below 0.01% and so cannot tell a tiny share from an
// empty one.
function shareLabel(partCents, wholeCents) {
  const value = share(partCents, wholeCents);
  if (value === null) return "—";
  const part = toCents(partCents);
  const whole = toCents(wholeCents);
  if (part === 0n) return "0%";
  if (part === whole) return "100%";
  const rounded = Math.round(value);
  if (rounded === 0) return "<1%";
  if (rounded === 100) return ">99%";
  return `${rounded}%`;
}

export default function AdminRevenuePage() {
  // requestedMonth stays empty until an Admin explicitly picks a month. The
  // first load therefore sends no month, and the month the server resolves is
  // only ever displayed -- it never feeds back in to trigger a second request.
  const [requestedMonth, setRequestedMonth] = useState("");
  // Holds an in-progress value only while it is not yet a usable month, so
  // browsers without a native month picker can still be typed into.
  const [monthDraft, setMonthDraft] = useState(null);
  const [data, setData] = useState(null);
  // Pagination is navigational chrome rather than financial data, so it
  // survives a page change. That keeps the control the user activated mounted,
  // which is what preserves their focus.
  const [pagination, setPagination] = useState(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const sequence = useRef(0);
  const errorRef = useRef(null);
  const resultsRef = useRef(null);
  const focusResultsAfterRequest = useRef(false);

  // Every path that re-runs this effect (the handlers below) raises the loading
  // flag itself, so the effect body never sets state synchronously.
  useEffect(() => {
    const request = ++sequence.current;
    // Nothing below runs for a superseded request: not data, not the error,
    // not the loading flag, and not any focus move. A late success or a late
    // failure from an abandoned month or page cannot touch visible or
    // accessibility state.
    const isCurrent = () => request === sequence.current;
    const focusWhenCurrent = (target) =>
      window.requestAnimationFrame(() => {
        if (isCurrent()) target.current?.focus();
      });

    revenueApi
      .getMonthlyRevenue({
        month: requestedMonth || undefined,
        page,
        limit: LIMIT,
      })
      .then(
        (response) => {
          if (!isCurrent()) return;
          setData(response);
          setPagination(response.pagination ?? null);
          setError("");
          if (focusResultsAfterRequest.current) {
            focusResultsAfterRequest.current = false;
            focusWhenCurrent(resultsRef);
          }
        },
        (requestError) => {
          if (!isCurrent()) return;
          setError(requestError.message || "Revenue could not be loaded.");
          focusResultsAfterRequest.current = false;
          focusWhenCurrent(errorRef);
        }
      )
      .finally(() => {
        if (isCurrent()) setLoading(false);
      });
  }, [requestedMonth, page, retry]);

  const period = data?.period ?? null;
  const summary = data?.summary ?? null;
  const breakdown = data?.breakdown ?? [];
  const entries = data?.entries ?? [];
  const currency = summary?.currency || "USD";
  // The Admin's explicit choice, else the month the server resolved for us.
  const selectedMonth = requestedMonth || period?.month || "";
  const monthValue = monthDraft ?? selectedMonth;

  const total = pagination?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / LIMIT));
  const resultStart = total ? (page - 1) * LIMIT + 1 : 0;
  const resultEnd = Math.min(page * LIMIT, total);
  const canStepBack = Boolean(selectedMonth) && selectedMonth > MIN_MONTH;
  const canStepForward = Boolean(selectedMonth) && selectedMonth < MAX_MONTH;

  function selectMonth(value, focusResults = false) {
    if (!supportedMonth(value)) return;
    setMonthDraft(null);
    if (value === selectedMonth) return;
    // A new period must never be presented under the previous period's
    // figures, so the financial result and its pagination are both dropped
    // before the request starts.
    focusResultsAfterRequest.current = focusResults;
    setData(null);
    setPagination(null);
    setError("");
    setLoading(true);
    setPage(1);
    setRequestedMonth(value);
  }

  // Stepping onto a boundary month disables the button that was just
  // activated, so focus is deliberately handed to the results region instead
  // of being lost to the document.
  function stepTo(delta) {
    const next = stepMonth(selectedMonth, delta);
    const becomesDisabled = next === MIN_MONTH || next === MAX_MONTH;
    selectMonth(next, becomesDisabled);
  }

  function changeMonthInput(value) {
    // An incomplete or unsupported value is held locally and never requested.
    if (supportedMonth(value)) selectMonth(value);
    else setMonthDraft(value);
  }

  function goToPage(next) {
    if (next === page || next < 1 || next > totalPages) return;
    // Landing on the first or last page disables the activated control, so
    // focus moves to the results region rather than being dropped.
    focusResultsAfterRequest.current = next === 1 || next === totalPages;
    setData(null);
    setError("");
    setLoading(true);
    setPage(next);
  }

  function retryLoad() {
    // The same month and page are requested again, so anything still on screen
    // continues to belong to the selection it is shown under.
    focusResultsAfterRequest.current = true;
    setError("");
    setLoading(true);
    setRetry((value) => value + 1);
  }

  const periodLabel = monthLabel(period?.month) || monthLabel(selectedMonth);

  return (
    <section
      className="panel admin-revenue-page"
      aria-labelledby="revenue-title"
    >
      <div className="section-heading">
        <div>
          <h2 id="revenue-title">Revenue</h2>
          <p>
            Monthly business Revenue derived from recorded payments. Revenue
            excludes Cash on Delivery delivery fees.
          </p>
        </div>
        <Link className="secondary" to="/admin/transactions">
          View all Transactions
        </Link>
      </div>

      <div className="admin-revenue-months">
        <button
          type="button"
          className="secondary"
          disabled={!canStepBack}
          onClick={() => stepTo(-1)}
        >
          Previous month
        </button>
        <label htmlFor="revenue-month">
          Month
          <input
            id="revenue-month"
            type="month"
            min={MIN_MONTH}
            max={MAX_MONTH}
            value={monthValue}
            aria-describedby="revenue-month-help"
            onChange={(event) => changeMonthInput(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="secondary"
          disabled={!canStepForward}
          onClick={() => stepTo(1)}
        >
          Next month
        </button>
      </div>
      <p id="revenue-month-help" className="admin-revenue-period">
        Supported months: January 2020 to December 2100. Months follow Lebanon
        local time (Asia/Beirut).
      </p>

      <div
        ref={resultsRef}
        className="status-region"
        role="status"
        aria-live="polite"
        tabIndex={-1}
      >
        {loading ? <p>Loading Revenue…</p> : null}
        {!loading && !error && period ? (
          <p>
            {total
              ? `${periodLabel}: showing ${resultStart}–${resultEnd} of ${total} contributing payments.`
              : `${periodLabel}: no Revenue recorded.`}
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

      {summary ? (
        <>
          <div className="admin-revenue-summary">
            {/* Named explicitly rather than by its heading: the page section
                is already a landmark called "Revenue", and two landmarks
                sharing a name is ambiguous when navigating by region. */}
            <section
              className="admin-revenue-card admin-revenue-card-primary"
              aria-label="Revenue total"
            >
              <h3 id="revenue-figure-title">Revenue</h3>
              <p className="admin-revenue-figure">
                {money(summary.revenueCents, currency)}
              </p>
              <p>Products subtotal. Delivery fees excluded.</p>
            </section>
            <section
              className="admin-revenue-card"
              aria-labelledby="revenue-received-title"
            >
              <h3 id="revenue-received-title">Amount received</h3>
              <p className="admin-revenue-figure">
                {money(summary.amountReceivedCents, currency)}
              </p>
              <p>Total collected from customers.</p>
            </section>
            <section
              className="admin-revenue-card"
              aria-labelledby="revenue-delivery-title"
            >
              <h3 id="revenue-delivery-title">Delivery fees excluded</h3>
              <p className="admin-revenue-figure">
                {money(summary.deliveryFeeCents, currency)}
              </p>
              <p>Collected, but not counted as Revenue.</p>
            </section>
            <section
              className="admin-revenue-card"
              aria-labelledby="revenue-count-title"
            >
              <h3 id="revenue-count-title">Revenue-generating payments</h3>
              <p className="admin-revenue-figure">{summary.transactionCount}</p>
              <p>From {summary.orderCount} Orders.</p>
            </section>
          </div>

          <div className="admin-revenue-chart">
            <h3>Revenue composition</h3>
            {/* Purely visual: every figure below is real text, so exposing the
                bar too would make a screen reader read the same values twice.
                Identity never rests on colour -- each segment is named, valued
                and shown as a share underneath, and the fee segment carries a
                stripe as well as its own hue. */}
            <div className="admin-revenue-bar" aria-hidden="true">
              {isPositive(summary.revenueCents) ? (
                <div
                  className="admin-revenue-bar-segment is-revenue"
                  style={{
                    width: `${share(summary.revenueCents, summary.amountReceivedCents) ?? 0}%`,
                  }}
                />
              ) : null}
              {isPositive(summary.deliveryFeeCents) ? (
                <div
                  className="admin-revenue-bar-segment is-delivery"
                  style={{
                    width: `${share(summary.deliveryFeeCents, summary.amountReceivedCents) ?? 0}%`,
                  }}
                />
              ) : null}
            </div>
            <dl className="admin-revenue-legend">
              <div className="admin-revenue-legend-primary">
                <dt>
                  <span
                    className="admin-revenue-swatch is-revenue"
                    aria-hidden="true"
                  />
                  Revenue
                </dt>
                <dd>
                  <span className="admin-revenue-amount">
                    {money(summary.revenueCents, currency)}
                  </span>
                  <span className="admin-revenue-share">
                    {shareLabel(
                      summary.revenueCents,
                      summary.amountReceivedCents
                    )}
                  </span>
                </dd>
              </div>
              <div>
                <dt>
                  <span
                    className="admin-revenue-swatch is-delivery"
                    aria-hidden="true"
                  />
                  Delivery fees excluded
                </dt>
                <dd>
                  <span className="admin-revenue-amount">
                    {money(summary.deliveryFeeCents, currency)}
                  </span>
                  <span className="admin-revenue-share">
                    {shareLabel(
                      summary.deliveryFeeCents,
                      summary.amountReceivedCents
                    )}
                  </span>
                </dd>
              </div>
              <div className="admin-revenue-legend-total">
                <dt>Amount received</dt>
                <dd>
                  <span className="admin-revenue-amount">
                    {money(summary.amountReceivedCents, currency)}
                  </span>
                  <span className="admin-revenue-share">
                    {shareLabel(
                      summary.amountReceivedCents,
                      summary.amountReceivedCents
                    )}
                  </span>
                </dd>
              </div>
            </dl>
          </div>

          <h3 id="revenue-breakdown-title">Payment method breakdown</h3>
          <div
            className="table-wrap admin-revenue-breakdown-wrap"
            role="region"
            aria-labelledby="revenue-breakdown-title"
            tabIndex={0}
            aria-busy={loading}
          >
            {breakdown.length ? (
              <table className="admin-revenue-breakdown-table">
                <caption className="sr-only">
                  Revenue by payment method for {periodLabel}.
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Payment method</th>
                    <th scope="col">Revenue</th>
                    <th scope="col">Amount received</th>
                    <th scope="col">Delivery fees</th>
                    <th scope="col">Payments</th>
                    <th scope="col">Orders</th>
                  </tr>
                </thead>
                <tbody>
                  {breakdown.map((row) => (
                    <tr key={row.paymentMethod}>
                      <th scope="row">
                        {paymentMethodLabel(row.paymentMethod)}
                      </th>
                      <td className="admin-revenue-money">
                        <strong>{money(row.revenueCents, currency)}</strong>
                      </td>
                      <td className="admin-revenue-money">
                        {money(row.amountReceivedCents, currency)}
                      </td>
                      <td className="admin-revenue-money">
                        {money(row.deliveryFeeCents, currency)}
                      </td>
                      <td className="admin-revenue-money">
                        {row.transactionCount}
                      </td>
                      <td className="admin-revenue-money">{row.orderCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p>No payments recorded for this month.</p>
            )}
          </div>

          <h3 id="revenue-entries-title">Contributing payments</h3>
          <div
            className="table-wrap admin-revenue-table-wrap"
            role="region"
            aria-labelledby="revenue-entries-title"
            tabIndex={0}
            aria-busy={loading}
          >
            {entries.length ? (
              <table className="admin-revenue-table">
                <caption className="sr-only">
                  Payments contributing to {periodLabel} Revenue, newest first.
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Timestamp</th>
                    <th scope="col">Order</th>
                    <th scope="col">Payment method</th>
                    <th scope="col">Amount received</th>
                    <th scope="col">Delivery fee</th>
                    <th scope="col">Revenue contribution</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => (
                    <tr key={`${entry.orderId}-${entry.occurredAt}`}>
                      <td>
                        <time dateTime={entry.occurredAt}>
                          {new Date(entry.occurredAt).toLocaleString()}
                        </time>
                      </td>
                      <td>
                        <Link to={`/admin/orders/${entry.orderId}`}>
                          {entry.trackingId}
                        </Link>
                      </td>
                      <td>{paymentMethodLabel(entry.paymentMethod)}</td>
                      <td className="admin-revenue-money">
                        {money(entry.amountReceivedCents, currency)}
                      </td>
                      <td className="admin-revenue-money">
                        {money(entry.deliveryFeeCents, currency)}
                      </td>
                      <td className="admin-revenue-money admin-revenue-contribution">
                        <strong>{money(entry.revenueCents, currency)}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p>No Revenue recorded for this month.</p>
            )}
          </div>
        </>
      ) : null}

      {totalPages > 1 ? (
        <nav className="pagination" aria-label="Revenue pagination">
          <button
            type="button"
            className="secondary"
            disabled={page <= 1}
            onClick={() => goToPage(page - 1)}
          >
            Previous page
          </button>
          <span>
            Page {page} of {totalPages}
          </span>
          <button
            type="button"
            className="secondary"
            disabled={page >= totalPages}
            onClick={() => goToPage(page + 1)}
          >
            Next page
          </button>
        </nav>
      ) : null}
    </section>
  );
}
