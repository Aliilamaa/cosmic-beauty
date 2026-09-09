import { Outlet, Route, Routes, useParams } from "react-router-dom";
import "./App.css";
import AdminOnlyRoute from "./components/AdminOnlyRoute.jsx";
import ProtectedRoute from "./components/ProtectedRoute.jsx";
import { AuthProvider } from "./context/AuthContext.jsx";
import AdminLayout from "./layouts/AdminLayout.jsx";
import StorefrontLayout from "./layouts/StorefrontLayout.jsx";
import AdminForbiddenPage from "./pages/AdminForbiddenPage.jsx";
import AdminLoginPage from "./pages/AdminLoginPage.jsx";
import AdminNotFoundPage from "./pages/AdminNotFoundPage.jsx";
import AdminOverviewPage from "./pages/AdminOverviewPage.jsx";
import AdminUsersPage from "./pages/AdminUsersPage.jsx";
import PasswordResetPage from "./pages/PasswordResetPage.jsx";
import PasswordSetupPage from "./pages/PasswordSetupPage.jsx";
import ForgotPasswordPage from "./pages/ForgotPasswordPage.jsx";
import StoreDetailsPage from "./pages/StoreDetailsPage.jsx";
import AdminProductsPage from "./pages/AdminProductsPage.jsx";
import AdminCategoriesPage from "./pages/AdminCategoriesPage.jsx";
import AdminBrandsPage from "./pages/AdminBrandsPage.jsx";
import AdminInventoryPage from "./pages/AdminInventoryPage.jsx";
import AdminOrdersPage from "./pages/AdminOrdersPage.jsx";
import AdminOrderDetailPage from "./pages/AdminOrderDetailPage.jsx";
import StorefrontLandingPage from "./pages/StorefrontLandingPage.jsx";
import StorefrontShopPage from "./pages/StorefrontShopPage.jsx";
import StorefrontProductPage from "./pages/StorefrontProductPage.jsx";
import StorefrontCartPage from "./pages/StorefrontCartPage.jsx";
import StorefrontCheckoutPage from "./pages/StorefrontCheckoutPage.jsx";
import StorefrontOrderConfirmationPage from "./pages/StorefrontOrderConfirmationPage.jsx";
import StorefrontTrackOrderPage from "./pages/StorefrontTrackOrderPage.jsx";
import AdminTransactionsPage from "./pages/AdminTransactionsPage.jsx";
import AdminRevenuePage from "./pages/AdminRevenuePage.jsx";
import AdminTransactionDetailPage from "./pages/AdminTransactionDetailPage.jsx";
import StorefrontMessagePage from "./pages/StorefrontMessagePage.jsx";
import StorefrontAboutPage from "./pages/StorefrontAboutPage.jsx";
import StorefrontPolicyPage from "./pages/StorefrontPolicyPage.jsx";
import AdminWebsiteContentPage from "./pages/AdminWebsiteContentPage.jsx";
import { CartProvider } from "./context/CartContext.jsx";

function AdminAuthBoundary() {
  return (
    <AuthProvider>
      <Outlet />
    </AuthProvider>
  );
}

/* One route (`products/*`) instead of two siblings (`products` and
   `products/:id`) so navigating between "/admin/products" and
   "/admin/products/new" re-renders the same AdminProductsPage instance
   rather than remounting it -- two separate <Route> elements would give
   React Router a different route id to key the outlet on, discarding the
   list's filters/pagination/scroll state on every open of the New Product
   drawer. A real product id still hands off to the full Edit Product route. */
function AdminProductsRoute() {
  const params = useParams();
  const rest = params["*"] || "";
  // The drawer is now the canonical Product Editor presentation for both
  // "new" and any real product id -- the list is always the mounted page,
  // and it never remounts across "", "new" or "<id>" since it is always the
  // same element from this same route.
  return <AdminProductsPage drawerProductId={rest || null} />;
}

function App() {
  return (
    <CartProvider>
      <Routes>
        <Route element={<StorefrontLayout />}>
          <Route path="/" element={<StorefrontLandingPage />} />
          <Route path="/shop" element={<StorefrontShopPage />} />
          <Route path="/products/:slug" element={<StorefrontProductPage />} />
          <Route path="/cart" element={<StorefrontCartPage />} />
          <Route path="/checkout" element={<StorefrontCheckoutPage />} />
          <Route
            path="/order-confirmation"
            element={<StorefrontOrderConfirmationPage />}
          />
          <Route path="/about" element={<StorefrontAboutPage />} />
          <Route
            path="/delivery-policy"
            element={
              <StorefrontPolicyPage
                slug="delivery"
                fallbackTitle="Delivery Policy"
              />
            }
          />
          <Route
            path="/cancellation-refund-policy"
            element={
              <StorefrontPolicyPage
                slug="cancellation-refund"
                fallbackTitle="Cancellation and Refund Policy"
              />
            }
          />
          <Route
            path="/privacy-policy"
            element={
              <StorefrontPolicyPage
                slug="privacy"
                fallbackTitle="Privacy Policy"
              />
            }
          />
          <Route
            path="/terms"
            element={
              <StorefrontPolicyPage
                slug="terms"
                fallbackTitle="Terms and Conditions"
              />
            }
          />
          <Route path="/track-order" element={<StorefrontTrackOrderPage />} />
          <Route
            path="*"
            element={
              <StorefrontMessagePage
                title="Page not found"
                message="The page you requested does not exist."
              />
            }
          />
        </Route>
        <Route path="/admin" element={<AdminAuthBoundary />}>
          <Route path="login" element={<AdminLoginPage />} />
          <Route path="forgot-password" element={<ForgotPasswordPage />} />
          <Route path="setup-password" element={<PasswordSetupPage />} />
          <Route path="reset-password" element={<PasswordResetPage />} />
          <Route element={<ProtectedRoute />}>
            <Route element={<AdminLayout />}>
              <Route index element={<AdminOverviewPage />} />
              <Route path="orders" element={<AdminOrdersPage />} />
              <Route path="orders/:id" element={<AdminOrderDetailPage />} />
              <Route path="products/*" element={<AdminProductsRoute />} />
              <Route path="categories" element={<AdminCategoriesPage />} />
              <Route path="brands" element={<AdminBrandsPage />} />
              <Route path="inventory" element={<AdminInventoryPage />} />
              <Route path="forbidden" element={<AdminForbiddenPage />} />
              <Route element={<AdminOnlyRoute />}>
                <Route
                  path="transactions"
                  element={<AdminTransactionsPage />}
                />
                <Route
                  path="transactions/:id"
                  element={<AdminTransactionDetailPage />}
                />
                <Route path="revenue" element={<AdminRevenuePage />} />
                <Route path="settings/users" element={<AdminUsersPage />} />
                <Route
                  path="settings/store-details"
                  element={<StoreDetailsPage />}
                />
                <Route
                  path="settings/website-content"
                  element={<AdminWebsiteContentPage />}
                />
              </Route>
            </Route>
          </Route>
          <Route path="*" element={<AdminNotFoundPage />} />
        </Route>
      </Routes>
    </CartProvider>
  );
}

export default App;
