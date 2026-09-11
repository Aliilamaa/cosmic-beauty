import { useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import AdminSidebar from "../components/AdminSidebar.jsx";
import AdminTopBar from "../components/AdminTopBar.jsx";
import PageTitle from "../components/PageTitle.jsx";
import { RealtimeProvider } from "../context/RealtimeContext.jsx";
import { ToastProvider } from "../context/ToastContext.jsx";
import { useAuth } from "../hooks/useAuth.js";

const titles = {
  "/admin": "Overview",
  "/admin/orders": "Orders",
  "/admin/products": "Products",
  "/admin/categories": "Categories",
  "/admin/brands": "Brands",
  "/admin/inventory": "Inventory",
  "/admin/transactions": "Transactions",
  "/admin/revenue": "Revenue",
  "/admin/settings/users": "Users",
  "/admin/settings/store-details": "Store Details",
  "/admin/settings/website-content": "Website Content",
};

export default function AdminLayout() {
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { logout } = useAuth();
  async function handleLogout() {
    await logout();
    navigate("/admin/login", { replace: true });
  }
  const normalizedPath = pathname.replace(/\/+$/, "") || "/";
  const title = normalizedPath.startsWith("/admin/orders/")
    ? "Order details"
    : normalizedPath.startsWith("/admin/transactions/")
      ? "Transaction details"
      : normalizedPath === "/admin/products/new"
        ? "Products"
        : normalizedPath.startsWith("/admin/products/")
          ? "Edit product"
          : titles[normalizedPath] || "Admin";
  return (
    <RealtimeProvider>
      <ToastProvider>
        <div className="admin-shell">
          <PageTitle section={title} admin />
          <AdminSidebar
            open={menuOpen}
            onNavigate={() => setMenuOpen(false)}
            onLogout={handleLogout}
          />
          {menuOpen ? (
            <button
              className="sidebar-scrim"
              aria-label="Close navigation"
              onClick={() => setMenuOpen(false)}
            />
          ) : null}
          <div className="admin-workspace">
            <AdminTopBar
              title={title}
              menuOpen={menuOpen}
              onMenu={() => setMenuOpen(true)}
              onLogout={handleLogout}
            />
            <main className="admin-content">
              <Outlet />
            </main>
          </div>
        </div>
      </ToastProvider>
    </RealtimeProvider>
  );
}
