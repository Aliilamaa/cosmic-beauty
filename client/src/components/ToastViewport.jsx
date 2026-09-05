const TONE_LABEL = {
  success: "Success",
  error: "Error",
  warning: "Warning",
  info: "Notice",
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
          key={toast.id}
          className={`admin-toast admin-toast-${toast.tone}`}
          role="status"
          aria-live="polite"
        >
          <span className="visually-hidden">{TONE_LABEL[toast.tone]}: </span>
          <p className="admin-toast-message">{toast.message}</p>
          <button
            type="button"
            className="admin-toast-dismiss"
            aria-label="Dismiss notification"
            onClick={() => onDismiss(toast.id)}
          >
            &times;
          </button>
        </div>
      ))}
    </div>
  );
}
