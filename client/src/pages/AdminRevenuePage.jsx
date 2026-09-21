import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import AdminIcon from "../components/AdminIcon.jsx";
import BackToOverviewLink from "../components/BackToOverviewLink.jsx";
import { useRealtime } from "../hooks/useRealtime.js";
import { PASSIVE_REQUEST } from "../services/api.js";
import * as revenueApi from "../services/adminRevenueApi.js";
import { formatLocalDateTime } from "../utils/dateTime.js";
import { formatDisplayOrderNumber } from "../utils/orderDisplay.js";
import { centsStringToDollars } from "../utils/money.js";
import { paymentMethodLabel } from "../utils/orderLabels.js";

const LIMIT = 10;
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

/* isPositive gated whether each bar segment rendered at all. The ring has no
   such need: a zero share is a zero-length arc, which draws nothing without
   a conditional. */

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

// Presentation only: maps an existing payment method onto one of the log's
// event indicators. It reads the same values the label helper already
// understands and invents no event type of its own -- anything the Revenue
// rules admit that is not one of these falls back to a neutral marker rather
// than being mislabelled.
const METHOD_TONES = Object.freeze({
  cash_on_delivery: "is-cod",
  whish: "is-whish",
});
const methodTone = (value) => METHOD_TONES[value] ?? "is-other";

/**
 * Revenue composition as a ring.
 *
 * Hand-drawn SVG: two arcs on a shared circle, sized by stroke-dasharray, so
 * there is no charting dependency to add. The arcs are laid out largest-first
 * from twelve o'clock, and the track showing through is the part of what was
 * received that neither segment accounts for.
 *
 * The reveal animates stroke-dashoffset once on mount and holds with
 * `forwards`. Under prefers-reduced-motion the shared rule in base.css
 * collapses the duration and keeps the final frame, so the ring simply
 * appears drawn -- no separate code path, and nothing to get out of step.
 */
const DONUT_RADIUS = 54;
const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS;

// A response carrying no refunded total describes a month with nothing
// reversed, which is the ordinary case: it must read as zero rather than
// suppress the composition.
const refundedCents = (summary) => summary.refundCents ?? "0";

// A composition can only be drawn when the amount received is genuinely the
// whole that its parts divide. Net Revenue below zero, or a reversal larger
// than the month's own payments, means the refund reverses a payment received
// in some earlier month: the parts no longer come out of this whole. The ring
// is then withheld rather than clamped to fit, because a clamped ring would
// read as a valid, complete composition when it is not one. Every figure is
// still stated exactly in the legend and the entries below it.
function canDrawComposition(summary) {
  const received = toCents(summary.amountReceivedCents);
  const revenue = toCents(summary.revenueCents);
  const refunded = toCents(refundedCents(summary));
  if (received === null || revenue === null || refunded === null) return false;
  return received > 0n && revenue >= 0n && refunded <= received;
}

function RevenueDonut({ revenueShare, deliveryShare, refundShare, total }) {
  const arc = (percent) => (Math.max(0, percent) / 100) * DONUT_CIRCUMFERENCE;
  const revenueArc = arc(revenueShare);
  const deliveryArc = arc(deliveryShare);
  const refundArc = arc(refundShare);
  return (
    <div className="admin-donut" aria-hidden="true">
      <svg viewBox="0 0 128 128">
        <circle
          className="admin-donut-track"
          cx="64"
          cy="64"
          r={DONUT_RADIUS}
        />
        <circle
          className="admin-donut-revenue"
          cx="64"
          cy="64"
          r={DONUT_RADIUS}
          data-animate=""
          style={{
            strokeDasharray: `${revenueArc} ${DONUT_CIRCUMFERENCE}`,
            "--donut-start": DONUT_CIRCUMFERENCE,
            "--donut-end": 0,
          }}
        />
        <circle
          className="admin-donut-delivery"
          cx="64"
          cy="64"
          r={DONUT_RADIUS}
          data-animate=""
          style={{
            strokeDasharray: `${deliveryArc} ${DONUT_CIRCUMFERENCE}`,
            strokeDashoffset: -revenueArc,
            "--donut-start": DONUT_CIRCUMFERENCE,
            "--donut-end": -revenueArc,
          }}
        />
        {/* Only drawn when something was actually reversed, so an ordinary
            month renders exactly the two arcs it always did. */}
        {refundArc > 0 ? (
          <circle
            className="admin-donut-refund"
            cx="64"
            cy="64"
            r={DONUT_RADIUS}
            data-animate=""
            style={{
              strokeDasharray: `${refundArc} ${DONUT_CIRCUMFERENCE}`,
              strokeDashoffset: -(revenueArc + deliveryArc),
              "--donut-start": DONUT_CIRCUMFERENCE,
              "--donut-end": -(revenueArc + deliveryArc),
            }}
          />
        ) : null}
      </svg>
      <div className="admin-donut-centre">
        <span className="admin-donut-label">Received</span>
        <span className="admin-donut-total">{total}</span>
      </div>
    </div>
  );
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
  const [backgroundRevision, setBackgroundRevision] = useState(0);
  const lastInteractiveRequest = useRef(null);
  const sequence = useRef(0);
  const errorRef = useRef(null);
  const resultsRef = useRef(null);
  const focusResultsAfterRequest = useRef(false);
  const { subscribe } = useRealtime();

  // Admin-only event -- Staff never receive it.
  useEffect(
    () =>
      subscribe("revenue.updated", () =>
        setBackgroundRevision((count) => count + 1)
      ),
    [subscribe]
  );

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

    const interactiveKey = JSON.stringify([requestedMonth, page, retry]);
    const passive = lastInteractiveRequest.current === interactiveKey;
    lastInteractiveRequest.current = interactiveKey;
    revenueApi
      .getMonthlyRevenue(
        {
          month: requestedMonth || undefined,
          page,
          limit: LIMIT,
        },
        passive ? PASSIVE_REQUEST : undefined
      )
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
  }, [requestedMonth, page, retry, backgroundRevision]);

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
      className="panel admin-revenue-page admin-revenue-board admin-wide"
      aria-labelledby="revenue-title"
    >
      <BackToOverviewLink />

      {/* The shared hero primitive introduced by Categories and reused by
          Brands: pale-plum badge, bold title, muted subtitle, one control
          on the right. The right-hand slot carries the month selector
          instead of a primary action, because choosing a period is the only
          thing an Admin does to this screen. */}
      <section className="category-hero revenue-hero">
        <span className="category-hero-badge" aria-hidden="true">
          <AdminIcon name="revenue" />
        </span>
        <div className="category-hero-text">
          <h2 id="revenue-title">Revenue</h2>
          <p>
            Monthly business Revenue derived from recorded payments. Revenue
            excludes Cash on Delivery delivery fees.
          </p>
        </div>
        <div className="revenue-hero-control">
          <div className="admin-revenue-months admin-revenue-months-compact">
            <button
              type="button"
              className="admin-revenue-month-step"
              aria-label="Previous month"
              disabled={!canStepBack}
              onClick={() => stepTo(-1)}
            >
              <AdminIcon
                name="chevron"
                className="admin-revenue-chevron-left"
              />
            </button>
            <label
              htmlFor="revenue-month"
              className="admin-revenue-month-field"
            >
              <span className="visually-hidden">Month</span>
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
              className="admin-revenue-month-step"
              aria-label="Next month"
              disabled={!canStepForward}
              onClick={() => stepTo(1)}
            >
              <AdminIcon name="chevron" />
            </button>
          </div>
        </div>
      </section>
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
          {/* KPI row. Four equal cards, each a pale-plum icon tile beside a
              muted label, the figure, and the qualifier that explains it.
              There is deliberately no "up x% from last month" line: the
              Revenue API answers for exactly one month and carries no
              previous-period figure, so a delta could only be invented. */}
          <div className="admin-revenue-summary">
            <section
              className="admin-revenue-card admin-revenue-card-primary"
              aria-label="Revenue total"
            >
              <span className="admin-revenue-card-icon" aria-hidden="true">
                <AdminIcon name="revenue" />
              </span>
              <div className="admin-revenue-card-body">
                <h3 id="revenue-figure-title">Revenue</h3>
                <p className="admin-revenue-figure">
                  {money(summary.revenueCents, currency)}
                </p>
                <p className="admin-revenue-card-note">
                  Products subtotal. Delivery fees excluded.
                </p>
              </div>
            </section>
            <section
              className="admin-revenue-card is-received"
              aria-labelledby="revenue-received-title"
            >
              <span className="admin-revenue-card-icon" aria-hidden="true">
                <AdminIcon name="cash" />
              </span>
              <div className="admin-revenue-card-body">
                <h3 id="revenue-received-title">Gross amount received</h3>
                <p className="admin-revenue-figure">
                  {money(summary.amountReceivedCents, currency)}
                </p>
                <p className="admin-revenue-card-note">
                  Customer payments before refunds.
                </p>
              </div>
            </section>
            <section
              className="admin-revenue-card is-fee"
              aria-labelledby="revenue-delivery-title"
            >
              <span className="admin-revenue-card-icon" aria-hidden="true">
                <AdminIcon name="orders" />
              </span>
              <div className="admin-revenue-card-body">
                <h3 id="revenue-delivery-title">Delivery fees excluded</h3>
                <p className="admin-revenue-figure">
                  {money(summary.deliveryFeeCents, currency)}
                </p>
                <p className="admin-revenue-card-note">
                  Collected, but not counted as Revenue.
                </p>
              </div>
            </section>
            <section
              className="admin-revenue-card"
              aria-labelledby="revenue-count-title"
            >
              <span className="admin-revenue-card-icon" aria-hidden="true">
                <AdminIcon name="transactions" />
              </span>
              <div className="admin-revenue-card-body">
                <h3 id="revenue-count-title">Revenue-generating payments</h3>
                <p className="admin-revenue-figure">
                  {summary.transactionCount}
                </p>
                <p className="admin-revenue-card-note">
                  From {summary.orderCount} Orders.
                </p>
              </div>
            </section>
          </div>

          {/* Chart row: composition on the left, the method breakdown table
              on the right, equal height. */}
          <div className="revenue-row revenue-row-charts">
            <section className="revenue-panel admin-revenue-chart">
              <h3>Revenue composition</h3>
              {/* Purely visual: every figure below is real text, so exposing the
                ring too would make a screen reader read the same values twice.
                Identity never rests on colour -- each segment is named, valued
                and shown as a share underneath.

                Drawn against the true whole rather than normalised to 100%:
                revenue plus delivery fees plus anything refunded does not
                always account for everything received, and the unfilled arc is
                the honest way to show that rather than silently inflating the
                segments to close the circle. When the parts cannot come out of
                this whole at all -- net Revenue below zero, or a reversal of a
                payment received in an earlier month -- the ring is withheld
                entirely rather than clamped into looking complete. */}
              <div className="admin-revenue-composition">
                {canDrawComposition(summary) ? (
                  <RevenueDonut
                    revenueShare={
                      share(
                        summary.revenueCents,
                        summary.amountReceivedCents
                      ) ?? 0
                    }
                    deliveryShare={
                      share(
                        summary.deliveryFeeCents,
                        summary.amountReceivedCents
                      ) ?? 0
                    }
                    refundShare={
                      share(
                        refundedCents(summary),
                        summary.amountReceivedCents
                      ) ?? 0
                    }
                    total={money(summary.amountReceivedCents, summary.currency)}
                  />
                ) : (
                  <div className="admin-donut is-empty" aria-hidden="true">
                    <svg viewBox="0 0 128 128">
                      <circle
                        className="admin-donut-track"
                        cx="64"
                        cy="64"
                        r={DONUT_RADIUS}
                      />
                    </svg>
                    <div className="admin-donut-centre">
                      <span className="admin-donut-label">Received</span>
                      <span className="admin-donut-total">
                        {money(summary.amountReceivedCents, summary.currency)}
                      </span>
                    </div>
                  </div>
                )}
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
                      <span className="admin-revenue-amount admin-data-chip is-plum">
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
                      <span className="admin-revenue-amount admin-data-chip is-warning">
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
                  {/* Only present when something was actually reversed: an
                      untouched month shows the two segments it always did. */}
                  {toCents(refundedCents(summary)) > 0n ? (
                    <div>
                      <dt>
                        <span
                          className="admin-revenue-swatch is-refund"
                          aria-hidden="true"
                        />
                        Refunded
                      </dt>
                      <dd>
                        <span className="admin-revenue-amount admin-data-chip is-danger">
                          {money(refundedCents(summary), currency)}
                        </span>
                        <span className="admin-revenue-share">
                          {shareLabel(
                            refundedCents(summary),
                            summary.amountReceivedCents
                          )}
                        </span>
                      </dd>
                    </div>
                  ) : null}
                  <div className="admin-revenue-legend-total">
                    <dt>Gross amount received</dt>
                    <dd>
                      <span className="admin-revenue-amount admin-data-chip is-success">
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
            </section>

            <section className="revenue-panel">
              <div className="revenue-panel-head">
                <h3 id="revenue-breakdown-title">Payment method breakdown</h3>
              </div>
              <div
                className="table-wrap admin-revenue-breakdown-wrap admin-mobile-record-wrap"
                role="region"
                aria-labelledby="revenue-breakdown-title"
                tabIndex={0}
                aria-busy={loading}
              >
                {breakdown.length ? (
                  <table className="admin-revenue-breakdown-table admin-mobile-record-table">
                    <caption className="sr-only">
                      Revenue by payment method for {periodLabel}.
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Payment method</th>
                        <th scope="col" className="admin-revenue-money">
                          Revenue
                        </th>
                        <th scope="col" className="admin-revenue-money">
                          Amount received
                        </th>
                        <th scope="col" className="admin-revenue-money">
                          Delivery fees
                        </th>
                        <th scope="col" className="admin-revenue-money">
                          Payments
                        </th>
                        <th scope="col" className="admin-revenue-money">
                          Orders
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {breakdown.map((row) => (
                        <tr key={row.paymentMethod}>
                          <th
                            scope="row"
                            className="admin-mobile-record-primary"
                            data-label="Payment method"
                          >
                            <span
                              className={`revenue-method ${methodTone(
                                row.paymentMethod
                              )}`}
                            >
                              <span
                                className="revenue-method-dot"
                                aria-hidden="true"
                              />
                              {paymentMethodLabel(row.paymentMethod)}
                            </span>
                          </th>
                          <td
                            className="admin-revenue-money"
                            data-label="Revenue"
                          >
                            <strong className="admin-data-chip is-plum">
                              {money(row.revenueCents, currency)}
                            </strong>
                          </td>
                          <td
                            className="admin-revenue-money"
                            data-label="Amount received"
                          >
                            <span className="admin-data-chip is-success">
                              {money(row.amountReceivedCents, currency)}
                            </span>
                          </td>
                          <td
                            className="admin-revenue-money"
                            data-label="Delivery fees"
                          >
                            <span className="admin-data-chip is-warning">
                              {money(row.deliveryFeeCents, currency)}
                            </span>
                          </td>
                          <td
                            className="admin-revenue-money"
                            data-label="Payments"
                          >
                            {row.transactionCount}
                          </td>
                          <td
                            className="admin-revenue-money"
                            data-label="Orders"
                          >
                            {row.orderCount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p>No payments recorded for this month.</p>
                )}
              </div>
            </section>
          </div>

          {/* The Revenue log. Every row is one financial event that the
              Revenue rules admitted for this month, and each is marked with
              its own event indicator so the types stay distinguishable at a
              glance. The full ledger -- including the events Revenue
              deliberately excludes -- stays one click away. */}
          <section className="revenue-panel revenue-panel-log">
            <div className="revenue-panel-head">
              <h3 id="revenue-entries-title">Contributing payments</h3>
              <Link className="revenue-panel-link" to="/admin/transactions">
                View all Transactions
              </Link>
            </div>
            <div
              className="table-wrap admin-revenue-table-wrap admin-mobile-record-wrap"
              role="region"
              aria-labelledby="revenue-entries-title"
              tabIndex={0}
              aria-busy={loading}
            >
              {entries.length ? (
                <table className="admin-revenue-table admin-mobile-record-table">
                  <caption className="sr-only">
                    Payments and refunds affecting {periodLabel} Revenue, newest
                    first.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Order</th>
                      <th scope="col">Payment method</th>
                      <th scope="col" className="admin-revenue-money">
                        Amount received
                      </th>
                      <th scope="col" className="admin-revenue-money">
                        Delivery fee
                      </th>
                      <th scope="col" className="admin-revenue-money">
                        Revenue contribution
                      </th>
                      <th scope="col" className="admin-revenue-timestamp-col">
                        Timestamp
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((entry) => (
                      <tr
                        key={`${entry.orderId}-${entry.occurredAt}`}
                        className={
                          entry.type === "refund" ? "is-refund" : undefined
                        }
                      >
                        <td
                          className="admin-mobile-record-primary"
                          data-label="Order"
                        >
                          <Link
                            className="admin-id-chip"
                            to={`/admin/orders/${entry.orderId}`}
                          >
                            {entry.displayOrderNumber
                              ? formatDisplayOrderNumber(
                                  entry.displayOrderNumber
                                )
                              : entry.trackingId}
                          </Link>
                        </td>
                        <td
                          className="admin-mobile-record-primary"
                          data-label="Payment method"
                        >
                          <span
                            className={`revenue-method ${methodTone(
                              entry.paymentMethod
                            )}`}
                          >
                            <span
                              className="revenue-method-dot"
                              aria-hidden="true"
                            />
                            {paymentMethodLabel(entry.paymentMethod)}
                            {/* Named, not just coloured: a reversal has to be
                                readable as one without relying on the tint. */}
                            {entry.type === "refund" ? (
                              <span className="revenue-entry-type">Refund</span>
                            ) : null}
                          </span>
                        </td>
                        <td
                          className="admin-revenue-money"
                          data-label="Amount received"
                        >
                          <span
                            className={`admin-data-chip ${
                              entry.type === "refund"
                                ? "is-danger"
                                : "is-success"
                            }`}
                          >
                            {money(entry.amountReceivedCents, currency)}
                          </span>
                        </td>
                        <td
                          className="admin-revenue-money"
                          data-label="Delivery fee"
                        >
                          <span className="admin-data-chip is-warning">
                            {money(entry.deliveryFeeCents, currency)}
                          </span>
                        </td>
                        <td
                          className="admin-revenue-money admin-revenue-contribution admin-mobile-record-primary"
                          data-label="Revenue contribution"
                        >
                          <strong
                            className={`admin-data-chip ${
                              entry.type === "refund" ? "is-danger" : "is-plum"
                            }`}
                          >
                            {money(entry.revenueCents, currency)}
                          </strong>
                        </td>
                        <td
                          className="admin-mobile-record-primary admin-revenue-timestamp-col"
                          data-label="Timestamp"
                        >
                          <time dateTime={entry.occurredAt}>
                            {formatLocalDateTime(entry.occurredAt)}
                          </time>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p>No Revenue recorded for this month.</p>
              )}
            </div>
          </section>
        </>
      ) : null}

      {/* Deliberately outside the summary block: pagination is navigational
          chrome, not financial data, so the control an Admin just activated
          stays mounted across the request and keeps its focus. */}
      {totalPages > 1 ? (
        <nav
          className="pagination revenue-pagination"
          aria-label="Revenue pagination"
        >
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
