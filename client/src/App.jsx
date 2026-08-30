import { Outlet, Route, Routes } from "react-router-dom";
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
import StorefrontLandingPage from "./pages/StorefrontLandingPage.jsx";
import StorefrontShopPage from "./pages/StorefrontShopPage.jsx";
import StorefrontProductPage from "./pages/StorefrontProductPage.jsx";
import StorefrontCartPage from "./pages/StorefrontCartPage.jsx";
import StorefrontCheckoutPage from "./pages/StorefrontCheckoutPage.jsx";
import StorefrontMessagePage from "./pages/StorefrontMessagePage.jsx";
import { CartProvider } from "./context/CartContext.jsx";

function AdminAuthBoundary() {
  return (
    <AuthProvider>
      <Outlet />
    </AuthProvider>
  );
}

function App() {
  return (
    <CartProvider>
      <Routes>
        <Route path="/" element={<StorefrontLandingPage />} />
        <Route path="/shop" element={<StorefrontShopPage />} />
        <Route path="/products/:slug" element={<StorefrontProductPage />} />
        <Route path="/cart" element={<StorefrontCartPage />} />
        <Route path="/checkout" element={<StorefrontCheckoutPage />} />
        <Route
          path="/about"
          element={
            <StorefrontMessagePage
              title="About Cosmic Beauty"
              message="Our story is coming soon."
            />
          }
        />
        <Route
          path="/track-order"
          element={
            <StorefrontMessagePage
              title="Track Order"
              message="Order tracking is coming soon."
            />
          }
        />
        <Route path="/admin" element={<AdminAuthBoundary />}>
          <Route path="login" element={<AdminLoginPage />} />
          <Route path="forgot-password" element={<ForgotPasswordPage />} />
          <Route path="setup-password" element={<PasswordSetupPage />} />
          <Route path="reset-password" element={<PasswordResetPage />} />
          <Route element={<ProtectedRoute />}>
            <Route element={<AdminLayout />}>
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
                <Route
                  path="revenue"
                  element={<UnavailableAdminSectionPage />}
                />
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
        </Route>
        <Route
          path="*"
          element={
            <StorefrontMessagePage
              title="Page not found"
              message="The page you requested does not exist."
            />
          }
        />
      </Routes>
    </CartProvider>
  );
}

export default App;
