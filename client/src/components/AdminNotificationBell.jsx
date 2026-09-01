import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import * as notificationsApi from "../services/adminNotificationsApi.js";

const POLL_INTERVAL_MS = 60_000;
const LIMIT = 10;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Formatted on the client from the server timestamp, so no request is needed
// merely to keep relative text current.
function relativeTime(value) {
  const elapsed = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(elapsed)) return "";
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} hr ago`;
  return `${Math.floor(elapsed / DAY)} d ago`;
}

export default function AdminNotificationBell({ userId }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(Boolean(userId));
  const [error, setError] = useState("");
  const [refreshCount, setRefreshCount] = useState(0);
  const panelRef = useRef(null);
  const bellRef = useRef(null);
  const sequence = useRef(0);

  // The top bar mounts this with key={user.id}, so switching accounts creates
  // a brand new instance with empty state rather than resetting an existing
  // one. The previous account's notifications cannot render for the next
  // person even for a single frame, and there is no reset effect to get wrong.
  useEffect(() => {
    if (!userId) return undefined;
    const run = () => {
      const request = ++sequence.current;
      notificationsApi
        .listNotifications(LIMIT)
        .then(
          (result) => {
            // An older poll response must never overwrite newer state.
            if (request !== sequence.current) return;
            setNotifications(result.notifications ?? []);
            setUnreadCount(result.unreadCount ?? 0);
            setError("");
          },
          (requestError) => {
            if (request !== sequence.current) return;
            setError(
              requestError.message || "Notifications could not be loaded."
            );
          }
        )
        .finally(() => {
          if (request === sequence.current) setLoading(false);
        });
    };
    run();
    const timer = setInterval(run, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [userId, refreshCount]);

  function refresh() {
    setLoading(true);
    setError("");
    setRefreshCount((count) => count + 1);
  }

  // Matches the neighbouring user menu: outside pointer or Escape closes.
  useEffect(() => {
    function closeOnOutside(event) {
      if (
        !panelRef.current?.contains(event.target) &&
        !bellRef.current?.contains(event.target)
      )
        setOpen(false);
    }
    function closeOnEscape(event) {
      if (event.key !== "Escape") return;
      setOpen((wasOpen) => {
        if (wasOpen) bellRef.current?.focus();
        return false;
      });
    }
    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);

  const badge = unreadCount > 99 ? "99+" : String(unreadCount);

  async function readOne(notification) {
    // Opening the panel marks nothing; a notification is read only when it is
    // acted on.
    if (!notification.readAt) {
      setNotifications((current) =>
        current.map((item) =>
          item.id === notification.id
            ? { ...item, readAt: new Date().toISOString() }
            : item
        )
      );
      setUnreadCount((count) => Math.max(0, count - 1));
      try {
        await notificationsApi.markNotificationRead(notification.id);
      } catch {
        // Navigation still matters more than the read flag; the next poll
        // reconciles the true state.
      }
    }
    if (notification.orderId) {
      setOpen(false);
      navigate(`/admin/orders/${notification.orderId}`);
    }
  }

  async function readAll() {
    setNotifications((current) =>
      current.map((item) =>
        item.readAt ? item : { ...item, readAt: new Date().toISOString() }
      )
    );
    setUnreadCount(0);
    try {
      await notificationsApi.markAllNotificationsRead();
    } catch {
      refresh();
    }
  }

  return (
    <div className="admin-notifications" ref={panelRef}>
      <button
        type="button"
        className="bell"
        ref={bellRef}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={
          unreadCount
            ? `Notifications, ${unreadCount} unread`
            : "Notifications, none unread"
        }
        onClick={() => setOpen((wasOpen) => !wasOpen)}
      >
        <span aria-hidden="true">♢</span>
        {unreadCount > 0 ? (
          <span className="admin-notifications-badge" aria-hidden="true">
            {badge}
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          className="admin-notifications-panel"
          role="dialog"
          aria-label="Notifications"
        >
          <div className="admin-notifications-header">
            <h2>Notifications</h2>
            {unreadCount > 0 ? (
              <button type="button" className="secondary" onClick={readAll}>
                Mark all as read
              </button>
            ) : null}
          </div>
          <div className="status-region" role="status" aria-live="polite">
            {loading ? <p>Loading notifications…</p> : null}
          </div>
          {error ? (
            <div className="admin-notifications-error">
              <p className="form-error" role="alert">
                {error}
              </p>
              <button type="button" className="secondary" onClick={refresh}>
                Retry
              </button>
            </div>
          ) : null}
          {!loading && !error && !notifications.length ? (
            <p className="admin-notifications-empty">
              You have no notifications yet.
            </p>
          ) : null}
          {notifications.length ? (
            <ul className="admin-notifications-list">
              {notifications.map((notification) => (
                <li
                  key={notification.id}
                  className={
                    notification.readAt
                      ? "admin-notification"
                      : "admin-notification is-unread"
                  }
                >
                  <button type="button" onClick={() => readOne(notification)}>
                    <span className="admin-notification-title">
                      {notification.title}
                      {notification.readAt ? null : (
                        // Unread is never conveyed by colour alone.
                        <span className="admin-notification-unread">
                          Unread
                        </span>
                      )}
                    </span>
                    {notification.body ? (
                      <span className="admin-notification-body">
                        {notification.body}
                      </span>
                    ) : null}
                    <time
                      className="admin-notification-time"
                      dateTime={notification.createdAt}
                    >
                      {relativeTime(notification.createdAt)}
                    </time>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
