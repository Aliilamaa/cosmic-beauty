import { useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import AdminIcon from "./AdminIcon.jsx";
import { useAuth } from "../hooks/useAuth.js";

/**
 * Admin navigation.
 *
 * The groups are declared rather than sliced out of two flat arrays by
 * index, which is how this drifted into having two unlabelled groups: the
 * structure now says what it means, and adding a link cannot silently land
 * it in the wrong section.
 *
 * `adminOnly` gates a whole group on the admin role, exactly as the old
 * `user?.role === "admin"` check did.
 */
const GROUPS = [
  {
    label: null,
    links: [
      ["/admin", "Overview", "overview", true],
      ["/admin/orders", "Orders", "orders"],
    ],
  },
  {
    label: "Catalog",
    links: [
      ["/admin/products", "Products", "products"],
      ["/admin/categories", "Categories", "categories"],
      ["/admin/brands", "Brands", "brands"],
      ["/admin/inventory", "Inventory", "inventory"],
    ],
  },
  {
    label: "Finance",
    adminOnly: true,
    links: [
      ["/admin/transactions", "Transactions", "transactions"],
      ["/admin/revenue", "Revenue", "revenue"],
    ],
  },
  {
    label: "Settings",
    adminOnly: true,
    links: [
      ["/admin/settings/users", "Users", "users"],
      ["/admin/settings/store-details", "Store Details", "store"],
      ["/admin/settings/website-content", "Website Content", "content"],
    ],
  },
];

/* Mobile-only: on desktop every group stays permanently expanded, matching
   the (unguarded) window.matchMedia calls elsewhere in the app -- jsdom has
   no matchMedia, so this defaults to "desktop" rather than throwing in
   tests that don't mock it. */
function useCollapsibleNav() {
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 900px)");
    if (!media) return undefined;
    const update = () => setIsMobile(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);
  return isMobile;
}

function groupMatchesPath(group, pathname) {
  return group.links.some(([to, , , end]) =>
    end ? pathname === to : pathname.startsWith(to)
  );
}

export default function AdminSidebar({ open, onNavigate, onLogout }) {
  const { user } = useAuth(),
    isAdmin = user?.role === "admin";
  const location = useLocation();
  const isMobile = useCollapsibleNav();
  const [openGroups, setOpenGroups] = useState(() => new Set());

  // The group containing the current route opens automatically, on mount
  // and on every subsequent route change -- a manually-opened group is
  // never closed by this, only the active one is guaranteed open. Adjusted
  // during render against the last synced path rather than in an effect, so
  // the open group is correct in the first paint instead of one render later;
  // this mirrors useCategoryExpansion in CategoryTree.jsx.
  const [syncedPath, setSyncedPath] = useState(null);
  if (syncedPath !== location.pathname) {
    setSyncedPath(location.pathname);
    const activeGroup = GROUPS.find(
      (group) => group.label && groupMatchesPath(group, location.pathname)
    );
    if (activeGroup)
      setOpenGroups((current) =>
        current.has(activeGroup.label)
          ? current
          : new Set(current).add(activeGroup.label)
      );
  }

  function toggleGroup(label) {
    setOpenGroups((current) => {
      const next = new Set(current);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  }

  const renderLink = ([to, label, icon, end]) => (
    <NavLink
      key={to}
      to={to}
      end={end}
      className={({ isActive }) =>
        isActive ? "admin-nav-link is-active" : "admin-nav-link"
      }
      onClick={onNavigate}
    >
      <AdminIcon name={icon} />
      <span>{label}</span>
    </NavLink>
  );

  return (
    <aside
      id="admin-navigation"
      className={`admin-sidebar ${open ? "open" : ""}`}
      aria-label="Admin navigation"
    >
      <div className="admin-sidebar-brand">
        <span className="admin-sidebar-mark" aria-hidden="true">
          CB
        </span>
        <span className="admin-sidebar-wordmark">Cosmic Beauty</span>
      </div>
      <nav className="admin-sidebar-nav">
        {GROUPS.filter((group) => !group.adminOnly || isAdmin).map((group) => {
          const collapsible = isMobile && !!group.label;
          const isOpen = !collapsible || openGroups.has(group.label);
          const sectionId = group.label
            ? `admin-nav-group-${group.label.toLowerCase()}`
            : undefined;
          return (
            <div className="admin-nav-group" key={group.label ?? "primary"}>
              {group.label ? (
                collapsible ? (
                  <button
                    type="button"
                    className="admin-nav-group-label admin-nav-group-toggle"
                    aria-expanded={isOpen}
                    aria-controls={sectionId}
                    onClick={() => toggleGroup(group.label)}
                  >
                    {group.label}
                    <AdminIcon
                      name="chevron"
                      className={`admin-nav-group-chevron ${
                        isOpen ? "is-open" : ""
                      }`}
                    />
                  </button>
                ) : (
                  <span className="admin-nav-group-label">{group.label}</span>
                )
              ) : null}
              {isOpen ? (
                <div id={sectionId} className="admin-nav-group-links">
                  {group.links.map(renderLink)}
                </div>
              ) : null}
            </div>
          );
        })}
      </nav>
      <button type="button" className="admin-sidebar-logout" onClick={onLogout}>
        <AdminIcon name="logout" />
        <span>Logout</span>
      </button>
    </aside>
  );
}
