import { createContext, useContext } from "react";

export const ToastContext = createContext(null);

/**
 * showToast({ tone, message, duration, key, announce }) -> id
 *
 * tone      "success" | "error" | "warning" | "info" (default "info").
 * message   the one-sentence terminal outcome of a mutation.
 * duration  ms before auto-dismiss, or 0 to require manual dismissal.
 *           Omit it to get the tone default: success/info 5s, warning 7s,
 *           error 8s -- the tones that need reading get longer.
 * key       de-duplication handle, conventionally surface:entity:action
 *           (e.g. "product:123:save"). While a toast with this key is still
 *           on screen, showToast updates it in place and restarts its timer
 *           instead of stacking a duplicate.
 * announce  set false when an inline live region already speaks this exact
 *           outcome. The toast still renders and is still dismissible; it
 *           just does not say the same sentence to a screen reader twice.
 *
 * dismissToast(id) plays the exit state and then removes the toast.
 */
export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast must be used inside ToastProvider");
  return context;
}
