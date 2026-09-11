import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import AdminIcon from "../components/AdminIcon.jsx";
import * as transactionsApi from "../services/adminTransactionsApi.js";
import { formatLocalDateTime } from "../utils/dateTime.js";
import { formatDisplayOrderNumber } from "../utils/orderDisplay.js";
import { centsStringToDollars } from "../utils/money.js";
import { paymentMethodLabel } from "../utils/orderLabels.js";

// Ledger money is bigint, returned as exact decimal strings. Formatting it
// without Number() keeps values above Number.MAX_SAFE_INTEGER exact instead of
// rendering blank.
const money = (value, currency) => `${currency} ${centsStringToDollars(value)}`;
const typeLabel = (value) =>
  value === "payment" ? "Payment" : value === "refund" ? "Refund" : value;
const sourceLabel = (value) =>
  value === "admin_cod_remittance"
    ? "Admin recorded COD payment"
    : "System financial event";

export default function AdminTransactionDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [transaction, setTransaction] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const request = useRef(0);
  const errorRef = useRef(null);

  const load = useCallback(async () => {
    const sequence = ++request.current;
    setLoading(true);
    try {
      const response = await transactionsApi.getTransaction(id);
      if (sequence !== request.current) return;
      setTransaction(response.transaction);
      setError("");
    } catch (requestError) {
      if (sequence === request.current)
        setError(requestError.message || "Transaction could not be loaded.");
      if (sequence === request.current)
        window.requestAnimationFrame(() => errorRef.current?.focus());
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

  if (loading && !transaction)
    return (
      <section className="panel" role="status">
        <p>Loading Transaction…</p>
      </section>
    );
  if (!transaction)
    return (
      <section className="panel">
        <p ref={errorRef} className="form-error" role="alert" tabIndex={-1}>
          {error || "Transaction not found."}
        </p>
        <button type="button" className="secondary" onClick={() => void load()}>
          Retry
        </button>
      </section>
    );

  return (
    <section
      className="panel admin-transaction-detail"
      aria-labelledby="transaction-title"
    >
      <div className="section-heading">
        <div>
          <button
            type="button"
            className="admin-back-link"
            onClick={() => navigate("/admin/transactions")}
          >
            <AdminIcon name="chevron" className="admin-back-link-icon" />
            Back to Transactions
          </button>
          <h2 id="transaction-title">
            {typeLabel(transaction.type)} Transaction
          </h2>
          <p>
            <time dateTime={transaction.occurredAt}>
              {formatLocalDateTime(transaction.occurredAt)}
            </time>
          </p>
        </div>
        <p className="admin-order-readonly admin-transaction-readonly">
          <span aria-hidden="true">🔒</span> Immutable financial record · Read
          only
        </p>
      </div>
      <div className="admin-transaction-summary-grid">
        <section>
          <h3>Amount received</h3>
          <strong>
            {money(transaction.amountCents, transaction.currency)}
          </strong>
        </section>
        <section>
          <h3>Breakdown</h3>
          <dl>
            <div>
              <dt>Products subtotal</dt>
              <dd>{money(transaction.subtotalCents, transaction.currency)}</dd>
            </div>
            <div>
              <dt>Delivery fee</dt>
              <dd>
                {money(transaction.deliveryFeeCents, transaction.currency)}
              </dd>
            </div>
          </dl>
        </section>
        <section>
          <h3>Context</h3>
          <dl>
            <div>
              <dt>Transaction type</dt>
              <dd>{typeLabel(transaction.type)}</dd>
            </div>
            <div>
              <dt>Payment method</dt>
              <dd>{paymentMethodLabel(transaction.paymentMethod)}</dd>
            </div>
            <div>
              <dt>Source</dt>
              <dd>{sourceLabel(transaction.source)}</dd>
            </div>
          </dl>
        </section>
      </div>
      <section
        className="admin-transaction-order-link"
        aria-labelledby="related-order-title"
      >
        <h3 id="related-order-title">Related Order</h3>
        <button
          type="button"
          className="admin-id-chip"
          onClick={() => navigate(`/admin/orders/${transaction.orderId}`)}
        >
          {transaction.displayOrderNumber
            ? formatDisplayOrderNumber(transaction.displayOrderNumber)
            : transaction.trackingId}
        </button>
      </section>
      {transaction.externalReference ? (
        <section aria-labelledby="provider-reference-title">
          <h3 id="provider-reference-title">Payment provider reference</h3>
          <p>{transaction.externalReference}</p>
        </section>
      ) : null}
    </section>
  );
}
