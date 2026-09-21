import { useContext, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import AdminProductEditorPage from "./AdminProductEditorPage.jsx";
import CatalogFilters from "../components/CatalogFilters.jsx";
import CatalogStatusBadge from "../components/CatalogStatusBadge.jsx";
import ProductThumbnail from "../components/ProductThumbnail.jsx";
import { useRealtime } from "../hooks/useRealtime.js";
import { PASSIVE_REQUEST } from "../services/api.js";
import { ToastContext } from "../hooks/useToast.js";
import { successToast } from "../utils/mutationFeedback.js";
import {
  listBrands,
  listCategories,
  listProducts,
} from "../services/catalogApi.js";

const PAGE_SIZE = 10;

/* Session-only: restores pagination, filters and scroll position when
   returning from the Product Editor, without persisting beyond this tab. */
const LIST_STATE_KEY = "admin-products-list-state";

function readStoredListState() {
  try {
    const raw = sessionStorage.getItem(LIST_STATE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeStoredListState(state) {
  try {
    sessionStorage.setItem(LIST_STATE_KEY, JSON.stringify(state));
  } catch {
    // Storage can be unavailable (private browsing, quota); losing the
    // convenience of restored position is fine, the list still works.
  }
}

function priceSummary(product) {
  const minimumValue = product.minimumPriceCents ?? product.minPriceCents,
    maximumValue = product.maximumPriceCents ?? product.maxPriceCents,
    minimum = Number(minimumValue),
    maximum = Number(maximumValue);
  if (minimumValue == null || !Number.isSafeInteger(minimum)) return "—";
  const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;
  return minimum === maximum
    ? dollars(minimum)
    : `${dollars(minimum)}–${dollars(maximum)}`;
}

export default function AdminProductsPage({ drawerProductId = null }) {
  const location = useLocation(),
    navigate = useNavigate(),
    [notice] = useState(() => location.state?.message || ""),
    restoredState = useState(() => readStoredListState())[0],
    [products, setProducts] = useState([]),
    [categories, setCategories] = useState([]),
    [brands, setBrands] = useState([]),
    [filters, setFilters] = useState(() => ({
      status: "",
      categoryId: "",
      brandId: "",
      featured: "",
      stockState: "",
      search: "",
      ...restoredState?.filters,
    })),
    [page, setPage] = useState(() => restoredState?.page || 1),
    [pagination, setPagination] = useState({ page: 1, totalPages: 1 }),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [refreshToken, setRefreshToken] = useState(0),
    requestSequence = useRef(0),
    lastInteractiveRequest = useRef(null),
    restoredScrollRef = useRef(restoredState?.scrollY ?? null),
    scrollPositionRef = useRef(0),
    // Set right before a WS-triggered refresh and read (then cleared) at the
    // start of the fetch effect, so that refetch skips the loading flash a
    // filter/page change or the initial load still shows.
    silentRefresh = useRef(false),
    { subscribe } = useRealtime();

  // The event carries no product data -- it only means "this list may be
  // stale", so it bumps the same trigger a filter change already uses.
  /* An outcome handed over by the surface that navigated here (a deletion,
     say). It used to land as a green line on this page; it is a toast now,
     like every other Admin success, and this is its only announcement. */
  const toast = useContext(ToastContext);
  useEffect(() => {
    if (notice)
      toast?.showToast?.(successToast(notice, { key: "products:notice" }));
    // Once, for the message this page was navigated with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () =>
      subscribe("product.updated", () => {
        silentRefresh.current = true;
        setRefreshToken((count) => count + 1);
      }),
    [subscribe]
  );

  useEffect(() => {
    function trackScroll() {
      scrollPositionRef.current = window.scrollY;
    }
    window.addEventListener("scroll", trackScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", trackScroll);
      writeStoredListState({
        filters,
        page,
        scrollY: scrollPositionRef.current,
      });
    };
  }, [filters, page]);

  useEffect(() => {
    if (loading || restoredScrollRef.current === null) return;
    window.scrollTo({ top: restoredScrollRef.current });
    restoredScrollRef.current = null;
  }, [loading]);

  useEffect(() => {
    if (!location.state?.message) return;
    const nextState = { ...location.state };
    delete nextState.message;
    navigate(location.pathname, { replace: true, state: nextState });
  }, [location.pathname, location.state, navigate]);

  useEffect(() => {
    let active = true;
    void Promise.all([listCategories(), listBrands()]).then(
      ([categoryData, brandData]) => {
        if (!active) return;
        setCategories(categoryData.categories);
        setBrands(brandData.brands);
      },
      (requestError) => active && setError(requestError.message)
    );
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const sequence = ++requestSequence.current,
      silent = silentRefresh.current;
    silentRefresh.current = false;
    const previous = lastInteractiveRequest.current;
    if (!previous || previous.filters !== filters || previous.page !== page)
      lastInteractiveRequest.current = { filters, page, active: true };
    const timer = setTimeout(() => {
      const passive = !lastInteractiveRequest.current.active;
      lastInteractiveRequest.current.active = false;
      if (!silent) setLoading(true);
      void listProducts(
        { ...filters, page, pageSize: PAGE_SIZE },
        passive ? PASSIVE_REQUEST : undefined
      ).then(
        (response) => {
          if (sequence !== requestSequence.current) return;
          setProducts(response.products);
          const nextPagination = response.pagination || {
            page,
            totalPages: 1,
            totalCount: response.products.length,
          };
          setPagination(nextPagination);
          if (nextPagination.totalPages && page > nextPagination.totalPages) {
            if (passive)
              lastInteractiveRequest.current = {
                filters,
                page: nextPagination.totalPages,
                active: false,
              };
            setPage(nextPagination.totalPages);
          }
          setError("");
          setLoading(false);
        },
        (requestError) => {
          if (sequence !== requestSequence.current) return;
          setError(requestError.message);
          setLoading(false);
        }
      );
    }, 200);
    return () => clearTimeout(timer);
  }, [filters, page, refreshToken]);

  function changeFilter(key, value) {
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(1);
  }

  return (
    <section className="panel admin-wide">
      <div className="section-heading">
        <div>
          <h2>Products</h2>
          <p>
            Create Draft products, variations, images and recommendations before
            activation.
          </p>
        </div>
        <button type="button" onClick={() => navigate("/admin/products/new")}>
          New product
        </button>
      </div>
      <CatalogFilters
        search={filters.search}
        onSearch={(value) => changeFilter("search", value)}
        status={filters.status}
        onStatus={(value) => changeFilter("status", value)}
        categoryId={filters.categoryId}
        onCategory={(value) => changeFilter("categoryId", value)}
        categories={categories}
        brandId={filters.brandId}
        onBrand={(value) => changeFilter("brandId", value)}
        brands={brands}
        featured={filters.featured}
        onFeatured={(value) => changeFilter("featured", value)}
        stockState={filters.stockState}
        onStockState={(value) => changeFilter("stockState", value)}
      />
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="table-wrap" aria-busy={loading}>
        <table className="admin-products-table">
          <thead>
            <tr>
              <th>Product</th>
              <th>Brand / Category</th>
              <th>Status</th>
              <th>Variations / Price</th>
              <th>Images</th>
              <th>Inventory</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {products.map((product) => (
              <tr key={product.id}>
                <td>
                  <div className="product-list-identity">
                    <ProductThumbnail
                      image={product.primaryImage}
                      productName={product.name}
                    />
                    <strong>{product.name}</strong>
                  </div>
                </td>
                <td>
                  {product.brandName || "Not set"}
                  <small className="block-muted">
                    {product.categoryName || "Not set"}
                  </small>
                </td>
                <td>
                  <CatalogStatusBadge status={product.status} />
                </td>
                <td>
                  {product.variantCount ?? 0}
                  <small className="block-muted">{priceSummary(product)}</small>
                </td>
                <td>{product.imageCount}</td>
                <td>
                  {product.availableQuantity ?? 0} available
                  <small className="block-muted">
                    {product.onHandQuantity ?? 0} on hand /{" "}
                    {product.reservedQuantity ?? 0} reserved
                  </small>
                </td>
                <td>
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`Edit ${product.name}`}
                    onClick={() => navigate(`/admin/products/${product.id}`)}
                  >
                    Edit
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && products.length === 0 ? (
          <p>No matching products.</p>
        ) : null}
      </div>
      <nav className="pagination" aria-label="Products pagination">
        <button
          className="secondary"
          disabled={loading || page <= 1}
          onClick={() => setPage((current) => current - 1)}
        >
          Previous
        </button>
        <span>
          Page {pagination.page || page} of{" "}
          {Math.max(pagination.totalPages || 1, 1)}
        </span>
        <button
          className="secondary"
          disabled={loading || page >= (pagination.totalPages || 1)}
          onClick={() => setPage((current) => current + 1)}
        >
          Next
        </button>
      </nav>
      {drawerProductId ? (
        <AdminProductEditorPage
          productId={drawerProductId}
          mode="drawer"
          onClose={() => navigate("/admin/products")}
        />
      ) : null}
    </section>
  );
}
