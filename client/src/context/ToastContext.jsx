import { useCallback, useMemo, useRef, useState } from "react";
import ToastViewport from "../components/ToastViewport.jsx";
import { ToastContext } from "../hooks/useToast.js";

const DEFAULT_DURATION = 5000;
const VALID_TONES = new Set(["success", "error", "warning", "info"]);

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const nextId = useRef(0);
  const timers = useRef(new Map());

  const dismissToast = useCallback((id) => {
    const timer = timers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const showToast = useCallback(
    ({ tone = "info", message, duration = DEFAULT_DURATION }) => {
      const id = `toast-${++nextId.current}`;
      const resolvedTone = VALID_TONES.has(tone) ? tone : "info";
      setToasts((current) => [
        ...current,
        { id, tone: resolvedTone, message },
      ]);
      if (duration > 0) {
        timers.current.set(
          id,
          setTimeout(() => dismissToast(id), duration)
        );
      }
      return id;
    },
    [dismissToast]
  );

  const value = useMemo(
    () => ({ showToast, dismissToast }),
    [showToast, dismissToast]
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </ToastContext.Provider>
  );
}
