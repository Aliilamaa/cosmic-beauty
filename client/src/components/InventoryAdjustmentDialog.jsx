import { useEffect, useRef, useState } from "react";
import AdminModal from "./AdminModal.jsx";
import { createRequestId } from "../utils/catalogForm.js";

const reasons = [
  ["new_stock_received", "New stock received"],
  ["damaged_item", "Damaged item"],
  ["lost_item", "Lost item"],
  ["inventory_correction", "Inventory correction"],
  ["other", "Other"],
];

function itemLabel(item) {
  return [item.productName, item.variantDescription, `SKU ${item.sku}`]
    .filter(Boolean)
    .join(", ");
}

export default function InventoryAdjustmentDialog({
  item,
  onSubmit,
  onCancel,
}) {
  const [requestId] = useState(() => createRequestId()),
    [quantityChange, setQuantityChange] = useState(""),
    [reason, setReason] = useState("new_stock_received"),
    [note, setNote] = useState(""),
    [error, setError] = useState(""),
    [errorField, setErrorField] = useState(null),
    [busy, setBusy] = useState(false),
    [frozenPayload, setFrozenPayload] = useState(null),
    [focusRevision, setFocusRevision] = useState(0),
    submitting = useRef(false),
    pendingFocus = useRef(null),
    quantityInput = useRef(null),
    reasonInput = useRef(null),
    noteInput = useRef(null),
    submitButton = useRef(null);

  const accessibleItemLabel = itemLabel(item),
    fieldsLocked = busy || Boolean(frozenPayload);

  function requestFocus(target) {
    pendingFocus.current = target;
    setFocusRevision((current) => current + 1);
  }

  // AdminModal focuses initialFocusRef (quantityInput) on mount, so this
  // dialog only needs to manage focus moves after that -- between its own
  // fields on validation errors and retries.
  useEffect(() => {
    if (busy || !pendingFocus.current) return;
    const target =
      pendingFocus.current === "quantity"
        ? quantityInput.current
        : pendingFocus.current === "reason"
          ? reasonInput.current
          : pendingFocus.current === "note"
            ? noteInput.current
            : submitButton.current;
    if (!target) return;
    target.focus();
    if (document.activeElement === target) pendingFocus.current = null;
  }, [busy, error, focusRevision, frozenPayload]);

  function validatePayload() {
    const parsedChange = Number(quantityChange);
    if (!Number.isInteger(parsedChange) || parsedChange === 0) {
      setError("Quantity change must be a non-zero integer.");
      setErrorField("quantity");
      requestFocus("quantity");
      return null;
    }
    if (reason === "new_stock_received" && parsedChange < 0) {
      setError("New Stock Received requires a positive quantity change.");
      setErrorField("quantity");
      requestFocus("quantity");
      return null;
    }
    if (["damaged_item", "lost_item"].includes(reason) && parsedChange > 0) {
      setError(
        `${reason === "damaged_item" ? "Damaged Item" : "Lost Item"} requires a negative quantity change.`
      );
      setErrorField("quantity");
      requestFocus("quantity");
      return null;
    }
    if (reason === "other" && !note.trim()) {
      setError("A note is required when the reason is Other.");
      setErrorField("note");
      requestFocus("note");
      return null;
    }
    return {
      requestId,
      quantityChange: parsedChange,
      reason,
      note: note.trim() || null,
      version: item.inventoryVersion,
    };
  }

  async function submit(event) {
    event.preventDefault();
    if (submitting.current) return;
    const payload = frozenPayload || validatePayload();
    if (!payload) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    setErrorField(null);
    try {
      await onSubmit(payload);
    } catch (requestError) {
      if (requestError.ambiguous) setFrozenPayload(payload);
      setError(requestError.message);
      setErrorField(null);
      submitting.current = false;
      setBusy(false);
      requestFocus("submit");
    }
  }

  return (
    <AdminModal
      title={`Adjust inventory: ${accessibleItemLabel}`}
      className="inventory-dialog"
      busy={busy}
      initialFocusRef={quantityInput}
      describedBy="inventory-adjustment-summary"
      onClose={onCancel}
    >
      {/* Context, not instructions: the two stock figures as a compact stat
          line. Reserved is not editable here, which the absence of a field
          for it already says. */}
      <p id="inventory-adjustment-summary" className="inventory-dialog-stats">
        <span>
          On hand <strong>{item.onHandQuantity}</strong>
        </span>
        <span>
          Reserved <strong>{item.reservedQuantity}</strong>
        </span>
      </p>
      {error ? (
        <p id="inventory-adjustment-error" className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <form noValidate onSubmit={submit}>
        <label>
          Signed quantity change
          <input
            ref={quantityInput}
            type="number"
            required
            placeholder="e.g. +5 or -2"
            disabled={fieldsLocked}
            aria-invalid={errorField === "quantity"}
            aria-describedby={
              errorField === "quantity"
                ? "inventory-adjustment-error"
                : undefined
            }
            value={quantityChange}
            onChange={(event) => setQuantityChange(event.target.value)}
          />
        </label>
        <label>
          Reason
          <select
            ref={reasonInput}
            disabled={fieldsLocked}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          >
            {reasons.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Note {reason === "other" ? "(required)" : "(optional)"}
          <textarea
            ref={noteInput}
            required={reason === "other"}
            maxLength="500"
            disabled={fieldsLocked}
            aria-invalid={errorField === "note"}
            aria-describedby={
              errorField === "note" ? "inventory-adjustment-error" : undefined
            }
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        <div className="button-row inventory-dialog-actions">
          <button ref={submitButton} type="submit" disabled={busy}>
            {busy
              ? frozenPayload
                ? "Retrying…"
                : "Applying…"
              : frozenPayload
                ? "Retry adjustment"
                : "Apply adjustment"}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
        </div>
      </form>
    </AdminModal>
  );
}
