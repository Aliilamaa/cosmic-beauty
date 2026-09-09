import { useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useDialogBehaviour } from "../hooks/useDialogBehaviour.js";
import { useScrollLock } from "../hooks/useScrollLock.js";

/**
 * The shared centred Admin dialog shell: backdrop dismissal, Escape, a Tab
 * focus trap and focus restore, all via useDialogBehaviour. Every Admin
 * modal (Inventory, Users, Product Media/Options/Variants) mounts its own
 * content inside this rather than reimplementing the interaction.
 *
 * Passing `title` renders the shared header -- title text plus a close X --
 * so every Admin modal shares one compact, minimal visual language instead
 * of each screen hand-rolling its own heading and close control. `labelledBy`
 * remains for the rare modal whose header genuinely doesn't fit this shape.
 */
export default function AdminModal({
  title,
  labelledBy,
  describedBy,
  size = "default",
  busy = false,
  initialFocusRef,
  onClose,
  className = "",
  children,
}) {
  const dialog = useRef(null);
  const fallbackFocus = useRef(null);
  const generatedTitleId = useId();
  const titleId = title ? generatedTitleId : labelledBy;
  const { handleKeyDown, handleBackdropMouseDown } = useDialogBehaviour({
    containerRef: dialog,
    initialFocusRef: initialFocusRef ?? fallbackFocus,
    onClose,
    disabled: busy,
  });
  useScrollLock(true);

  return createPortal(
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={handleBackdropMouseDown}
    >
      <section
        ref={dialog}
        className={["dialog", size === "wide" ? "dialog-wide" : "", className]
          .filter(Boolean)
          .join(" ")}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        aria-busy={busy}
        onKeyDown={handleKeyDown}
      >
        {initialFocusRef ? null : (
          <span ref={fallbackFocus} tabIndex={-1} className="visually-hidden" />
        )}
        {title ? (
          <div className="dialog-header">
            <h2 id={titleId}>{title}</h2>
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
    </div>,
    document.body
  );
}
