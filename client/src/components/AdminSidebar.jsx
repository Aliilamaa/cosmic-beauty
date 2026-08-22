import { NavLink } from "react-router-dom";
import { useAuth } from "../hooks/useAuth.js";

const sharedLinks = [
  ["/admin", "Overview", true],
  ["/admin/orders", "Orders"],
  ["/admin/products", "Products"],
  ["/admin/categories", "Categories"],
  ["/admin/brands", "Brands"],
  ["/admin/inventory", "Inventory"],
];
const adminLinks = [
  ["/admin/transactions", "Transactions"],
  ["/admin/revenue", "Revenue"],
  ["/admin/settings/users", "Users"],
  ["/admin/settings/store-details", "Store Details"],
  ["/admin/settings/website-content", "Website Content"],
];

export default function AdminSidebar({ open, onNavigate, onLogout }) {
  const { user } = useAuth();
  const renderLink = ([to, label, end]) => (
    <NavLink key={to} to={to} end={end} onClick={onNavigate}>
      {label}
    </NavLink>
  );
  return (
    <aside
      id="admin-navigation"
      className={`admin-sidebar ${open ? "open" : ""}`}
      aria-label="Admin navigation"
    >
      <div className="brand">Cosmic Beauty</div>
      <nav>
        {sharedLinks.slice(0, 2).map(renderLink)}
        <span className="nav-group">Catalog</span>
        {sharedLinks.slice(2, 5).map(renderLink)}
        {sharedLinks.slice(5).map(renderLink)}
        {user?.role === "admin" ? (
          <>
            {adminLinks.slice(0, 2).map(renderLink)}
            <span className="nav-group">Settings</span>
            {adminLinks.slice(2).map(renderLink)}
          </>
        ) : null}
      </nav>
      <button type="button" className="sidebar-logout" onClick={onLogout}>
        Logout
      </button>
    </aside>
  );
}
