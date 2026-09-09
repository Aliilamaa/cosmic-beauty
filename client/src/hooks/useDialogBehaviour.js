import { useEffect, useRef } from "react";

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "a[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/**
 * Escape-to-close, backdrop dismissal, a Tab focus trap and focus restore --
 * the behaviour every centred Admin dialog and the Notifications drawer need.
 * Extracted from ConfirmActionDialog (the only place it existed before) so
 * every consumer shares one implementation instead of reimplementing it.
 */
export function useDialogBehaviour({
  containerRef,
  initialFocusRef,
  onClose,
  disabled = false,
}) {
  const previousFocus = useRef(document.activeElement);

  useEffect(() => {
    const returnFocus = previousFocus.current;
    initialFocusRef?.current?.focus();
    return () => returnFocus?.focus?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      /* React synthetic events bubble through the React tree, not the DOM
         tree -- so a sub-modal rendered as a JSX descendant of a drawer (its
         portal target is document.body, but its React parent is still the
         drawer) would otherwise also trigger the drawer's own onKeyDown for
         the same Escape press, closing both instead of just the topmost
         dialog. */
      event.stopPropagation();
      if (!disabled) onClose();
      return;
    }
    if (event.key === "Tab") {
      const controls = [
        ...containerRef.current.querySelectorAll(FOCUSABLE_SELECTOR),
      ];
      if (!controls.length) {
        event.preventDefault();
        return;
      }
      event.stopPropagation();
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

  function handleBackdropMouseDown(event) {
    if (event.target === event.currentTarget && !disabled) onClose();
  }

  return { handleKeyDown, handleBackdropMouseDown };
}
