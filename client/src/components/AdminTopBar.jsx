import { useEffect, useRef, useState } from "react";
import AdminNotificationBell from "./AdminNotificationBell.jsx";
import { useAuth } from "../hooks/useAuth.js";

export default function AdminTopBar({ title, menuOpen, onMenu, onLogout }) {
  const { user } = useAuth();
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef(null);

  useEffect(() => {
    function closeUserMenu(event) {
      if (!userMenuRef.current?.contains(event.target)) setUserMenuOpen(false);
    }
    function closeUserMenuWithEscape(event) {
      if (event.key === "Escape") setUserMenuOpen(false);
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
        ☰
      </button>
      <h1>{title}</h1>
      <div className="topbar-actions">
        {/* Keyed on the account so a different user gets a fresh instance,
            never another person's notifications. */}
        <AdminNotificationBell key={user.id} userId={user.id} />
        <div className="user-menu" ref={userMenuRef}>
          <button
            type="button"
            className="user-menu-button"
            aria-haspopup="menu"
            aria-expanded={userMenuOpen}
            onClick={() => setUserMenuOpen((open) => !open)}
          >
            <span>{user.name}</span>
            <small>{user.role}</small>
          </button>
          {userMenuOpen ? (
            <div className="user-menu-popover" role="menu">
              <button type="button" role="menuitem" onClick={onLogout}>
                Logout
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
