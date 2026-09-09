import { useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useDialogBehaviour } from "../hooks/useDialogBehaviour.js";
import { useScrollLock } from "../hooks/useScrollLock.js";

/**
 * The shared right-side Admin drawer shell: same Escape/backdrop/focus-trap
 * behaviour as AdminModal (via useDialogBehaviour), a slide-in panel instead
 * of a centred one. Same `title` header + close X as AdminModal, so a
 * drawer and a modal read as the same system rather than two.
 *
 * Portalled to document.body (as AdminModal now is too) so a sub-modal
 * opened from inside a drawer's content is never at risk of being clipped
 * by an ancestor's overflow/transform -- both are always direct children of
 * body, and pure z-index (--z-drawer < --z-modal) does the stacking.
 *
 * `footer`, when supplied, renders outside `.dialog-body` so primary actions
 * stay reachable without scrolling the body -- the Notifications drawer
 * omits it and is unaffected.
 */
export default function AdminDrawer({
  title,
  subtitle,
  labelledBy,
  busy = false,
  initialFocusRef,
  onClose,
  className = "",
  headerActions,
  footer,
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
  useScrollLock(true);

  return createPortal(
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
        {headerActions ? (
          <div className="dialog-header-actions">{headerActions}</div>
        ) : null}
        <div className="dialog-body">{children}</div>
        {footer ? <div className="dialog-footer">{footer}</div> : null}
      </section>
    </div>,
    document.body
  );
}
