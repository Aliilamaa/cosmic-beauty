import AdminIcon from "./AdminIcon.jsx";

/* The word a screen reader hears in place of the semantic colour. The icon
   itself is decorative -- tone must never be carried by hue alone. */
const TONE_LABEL = {
  success: "Success",
  error: "Error",
  warning: "Warning",
  info: "Info",
};

const TONE_ICON = {
  success: "check-circle",
  error: "x-circle",
  warning: "alert",
  info: "info-circle",
};

export default function ToastViewport({ toasts, onDismiss }) {
  if (!toasts.length) return null;
  return (
    <div
      className="admin-toast-viewport"
      role="region"
      aria-label="Notifications"
    >
      {toasts.map((toast) => (
        <div
          // Keying on the sequence as well as the id restarts the entrance
          // animation when a keyed toast is replaced in place, so a repeated
          // action still reads as fresh feedback rather than a silent swap.
          key={`${toast.id}:${toast.seq}`}
          className={[
            "admin-toast",
            `admin-toast-${toast.tone}`,
            toast.leaving ? "admin-toast-leaving" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          // The strip drains over exactly the toast's own dwell time, so it
          // is a real countdown rather than decoration. A pinned toast
          // (duration 0) gets no variable and the strip stays full.
          style={
            toast.duration > 0
              ? { "--toast-duration": `${toast.duration}ms` }
              : undefined
          }
          // announce:false keeps the card visible and dismissible but drops it
          // out of the live region, for outcomes an inline status already
          // speaks. role="presentation" would strip the region landmark's
          // children, so the element simply carries no live semantics.
          role={toast.announce === false ? undefined : "status"}
          aria-live={toast.announce === false ? undefined : "polite"}
        >
          <span className="admin-toast-icon" aria-hidden="true">
            <AdminIcon name={TONE_ICON[toast.tone]} />
          </span>
          <p className="admin-toast-message">
            <span className="visually-hidden">
              {TONE_LABEL[toast.tone]}:{" "}
            </span>
            {toast.message}
          </p>
          <button
            type="button"
            className="admin-toast-dismiss"
            aria-label={`Dismiss ${TONE_LABEL[toast.tone].toLowerCase()} notification`}
            onClick={() => onDismiss(toast.id)}
          >
            <span aria-hidden="true">&times;</span>
          </button>
          <span className="admin-toast-progress" aria-hidden="true" />
        </div>
      ))}
    </div>
  );
}
