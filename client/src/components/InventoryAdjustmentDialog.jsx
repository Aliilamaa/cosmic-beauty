import { useEffect, useRef, useState } from "react";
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
    dialog = useRef(null),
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

  useEffect(() => {
    quantityInput.current?.focus();
  }, []);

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

  function handleKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      if (!busy) onCancel();
      return;
    }
    if (event.key === "Tab") {
      const controls = [
        ...dialog.current.querySelectorAll("input,select,textarea,button"),
      ].filter((control) => !control.disabled);
      const first = controls[0],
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
    <div
      className="dialog-backdrop inventory-dialog-backdrop"
      role="presentation"
    >
      <form
        ref={dialog}
        className="dialog inventory-dialog"
        noValidate
        role="dialog"
        aria-modal="true"
        aria-labelledby="inventory-adjustment-title"
        aria-describedby="inventory-adjustment-summary inventory-adjustment-help"
        aria-busy={busy}
        onSubmit={submit}
        onKeyDown={handleKeyDown}
      >
        <h2 id="inventory-adjustment-title">
          Adjust inventory: {accessibleItemLabel}
        </h2>
        <p id="inventory-adjustment-summary">
          On hand: {item.onHandQuantity}; reserved: {item.reservedQuantity}.
          Reserved quantity is read-only.
        </p>
        <p id="inventory-adjustment-help">
          Use a positive amount for received stock and a negative amount for
          damaged or lost stock. Examples: +5 received, -2 damaged.
        </p>
        {error ? (
          <p
            id="inventory-adjustment-error"
            className="form-error"
            role="alert"
          >
            {error}
          </p>
        ) : null}
        <label>
          Signed quantity change
          <input
            ref={quantityInput}
            type="number"
            required
            disabled={fieldsLocked}
            aria-invalid={errorField === "quantity"}
            aria-describedby={
              errorField === "quantity"
                ? "inventory-adjustment-help inventory-adjustment-error"
                : "inventory-adjustment-help"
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
    </div>
  );
}
