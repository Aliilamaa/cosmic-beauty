import { useRef } from "react";
import AdminModal from "./AdminModal.jsx";

export default function ConfirmActionDialog({
  title,
  message,
  confirmLabel = "Confirm",
  danger = false,
  pending = false,
  onConfirm,
  onCancel,
}) {
  const cancel = useRef(null);
  return (
    <AdminModal
      labelledBy="confirm-title"
      busy={pending}
      initialFocusRef={cancel}
      onClose={onCancel}
    >
      <h2 id="confirm-title">{title}</h2>
      <p>{message}</p>
      <div className="button-row">
        <button
          type="button"
          className={danger ? "danger" : ""}
          disabled={pending}
          onClick={onConfirm}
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
