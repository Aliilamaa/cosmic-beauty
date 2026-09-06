import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ToastViewport from "../components/ToastViewport.jsx";
import { ToastContext } from "../hooks/useToast.js";

/* Tone-specific dwell time. An error needs longer to read than a
   confirmation the user already expected, and a warning sits between the
   two. Callers may still pass an explicit duration; 0 pins the toast until
   it is dismissed by hand. */
const TONE_DURATION = {
  success: 5000,
  info: 5000,
  warning: 7000,
  error: 8000,
};
const VALID_TONES = new Set(["success", "error", "warning", "info"]);

/* How long the leaving state renders before the toast is unmounted. Must
   stay in step with the .admin-toast-leaving animation in primitives.css. */
export const EXIT_DURATION = 180;

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const nextId = useRef(0);
  // Mirror of the rendered list, read by showToast when resolving a key.
  // Reading a ref rather than closing over state keeps showToast referentially
  // stable, so the callers that list it in a useCallback dependency array do
  // not rebuild their handlers on every toast that appears.
  const toastsRef = useRef([]);
  // One map for both the dwell timer and the exit timer of a given toast, so
  // replacing or dismissing a toast can never leave a timer running against
  // an id that is already gone.
  const timers = useRef(new Map());

  const clearTimers = useCallback((id) => {
    const entry = timers.current.get(id);
    if (!entry) return;
    if (entry.dwell) clearTimeout(entry.dwell);
    if (entry.exit) clearTimeout(entry.exit);
    timers.current.delete(id);
  }, []);

  /* The ref is the source of truth and is advanced synchronously, then the
     state is set from it. Updating it inside a functional setState instead
     would leave it stale for a second showToast in the same tick -- and that
     is the common case, not a corner one: a catch block that raises a
     failure toast and then a truer partial-outcome toast under the same key
     runs both before React has processed either update. Reading a stale ref
     there would miss the replacement and stack two contradictory cards. */
  const setToastList = useCallback((updater) => {
    toastsRef.current = updater(toastsRef.current);
    setToasts(toastsRef.current);
  }, []);

  const remove = useCallback(
    (id) => {
      clearTimers(id);
      setToastList((current) => current.filter((toast) => toast.id !== id));
    },
    [clearTimers, setToastList]
  );

  // Public dismissal: play the exit state, then unmount. Guarded so a second
  // click on the X while the toast is already leaving is a no-op.
  const dismissToast = useCallback(
    (id) => {
      const entry = timers.current.get(id);
      if (entry?.exit) return;
      if (entry?.dwell) {
        clearTimeout(entry.dwell);
        entry.dwell = null;
      }
      setToastList((current) =>
        current.map((toast) =>
          toast.id === id ? { ...toast, leaving: true } : toast
        )
      );
      const exit = setTimeout(() => remove(id), EXIT_DURATION);
      timers.current.set(id, { ...(entry ?? {}), dwell: null, exit });
    },
    [remove, setToastList]
  );

  const scheduleDwell = useCallback(
    (id, duration) => {
      if (!(duration > 0)) return;
      const entry = timers.current.get(id) ?? {};
      if (entry.dwell) clearTimeout(entry.dwell);
      timers.current.set(id, {
        ...entry,
        dwell: setTimeout(() => dismissToast(id), duration),
      });
    },
    [dismissToast]
  );

  const showToast = useCallback(
    ({ tone = "info", message, duration, key, announce = true }) => {
      const resolvedTone = VALID_TONES.has(tone) ? tone : "info";
      const resolvedDuration =
        duration === undefined ? TONE_DURATION[resolvedTone] : duration;

      // Keyed replacement. Repeating an action -- a double-click on Save, a
      // retried upload -- updates the toast already on screen and restarts
      // its timer instead of stacking a second copy of the same sentence.
      // A toast already playing its exit animation is not a replacement
      // target: it is on its way out and its slot is about to be freed.
      if (key) {
        const existing = toastsRef.current.find(
          (toast) => toast.key === key && !toast.leaving
        );
        if (existing) {
          setToastList((current) =>
            current.map((toast) =>
              toast.id === existing.id
                ? {
                    ...toast,
                    tone: resolvedTone,
                    message,
                    announce,
                    duration: resolvedDuration,
                    // Bumping the sequence re-runs the entrance animation and
                    // gives the live region a changed subtree to announce, so
                    // a replacement that says something new is still read out.
                    seq: toast.seq + 1,
                  }
                : toast
            )
          );
          scheduleDwell(existing.id, resolvedDuration);
          return existing.id;
        }
      }

      const id = `toast-${++nextId.current}`;
      setToastList((current) => [
        ...current,
        {
          id,
          tone: resolvedTone,
          message,
          key: key ?? null,
          announce,
          duration: resolvedDuration,
          leaving: false,
          seq: 0,
        },
      ]);
      scheduleDwell(id, resolvedDuration);
      return id;
    },
    [scheduleDwell, setToastList]
  );

  // Nothing may outlive the provider.
  useEffect(() => {
    const map = timers.current;
    return () => {
      map.forEach((entry) => {
        if (entry.dwell) clearTimeout(entry.dwell);
        if (entry.exit) clearTimeout(entry.exit);
      });
      map.clear();
    };
  }, []);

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
