import { useRef, useState } from "react";
import AdminModal from "./AdminModal.jsx";

/**
 * `reasonLabel` opts a caller into an optional free-text reason: when
 * supplied, a textarea renders under the message and its trimmed value (or
 * `null` if left blank) is passed to `onConfirm(reason)`. Every existing
 * caller that omits `reasonLabel` is unaffected -- `onConfirm` is still
 * called with no arguments, exactly as before.
 */
export default function ConfirmActionDialog({
  title,
  message,
  confirmLabel = "Confirm",
  danger = false,
  pending = false,
  reasonLabel = null,
  reasonMaxLength = 500,
  onConfirm,
  onCancel,
}) {
  const cancel = useRef(null);
  const [reason, setReason] = useState("");
  return (
    <AdminModal
      title={title}
      busy={pending}
      initialFocusRef={cancel}
      onClose={onCancel}
    >
      <p>{message}</p>
      {reasonLabel ? (
        <label className="field-label admin-confirm-reason">
          <span>{reasonLabel}</span>
          <textarea
            rows={3}
            maxLength={reasonMaxLength}
            disabled={pending}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
      ) : null}
      <div className="button-row">
        <button
          type="button"
          className={danger ? "danger" : ""}
          disabled={pending}
          onClick={() =>
            reasonLabel ? onConfirm(reason.trim() || null) : onConfirm()
          }
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          ref={cancel}
          className="secondary"
          disabled={pending}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </AdminModal>
  );
}
