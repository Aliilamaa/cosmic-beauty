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
import ForgotPasswordPage from "./pages/ForgotPasswordPage.jsx";
import StoreDetailsPage from "./pages/StoreDetailsPage.jsx";
import UnavailableAdminSectionPage from "./pages/UnavailableAdminSectionPage.jsx";
import AdminProductsPage from "./pages/AdminProductsPage.jsx";
import AdminProductEditorPage from "./pages/AdminProductEditorPage.jsx";
import AdminCategoriesPage from "./pages/AdminCategoriesPage.jsx";
import AdminBrandsPage from "./pages/AdminBrandsPage.jsx";
import AdminInventoryPage from "./pages/AdminInventoryPage.jsx";

function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/" element={<Navigate to="/admin/login" replace />} />
        <Route path="/admin/login" element={<AdminLoginPage />} />
        <Route path="/admin/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/admin/setup-password" element={<PasswordSetupPage />} />
        <Route path="/admin/reset-password" element={<PasswordResetPage />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/admin" element={<AdminLayout />}>
            <Route index element={<AdminOverviewPage />} />
            {["orders"].map((path) => (
              <Route
                key={path}
                path={path}
                element={<UnavailableAdminSectionPage />}
              />
            ))}
            <Route path="products" element={<AdminProductsPage />} />
            <Route path="products/:id" element={<AdminProductEditorPage />} />
            <Route path="categories" element={<AdminCategoriesPage />} />
            <Route path="brands" element={<AdminBrandsPage />} />
            <Route path="inventory" element={<AdminInventoryPage />} />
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
