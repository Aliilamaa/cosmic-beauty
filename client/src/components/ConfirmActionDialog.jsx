import { useEffect, useRef } from "react";
export default function ConfirmActionDialog({
  title,
  message,
  confirmLabel = "Confirm",
  danger = false,
  onConfirm,
  onCancel,
}) {
  const cancel = useRef(),
    dialog = useRef(),
    previousFocus = useRef(document.activeElement);
  useEffect(() => {
    const returnFocus = previousFocus.current;
    cancel.current?.focus();
    return () => returnFocus?.focus?.();
  }, []);
  function handleKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    }
    if (event.key === "Tab") {
      const controls = [...dialog.current.querySelectorAll("button")].filter(
        (control) => !control.disabled
      );
      const first = controls[0],
        last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }
  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={(e) => e.target === e.currentTarget && onCancel()}
    >
      <section
        ref={dialog}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        onKeyDown={handleKeyDown}
      >
        <h2 id="confirm-title">{title}</h2>
        <p>{message}</p>
        <div className="button-row">
          <button className={danger ? "danger" : ""} onClick={onConfirm}>
            {confirmLabel}
          </button>
          <button ref={cancel} className="secondary" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </section>
    </div>
  );
}
