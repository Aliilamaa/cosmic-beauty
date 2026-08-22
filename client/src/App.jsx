import { Navigate, Route, Routes } from "react-router-dom";
import "./App.css";
import AdminOnlyRoute from "./components/AdminOnlyRoute.jsx";
import ProtectedRoute from "./components/ProtectedRoute.jsx";
import { AuthProvider } from "./context/AuthContext.jsx";
import AdminLayout from "./layouts/AdminLayout.jsx";
import AdminForbiddenPage from "./pages/AdminForbiddenPage.jsx";
import AdminLoginPage from "./pages/AdminLoginPage.jsx";
import AdminNotFoundPage from "./pages/AdminNotFoundPage.jsx";
import AdminOverviewPage from "./pages/AdminOverviewPage.jsx";
import AdminUsersPage from "./pages/AdminUsersPage.jsx";
import PasswordResetPage from "./pages/PasswordResetPage.jsx";
import PasswordSetupPage from "./pages/PasswordSetupPage.jsx";
import StoreDetailsPage from "./pages/StoreDetailsPage.jsx";
import UnavailableAdminSectionPage from "./pages/UnavailableAdminSectionPage.jsx";

function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/" element={<Navigate to="/admin/login" replace />} />
        <Route path="/admin/login" element={<AdminLoginPage />} />
        <Route path="/admin/setup-password" element={<PasswordSetupPage />} />
        <Route path="/admin/reset-password" element={<PasswordResetPage />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/admin" element={<AdminLayout />}>
            <Route index element={<AdminOverviewPage />} />
            {["orders", "products", "categories", "brands", "inventory"].map(
              (path) => (
                <Route
                  key={path}
                  path={path}
                  element={<UnavailableAdminSectionPage />}
                />
              )
            )}
            <Route path="forbidden" element={<AdminForbiddenPage />} />
            <Route element={<AdminOnlyRoute />}>
              <Route
                path="transactions"
                element={<UnavailableAdminSectionPage />}
              />
              <Route path="revenue" element={<UnavailableAdminSectionPage />} />
              <Route path="settings/users" element={<AdminUsersPage />} />
              <Route
                path="settings/store-details"
                element={<StoreDetailsPage />}
              />
              <Route
                path="settings/website-content"
                element={<UnavailableAdminSectionPage />}
              />
            </Route>
          </Route>
        </Route>
        <Route path="*" element={<AdminNotFoundPage />} />
      </Routes>
    </AuthProvider>
  );
}

export default App;
