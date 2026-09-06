import { NavLink } from "react-router-dom";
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

export default function AdminSidebar({ open, onNavigate, onLogout }) {
  const { user } = useAuth(),
    isAdmin = user?.role === "admin";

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
        {GROUPS.filter((group) => !group.adminOnly || isAdmin).map((group) => (
          <div className="admin-nav-group" key={group.label ?? "primary"}>
            {group.label ? (
              <span className="admin-nav-group-label">{group.label}</span>
            ) : null}
            {group.links.map(renderLink)}
          </div>
        ))}
      </nav>
      <button type="button" className="admin-sidebar-logout" onClick={onLogout}>
        <AdminIcon name="logout" />
        <span>Logout</span>
      </button>
    </aside>
  );
}
