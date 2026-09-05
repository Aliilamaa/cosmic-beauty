import { useRef } from "react";
import { useDialogBehaviour } from "../hooks/useDialogBehaviour.js";

/**
 * The shared right-side Admin drawer shell: same Escape/backdrop/focus-trap
 * behaviour as AdminModal (via useDialogBehaviour), a slide-in panel instead
 * of a centred one. Foundation only -- Notifications keeps its current
 * popover markup until it is rebuilt on top of this.
 */
export default function AdminDrawer({
  labelledBy,
  busy = false,
  initialFocusRef,
  onClose,
  className = "",
  children,
}) {
  const drawer = useRef(null);
  const fallbackFocus = useRef(null);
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
        aria-labelledby={labelledBy}
        aria-busy={busy}
        onKeyDown={handleKeyDown}
      >
        {initialFocusRef ? null : (
          <span ref={fallbackFocus} tabIndex={-1} className="visually-hidden" />
        )}
        {children}
      </section>
    </div>
  );
}
