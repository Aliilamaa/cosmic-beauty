import { useId, useRef } from "react";
import { useDialogBehaviour } from "../hooks/useDialogBehaviour.js";

/**
 * The shared right-side Admin drawer shell: same Escape/backdrop/focus-trap
 * behaviour as AdminModal (via useDialogBehaviour), a slide-in panel instead
 * of a centred one. Same `title` header + close X as AdminModal, so a
 * drawer and a modal read as the same system rather than two.
 */
export default function AdminDrawer({
  title,
  subtitle,
  labelledBy,
  busy = false,
  initialFocusRef,
  onClose,
  className = "",
  children,
}) {
  const drawer = useRef(null);
  const fallbackFocus = useRef(null);
  const generatedTitleId = useId();
  const titleId = title ? generatedTitleId : labelledBy;
  const { handleKeyDown, handleBackdropMouseDown } = useDialogBehaviour({
    containerRef: drawer,
    initialFocusRef: initialFocusRef ?? fallbackFocus,
    onClose,
    disabled: busy,
  });

  return (
    <div
      className="admin-drawer-backdrop"
      role="presentation"
      onMouseDown={handleBackdropMouseDown}
    >
      <section
        ref={drawer}
        className={["admin-drawer", className].filter(Boolean).join(" ")}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy}
        onKeyDown={handleKeyDown}
      >
        {initialFocusRef ? null : (
          <span ref={fallbackFocus} tabIndex={-1} className="visually-hidden" />
        )}
        {title ? (
          <div className="dialog-header">
            <div className="dialog-header-text">
              <h2 id={titleId}>{title}</h2>
              {subtitle ? (
                <p className="dialog-subtitle">{subtitle}</p>
              ) : null}
            </div>
            <button
              type="button"
              className="dialog-close"
              aria-label="Close"
              disabled={busy}
              onClick={onClose}
            >
              &times;
            </button>
          </div>
        ) : null}
        <div className="dialog-body">{children}</div>
      </section>
    </div>
  );
}
