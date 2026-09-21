import { useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import AdminDrawer from "./AdminDrawer.jsx";
import AdminIcon from "./AdminIcon.jsx";
import { ToastContext } from "../hooks/useToast.js";
import { useRealtime } from "../hooks/useRealtime.js";
import { PASSIVE_REQUEST } from "../services/api.js";
import * as notificationsApi from "../services/adminNotificationsApi.js";
import { formatLocalDateTime } from "../utils/dateTime.js";

// The realtime event is the primary trigger; this interval is only the
// fallback for when the socket never connects (blocked, firewall, etc.), so
// it can be far longer than the old poll-only cadence.
const POLL_INTERVAL_MS = 300_000;
const LIMIT = 10;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Every notification type maps to one of the app's existing semantic tones
// (never a new colour) plus the icon that reads best for it. Only
// "new_order" is ever actually produced today; the rest are here so a
// future type just needs an entry, not a design decision.
const NOTIFICATION_TONES = Object.freeze({
  new_order: "action",
  low_stock: "danger",
  payment: "success",
});
const TONE_ICON = Object.freeze({
  action: "orders",
  danger: "alert",
  success: "cash",
  info: "bell",
});
function notificationTone(type) {
  return NOTIFICATION_TONES[type] ?? "info";
}
function notificationIcon(type) {
  return TONE_ICON[notificationTone(type)];
}

function notificationGroup(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "EARLIER";
  const startOfWeek = new Date();
  const day = startOfWeek.getDay();
  startOfWeek.setHours(0, 0, 0, 0);
  startOfWeek.setDate(startOfWeek.getDate() - (day === 0 ? 6 : day - 1));
  return date >= startOfWeek ? "THIS WEEK" : "EARLIER";
}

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
  const toast = useContext(ToastContext);
  const { subscribe } = useRealtime();
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(Boolean(userId));
  const [error, setError] = useState("");
  const [refreshCount, setRefreshCount] = useState({
    revision: 0,
    passive: true,
  });
  const [filter, setFilter] = useState("all");
  const [itemMenu, setItemMenu] = useState(null);
  const bellRef = useRef(null);
  const itemMenuRef = useRef(null);
  const itemMenuTriggerRefs = useRef(new Map());
  const sequence = useRef(0);
  const knownIdsRef = useRef(null);

  // The top bar mounts this with key={user.id}, so switching accounts creates
  // a brand new instance with empty state rather than resetting an existing
  // one. The previous account's notifications cannot render for the next
  // person even for a single frame, and there is no reset effect to get wrong.
  useEffect(() => {
    if (!userId) return undefined;
    const run = (passive = true) => {
      const request = ++sequence.current;
      notificationsApi
        .listNotifications(LIMIT, passive ? PASSIVE_REQUEST : undefined)
        .then(
          (result) => {
            // An older poll response must never overwrite newer state.
            if (request !== sequence.current) return;
            const nextNotifications = result.notifications ?? [];
            // A toast briefly announces a new arrival; the notification
            // itself still lives in the drawer until it is read or
            // dismissed. Skipped on the very first load, which would
            // otherwise toast every already-existing unread item at once.
            if (knownIdsRef.current) {
              for (const notification of nextNotifications) {
                if (
                  !notification.readAt &&
                  !knownIdsRef.current.has(notification.id)
                )
                  toast?.showToast?.({
                    tone: "info",
                    message: notification.title,
                  });
              }
            }
            knownIdsRef.current = new Set(
              nextNotifications.map((notification) => notification.id)
            );
            setNotifications(nextNotifications);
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
    run(refreshCount.passive);
    const timer = setInterval(run, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [userId, refreshCount, toast]);

  function refresh(passive = false) {
    setLoading(true);
    setError("");
    setRefreshCount((current) => ({
      revision: current.revision + 1,
      passive: passive === true,
    }));
  }

  // The realtime event carries no notification data of its own -- it is
  // purely "a notification changed, refetch" -- so this reuses the exact
  // refresh() as Retry, but explicitly marks its refetch passive. The existing
  // sequence guard and knownIdsRef toast-once-per-id logic in the poll
  // effect above are what actually prevent duplicate toasts.
  useEffect(() => {
    if (!userId) return undefined;
    const unsubscribeCreated = subscribe("notification.created", () =>
      refresh(true)
    );
    const unsubscribeUpdated = subscribe("notification.updated", () =>
      refresh(true)
    );
    return () => {
      unsubscribeCreated();
      unsubscribeUpdated();
    };
  }, [userId, subscribe]);

  useEffect(() => {
    if (!itemMenu) return undefined;
    function close(event) {
      if (event.type === "keydown" && event.key !== "Escape") return;
      if (
        event.type === "pointerdown" &&
        (itemMenuRef.current?.contains(event.target) ||
          itemMenuTriggerRefs.current.get(itemMenu.id)?.contains(event.target))
      )
        return;
      setItemMenu(null);
      if (event.type === "keydown")
        itemMenuTriggerRefs.current.get(itemMenu.id)?.focus();
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [itemMenu]);

  useEffect(() => {
    if (!open) return undefined;
    function closeDrawer(event) {
      if (event.type === "keydown" && event.key !== "Escape") return;
      if (
        event.type === "pointerdown" &&
        event.target.closest?.(".admin-notifications-drawer")
      )
        return;
      setOpen(false);
    }
    document.addEventListener("keydown", closeDrawer);
    document.addEventListener("pointerdown", closeDrawer);
    return () => {
      document.removeEventListener("keydown", closeDrawer);
      document.removeEventListener("pointerdown", closeDrawer);
    };
  }, [open]);

  function toggleItemMenu(event, notification) {
    if (itemMenu?.id === notification.id) {
      setItemMenu(null);
      return;
    }
    const bounds = event.currentTarget.getBoundingClientRect(),
      width = 180,
      estimatedHeight = 130,
      left = Math.max(
        8,
        Math.min(bounds.right - width, window.innerWidth - width - 8)
      ),
      top =
        bounds.bottom + estimatedHeight <= window.innerHeight - 8
          ? bounds.bottom + 4
          : Math.max(8, bounds.top - estimatedHeight - 4);
    setItemMenu({ id: notification.id, notification, left, top });
  }

  const badge = unreadCount > 99 ? "99+" : String(unreadCount);
  const visibleNotifications =
    filter === "unread"
      ? notifications.filter((notification) => !notification.readAt)
      : notifications;
  const notificationGroups = visibleNotifications.reduce((groups, item) => {
    const label = notificationGroup(item.createdAt);
    const group = groups.find((entry) => entry.label === label);
    if (group) group.items.push(item);
    else groups.push({ label, items: [item] });
    return groups;
  }, []);

  async function markRead(notification) {
    if (notification.readAt) return;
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
      // The next poll reconciles the true state.
    }
  }

  async function markUnread(notification) {
    if (!notification.readAt) return;
    setNotifications((current) =>
      current.map((item) =>
        item.id === notification.id ? { ...item, readAt: null } : item
      )
    );
    setUnreadCount((count) => count + 1);
    try {
      await notificationsApi.markNotificationUnread(notification.id);
    } catch {
      refresh();
    }
  }

  async function dismiss(notification) {
    const wasUnread = !notification.readAt;
    setNotifications((current) =>
      current.filter((item) => item.id !== notification.id)
    );
    if (wasUnread) setUnreadCount((count) => Math.max(0, count - 1));
    try {
      await notificationsApi.dismissNotification(notification.id);
    } catch {
      refresh();
    }
  }

  async function readOne(notification) {
    // Opening the panel marks nothing; a notification is read only when it is
    // acted on.
    await markRead(notification);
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
    <div className="admin-notifications">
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
        <AdminIcon name="bell" />
        {unreadCount > 0 ? (
          <span className="admin-notifications-badge" aria-hidden="true">
            {badge}
          </span>
        ) : null}
      </button>
      {open ? (
        <AdminDrawer
          labelledBy="admin-notifications-title"
          className="admin-notifications-drawer"
          onClose={() => setOpen(false)}
        >
          <header className="admin-notifications-header">
            <h2 id="admin-notifications-title">Notifications</h2>
            <div className="admin-notifications-header-actions">
              <button
                type="button"
                className="admin-notifications-settings"
                aria-label="Notification settings unavailable"
                title="Notification settings are not available yet"
                disabled
              >
                <AdminIcon name="settings" />
              </button>
              <button
                type="button"
                className="dialog-close"
                aria-label="Close"
                onClick={() => setOpen(false)}
              >
                &times;
              </button>
            </div>
          </header>
          <div className="admin-notifications-toolbar">
            <div
              className="admin-notifications-tabs"
              aria-label="Notification filters"
            >
              <button
                type="button"
                aria-pressed={filter === "all"}
                className={filter === "all" ? "is-active" : ""}
                onClick={() => setFilter("all")}
              >
                All
              </button>
              <button
                type="button"
                aria-pressed={filter === "unread"}
                className={filter === "unread" ? "is-active" : ""}
                onClick={() => setFilter("unread")}
              >
                Unread
              </button>
              {unreadCount > 0 ? (
                <button
                  type="button"
                  className="admin-notifications-mark-all"
                  aria-label="Mark all as read"
                  onClick={readAll}
                >
                  Mark all read
                </button>
              ) : null}
            </div>
          </div>
          <div className="admin-notifications-scroll">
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
            {!loading && !error && !visibleNotifications.length ? (
              <p className="admin-notifications-empty">
                {filter === "unread"
                  ? "You have no unread notifications."
                  : "You have no notifications yet."}
              </p>
            ) : null}
            {notificationGroups.map((group) => {
              const groupId = `notification-group-${group.label
                .toLowerCase()
                .replaceAll(" ", "-")}`;
              return (
                <section
                  key={group.label}
                  className="admin-notifications-group"
                  aria-labelledby={groupId}
                >
                  <h3 id={groupId} className="admin-notifications-group-label">
                    {group.label}
                  </h3>
                  <ul className="admin-notifications-list">
                    {group.items.map((notification) => {
                      const tone = notificationTone(notification.type);
                      return (
                        <li
                          key={notification.id}
                          className={`admin-notification tone-${tone}${
                            notification.readAt ? "" : " is-unread"
                          }`}
                        >
                          <span
                            className="admin-notification-icon"
                            aria-hidden="true"
                          >
                            <AdminIcon
                              name={notificationIcon(notification.type)}
                            />
                            {notification.readAt ? null : (
                              <span className="admin-notification-unread-dot" />
                            )}
                          </span>
                          <button
                            type="button"
                            className="admin-notification-main"
                            onClick={() => readOne(notification)}
                          >
                            <span className="admin-notification-title">
                              {notification.title}
                            </span>
                            {notification.body ? (
                              <span
                                className={`admin-notification-body${
                                  notification.orderId
                                    ? " has-related-item"
                                    : ""
                                }`}
                              >
                                {notification.body}
                              </span>
                            ) : null}
                            <time
                              className="admin-notification-time"
                              dateTime={notification.createdAt}
                              title={formatLocalDateTime(
                                notification.createdAt
                              )}
                            >
                              {relativeTime(notification.createdAt)}
                            </time>
                            {notification.readAt ? null : (
                              <span className="visually-hidden">Unread</span>
                            )}
                          </button>
                          <button
                            ref={(element) => {
                              if (element)
                                itemMenuTriggerRefs.current.set(
                                  notification.id,
                                  element
                                );
                              else
                                itemMenuTriggerRefs.current.delete(
                                  notification.id
                                );
                            }}
                            type="button"
                            className="admin-menu-trigger admin-notification-menu-trigger"
                            aria-label={`Actions for ${notification.title}`}
                            aria-haspopup="menu"
                            aria-expanded={itemMenu?.id === notification.id}
                            onClick={(event) =>
                              toggleItemMenu(event, notification)
                            }
                          >
                            <AdminIcon name="more-vertical" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
          {/* Rendered inside the drawer (not as a page-level sibling) so it
              stays a real descendant of AdminDrawer's own focus trap --
              Tab inside this menu must not be able to escape the drawer. */}
          {itemMenu ? (
            <div
              ref={itemMenuRef}
              className="notification-actions-menu admin-menu"
              role="menu"
              aria-label={`Actions for ${itemMenu.notification.title}`}
              style={{ left: itemMenu.left, top: itemMenu.top }}
            >
              {itemMenu.notification.orderId ? (
                <button
                  role="menuitem"
                  onClick={() => {
                    const notification = itemMenu.notification;
                    setItemMenu(null);
                    setOpen(false);
                    navigate(`/admin/orders/${notification.orderId}`);
                  }}
                >
                  View related item
                </button>
              ) : null}
              {itemMenu.notification.readAt ? (
                <button
                  role="menuitem"
                  onClick={() => {
                    const notification = itemMenu.notification;
                    setItemMenu(null);
                    void markUnread(notification);
                  }}
                >
                  Mark as unread
                </button>
              ) : (
                <button
                  role="menuitem"
                  onClick={() => {
                    const notification = itemMenu.notification;
                    setItemMenu(null);
                    void markRead(notification);
                  }}
                >
                  Mark as read
                </button>
              )}
              <button
                role="menuitem"
                className="admin-menu-danger"
                onClick={() => {
                  const notification = itemMenu.notification;
                  setItemMenu(null);
                  void dismiss(notification);
                }}
              >
                Dismiss
              </button>
            </div>
          ) : null}
        </AdminDrawer>
      ) : null}
    </div>
  );
}
