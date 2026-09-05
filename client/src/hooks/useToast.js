import { createContext, useContext } from "react";

export const ToastContext = createContext(null);

/**
 * showToast({ tone, message, duration }) -> id
 * tone: "success" | "error" | "warning" | "info" (default "info")
 * duration: ms before auto-dismiss, or 0 to require manual dismissal.
 * dismissToast(id) removes one before its timer fires.
 */
export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast must be used inside ToastProvider");
  return context;
}
