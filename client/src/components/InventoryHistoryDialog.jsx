import { useEffect, useRef } from "react";
import { formatLebanonDate } from "../utils/dateTime.js";

function itemLabel(item) {
  return [item.productName, item.variantDescription, `SKU ${item.sku}`]
    .filter(Boolean)
    .join(", ");
}

export default function InventoryHistoryDialog({
  item,
  history,
  nextCursor,
  loading,
  initialError,
  loadMoreError,
  announcement,
  focusRequest,
  onRetry,
  onLoadMore,
  onClose,
}) {
  const dialog = useRef(null),
    heading = useRef(null),
    retryButton = useRef(null),
    loadMoreButton = useRef(null),
    lastRow = useRef(null),
    handledFocusRevision = useRef(null),
    accessibleItemLabel = itemLabel(item);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  useEffect(() => {
    if (
      !focusRequest ||
      focusRequest.revision === handledFocusRevision.current ||
      loading
    )
      return;
    let target = heading.current;
    if (focusRequest.target === "retry") target = retryButton.current;
    if (focusRequest.target === "load-more") target = loadMoreButton.current;
    if (focusRequest.target === "last-row") target = lastRow.current;
    if (!target) return;
    target.focus();
    if (document.activeElement === target)
      handledFocusRevision.current = focusRequest.revision;
  }, [focusRequest, history, loading]);

  function handleKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === "Tab") {
      const controls = [...dialog.current.querySelectorAll("button")].filter(
          (control) => !control.disabled
        ),
        first = controls[0],
        last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  }

  return (
    <div
      className="dialog-backdrop inventory-dialog-backdrop"
      role="presentation"
    >
      <section
        ref={dialog}
        className="dialog dialog-wide inventory-dialog inventory-history-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="inventory-history-title"
        aria-describedby="inventory-history-description"
        onKeyDown={handleKeyDown}
      >
        <div className="section-heading">
          <h2 ref={heading} id="inventory-history-title" tabIndex="-1">
            Inventory history: {accessibleItemLabel}
          </h2>
          <button type="button" className="secondary" onClick={onClose}>
            Close
          </button>
        </div>
        <p id="inventory-history-description">
          Inventory movements are shown newest first. Timestamps use Lebanon
          time.
        </p>
        <div
          className="status-region"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          aria-label="Inventory history updates"
        >
          {announcement ? <p>{announcement}</p> : null}
        </div>
        {initialError ? (
          <p className="form-error" role="alert">
            {initialError}
          </p>
        ) : null}
        {initialError ? (
          <button
            ref={retryButton}
            type="button"
            className="secondary"
            aria-label={`Retry inventory history for ${accessibleItemLabel}`}
            onClick={onRetry}
          >
            Retry
          </button>
        ) : null}
        <div
          className="table-wrap inventory-history-table-wrap"
          role="region"
          aria-label={`Inventory history results for ${accessibleItemLabel}`}
          aria-busy={loading}
        >
          {history.length ? (
            <table className="inventory-history-table">
              <caption className="visually-hidden">
                Inventory movements, quantities, reasons, sources, and actors
              </caption>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Movement</th>
                  <th scope="col">On hand</th>
                  <th scope="col">Available</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Source</th>
                  <th scope="col">Actor</th>
                </tr>
              </thead>
              <tbody>
                {history.map((row, index) => (
                  <tr
                    key={row.id}
                    ref={index === history.length - 1 ? lastRow : undefined}
                    tabIndex={index === history.length - 1 ? -1 : undefined}
                  >
                    <td>{formatLebanonDate(row.occurredAt)}</td>
                    <td>
                      {row.quantityChange > 0 ? "+" : ""}
                      {row.quantityChange}
                    </td>
                    <td>
                      {row.quantityBefore} → {row.quantityAfter}
                    </td>
                    <td>
                      {row.availableBefore} → {row.availableAfter}
                    </td>
                    <td className="inventory-history-text">
                      {row.reason ? row.reason.replaceAll("_", " ") : "—"}
                      {row.note ? (
                        <small className="block-muted">{row.note}</small>
                      ) : null}
                    </td>
                    <td className="inventory-history-text">
                      {row.source.replaceAll("_", " ")}
                    </td>
                    <td className="inventory-history-text">
                      {row.actorName || "System"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {!loading && !initialError && history.length === 0 ? (
            <p>No inventory history is available.</p>
          ) : null}
        </div>
        {loadMoreError ? (
          <p className="form-error" role="alert">
            {loadMoreError}
          </p>
        ) : null}
        {nextCursor ? (
          <button
            ref={loadMoreButton}
            type="button"
            className="secondary"
            aria-label={`Load older inventory history for ${accessibleItemLabel}`}
            disabled={loading}
            onClick={onLoadMore}
          >
            {loading ? "Loading…" : "Load older history"}
          </button>
        ) : null}
      </section>
    </div>
  );
}
