import { useRef } from "react";
import { useDialogBehaviour } from "../hooks/useDialogBehaviour.js";

/**
 * The shared centred Admin dialog shell: backdrop dismissal, Escape, a Tab
 * focus trap and focus restore, all via useDialogBehaviour. Every Admin
 * modal (Inventory, Users, Product Media/Options/Variants) mounts its own
 * content inside this rather than reimplementing the interaction.
 */
export default function AdminModal({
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
  const { handleKeyDown, handleBackdropMouseDown } = useDialogBehaviour({
    containerRef: dialog,
    initialFocusRef: initialFocusRef ?? fallbackFocus,
    onClose,
    disabled: busy,
  });

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={handleBackdropMouseDown}
    >
      <section
        ref={dialog}
        className={[
          "dialog",
          size === "wide" ? "dialog-wide" : "",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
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
