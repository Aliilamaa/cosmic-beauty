import { useEffect, useRef, useState } from "react";
import AdminIcon from "./AdminIcon.jsx";
import AdminNotificationBell from "./AdminNotificationBell.jsx";
import { useAuth } from "../hooks/useAuth.js";

/** Up to two initials, so the avatar reads as a person rather than a blob. */
function initials(name = "") {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts[1]?.[0] ?? "")).toUpperCase();
}

export default function AdminTopBar({ title, menuOpen, onMenu, onLogout }) {
  const { user } = useAuth();
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef(null);
  const userMenuTriggerRef = useRef(null);

  useEffect(() => {
    function closeUserMenu(event) {
      if (!userMenuRef.current?.contains(event.target)) setUserMenuOpen(false);
    }
    function closeUserMenuWithEscape(event) {
      if (event.key !== "Escape") return;
      setUserMenuOpen((open) => {
        /* Escape should hand focus back to the control that opened the
           menu, the way the notification bell already does -- otherwise
           dismissing it drops a keyboard user at the top of the document. */
        if (open) userMenuTriggerRef.current?.focus();
        return false;
      });
    }
    document.addEventListener("pointerdown", closeUserMenu);
    document.addEventListener("keydown", closeUserMenuWithEscape);
    return () => {
      document.removeEventListener("pointerdown", closeUserMenu);
      document.removeEventListener("keydown", closeUserMenuWithEscape);
    };
  }, []);

  return (
    <header className="admin-topbar">
      <button
        type="button"
        className="menu-button"
        onClick={onMenu}
        aria-label="Open navigation"
        aria-controls="admin-navigation"
        aria-expanded={menuOpen}
      >
        <AdminIcon name="menu" />
      </button>
      <h1>
        <span className="admin-page-title">{title}</span>
      </h1>
      <div className="topbar-actions">
        {/* Keyed on the account so a different user gets a fresh instance,
            never another person's notifications. */}
        <AdminNotificationBell key={user.id} userId={user.id} />
        <div className="user-menu" ref={userMenuRef}>
          <button
            ref={userMenuTriggerRef}
            type="button"
            className="user-menu-button"
            aria-haspopup="menu"
            aria-expanded={userMenuOpen}
            onClick={() => setUserMenuOpen((open) => !open)}
          >
            <span className="admin-avatar" aria-hidden="true">
              {initials(user.name)}
            </span>
            <span className="user-menu-identity">
              <span>{user.name}</span>
              <small>{user.role}</small>
            </span>
            <AdminIcon name="chevron" className="user-menu-caret" />
          </button>
          {userMenuOpen ? (
            <div className="user-menu-popover admin-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                className="admin-menu-item"
                onClick={onLogout}
              >
                <AdminIcon name="logout" />
                Logout
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
