import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import StorefrontFooter from "../components/StorefrontFooter.jsx";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import StorefrontProductCard from "../components/StorefrontProductCard.jsx";
import * as storefrontApi from "../services/storefrontApi.js";
import "../styles/storefront.css";

const EMPTY_DATA = {
  products: [],
  pagination: { total: 0, page: 1, limit: 24, totalPages: 0 },
  filters: { categories: [], brands: [], priceRange: {} },
  appliedFilters: {
    q: "",
    category: null,
    brand: null,
    minPrice: "",
    maxPrice: "",
    sort: "recommended",
  },
  notice: null,
  storeDetails: null,
};

function paramsObject(searchParams) {
  return Object.fromEntries(searchParams.entries());
}

function DebouncedSearch({ initialValue, onSearch }) {
  const [value, setValue] = useState(initialValue);
  useEffect(() => {
    if (value.trim() === initialValue) return undefined;
    const timeout = window.setTimeout(() => onSearch(value.trim()), 350);
    return () => window.clearTimeout(timeout);
  }, [initialValue, onSearch, value]);
  return (
    <label className="storefront-shop-search">
      <span>Search products</span>
      <input
        type="search"
        maxLength="100"
        value={value}
        placeholder="Search products, brands, or categories"
        onChange={(event) => setValue(event.target.value)}
      />
    </label>
  );
}

function CategoryChoices({ categories, selected, onChange, prefix }) {
  const children = new Map();
  for (const category of categories) {
    const key = category.parentSlug ?? "root";
    children.set(key, [...(children.get(key) ?? []), category]);
  }
  function renderBranch(parentSlug = "root", depth = 0, trail = new Set()) {
    return (children.get(parentSlug) ?? []).map((category) => {
      if (trail.has(category.slug)) return null;
      const nextTrail = new Set(trail).add(category.slug);
      return (
        <div key={category.slug}>
          <label
            className="storefront-filter-choice"
            style={{ "--filter-depth": depth }}
          >
            <input
              id={`${prefix}-category-${category.slug}`}
              type="radio"
              name={`${prefix}-category`}
              checked={selected === category.slug}
              onChange={() => onChange(category.slug)}
            />
            <span>{category.name}</span>
          </label>
          {renderBranch(category.slug, depth + 1, nextTrail)}
        </div>
      );
    });
  }
  return (
    <fieldset>
      <legend>Category</legend>
      <label className="storefront-filter-choice">
        <input
          type="radio"
          name={`${prefix}-category`}
          checked={!selected}
          onChange={() => onChange("")}
        />
        <span>All categories</span>
      </label>
      {renderBranch()}
    </fieldset>
  );
}

function FilterPanel({ data, onFilter, prefix, onDone }) {
  const applied = data.appliedFilters;
  const [minimumPrice, setMinimumPrice] = useState(applied.minPrice || "");
  const [maximumPrice, setMaximumPrice] = useState(applied.maxPrice || "");
  return (
    <div className="storefront-filter-panel">
      <CategoryChoices
        categories={data.filters.categories}
        selected={applied.category?.slug || ""}
        prefix={prefix}
        onChange={(category) => onFilter({ category })}
      />
      <fieldset>
        <legend>Brand</legend>
        <label className="storefront-filter-choice">
          <input
            type="radio"
            name={`${prefix}-brand`}
            checked={!applied.brand}
            onChange={() => onFilter({ brand: "" })}
          />
          <span>All brands</span>
        </label>
        {data.filters.brands.map((brand) => (
          <label key={brand.slug} className="storefront-filter-choice">
            <input
              type="radio"
              name={`${prefix}-brand`}
              checked={applied.brand?.slug === brand.slug}
              onChange={() => onFilter({ brand: brand.slug })}
            />
            <span>{brand.name}</span>
          </label>
        ))}
      </fieldset>
      <form
        className="storefront-price-filter"
        onSubmit={(event) => {
          event.preventDefault();
          onFilter({ minPrice: minimumPrice, maxPrice: maximumPrice });
          onDone?.();
        }}
      >
        <fieldset>
          <legend>Price (USD)</legend>
          <div>
            <label>
              <span>Minimum</span>
              <input
                inputMode="decimal"
                value={minimumPrice}
                placeholder="0"
                onChange={(event) => setMinimumPrice(event.target.value)}
              />
            </label>
            <label>
              <span>Maximum</span>
              <input
                inputMode="decimal"
                value={maximumPrice}
                placeholder="Any"
                onChange={(event) => setMaximumPrice(event.target.value)}
              />
            </label>
          </div>
        </fieldset>
        <button type="submit">Apply price</button>
      </form>
    </div>
  );
}

function MobileFilterDialog({ data, onClose, onFilter }) {
  const dialogRef = useRef(null);
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusable = () =>
      Array.from(
        dialogRef.current?.querySelectorAll("button,input,select,a[href]") ?? []
      );
    focusable()[0]?.focus();
    const keydown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      const first = items[0];
      const last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", keydown);
    };
  }, [onClose]);
  return (
    <div className="storefront-shop-filter-layer">
      <button
        type="button"
        className="storefront-shop-filter-backdrop"
        aria-label="Close filters"
        onClick={onClose}
      />
      <aside
        ref={dialogRef}
        className="storefront-shop-filter-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Shop filters"
      >
        <div className="storefront-shop-filter-heading">
          <h2>FILTERS</h2>
          <button type="button" onClick={onClose} aria-label="Close filters">
            ×
          </button>
        </div>
        <FilterPanel
          key={`${data.appliedFilters.minPrice}-${data.appliedFilters.maxPrice}`}
          data={data}
          prefix="mobile"
          onFilter={onFilter}
          onDone={onClose}
        />
      </aside>
    </div>
  );
}

function Pagination({ pagination, searchParams }) {
  if (pagination.totalPages < 2) return null;
  const visible = new Set([1, pagination.totalPages]);
  for (
    let page = Math.max(1, pagination.page - 2);
    page <= Math.min(pagination.totalPages, pagination.page + 2);
    page += 1
  )
    visible.add(page);
  const pages = [...visible].sort((a, b) => a - b);
  function href(page) {
    const next = new URLSearchParams(searchParams);
    if (page === 1) next.delete("page");
    else next.set("page", String(page));
    return `/shop${next.size ? `?${next}` : ""}`;
  }
  return (
    <nav className="storefront-shop-pagination" aria-label="Product pages">
      {pagination.page > 1 ? (
        <Link to={href(pagination.page - 1)}>Previous</Link>
      ) : null}
      {pages.map((page, index) => (
        <span key={page}>
          {index > 0 && page - pages[index - 1] > 1 ? (
            <span aria-hidden="true">…</span>
          ) : null}
          <Link
            to={href(page)}
            aria-current={page === pagination.page ? "page" : undefined}
          >
            {page}
          </Link>
        </span>
      ))}
      {pagination.page < pagination.totalPages ? (
        <Link to={href(pagination.page + 1)}>Next</Link>
      ) : null}
    </nav>
  );
}

export default function StorefrontShopPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [requestState, setRequestState] = useState({
    key: null,
    data: null,
    error: "",
  });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const filtersButtonRef = useRef(null);
  const queryKey = searchParams.toString();
  const data = requestState.data ?? EMPTY_DATA;
  const loading = requestState.key !== queryKey;
  const error = requestState.key === queryKey ? requestState.error : "";

  useEffect(() => {
    let active = true;
    storefrontApi.getProducts(paramsObject(searchParams)).then(
      (result) => {
        if (active) setRequestState({ key: queryKey, data: result, error: "" });
      },
      (requestError) => {
        if (active)
          setRequestState({
            key: queryKey,
            data: null,
            error: requestError.message,
          });
      }
    );
    return () => {
      active = false;
    };
  }, [queryKey, retryCount, searchParams]);

  function updateFilters(changes, { replace = false } = {}) {
    const next = new URLSearchParams(searchParams);
    for (const [name, value] of Object.entries(changes)) {
      if (value === "" || value === null || value === "recommended")
        next.delete(name);
      else next.set(name, value);
    }
    next.delete("page");
    setSearchParams(next, { replace });
  }

  function closeFilters() {
    setFiltersOpen(false);
    window.setTimeout(() => filtersButtonRef.current?.focus(), 0);
  }

  const applied = data.appliedFilters;
  const chips = [
    applied.q ? { key: "q", label: `Search: ${applied.q}` } : null,
    applied.category
      ? {
          key: "category",
          label: applied.category.name || "Unknown category",
        }
      : null,
    applied.brand
      ? { key: "brand", label: applied.brand.name || "Unknown brand" }
      : null,
    applied.minPrice
      ? { key: "minPrice", label: `From USD ${applied.minPrice}` }
      : null,
    applied.maxPrice
      ? { key: "maxPrice", label: `To USD ${applied.maxPrice}` }
      : null,
  ].filter(Boolean);

  return (
    <div className="storefront-page">
      <StorefrontHeader
        categories={data.filters.categories}
        brands={data.filters.brands}
        instagramUrl={data.storeDetails?.instagramUrl}
      />
      <main className="storefront-shop">
        <header className="storefront-shop-title">
          <p className="storefront-kicker">THE COLLECTION</p>
          <h1>SHOP</h1>
        </header>
        <div className="storefront-shop-toolbar">
          <DebouncedSearch
            key={searchParams.get("q") || ""}
            initialValue={searchParams.get("q") || ""}
            onSearch={(q) => updateFilters({ q }, { replace: true })}
          />
          <button
            ref={filtersButtonRef}
            type="button"
            className="storefront-mobile-filter-button"
            onClick={() => setFiltersOpen(true)}
          >
            Filters
          </button>
          <label className="storefront-shop-sort">
            <span>Sort by</span>
            <select
              value={searchParams.get("sort") || applied.sort || "recommended"}
              onChange={(event) => updateFilters({ sort: event.target.value })}
            >
              <option value="recommended">Recommended</option>
              <option value="newest">Newest</option>
              <option value="price-asc">Price: Low to High</option>
              <option value="price-desc">Price: High to Low</option>
              <option value="name">Name: A to Z</option>
              <option value="best-selling">Best Sellers</option>
            </select>
          </label>
        </div>

        {chips.length ? (
          <div className="storefront-filter-chips" aria-label="Active filters">
            {chips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                onClick={() => updateFilters({ [chip.key]: "" })}
                aria-label={`Remove ${chip.label} filter`}
              >
                {chip.label} <span aria-hidden="true">×</span>
              </button>
            ))}
            <button
              type="button"
              onClick={() =>
                updateFilters({
                  q: "",
                  category: "",
                  brand: "",
                  minPrice: "",
                  maxPrice: "",
                })
              }
            >
              Clear filters
            </button>
          </div>
        ) : null}

        {data.notice ? (
          <p className="storefront-shop-notice" role="status">
            {data.notice}
          </p>
        ) : null}

        <div className="storefront-shop-layout">
          <aside className="storefront-shop-sidebar" aria-label="Shop filters">
            <FilterPanel
              key={`${applied.minPrice}-${applied.maxPrice}`}
              data={data}
              prefix="desktop"
              onFilter={updateFilters}
            />
          </aside>
          <section className="storefront-shop-results" aria-live="polite">
            <p className="storefront-shop-count">
              {loading
                ? "Loading products…"
                : `${data.pagination.total} ${
                    data.pagination.total === 1 ? "product" : "products"
                  }`}
            </p>
            {error ? (
              <div className="storefront-state" role="alert">
                <p>We couldn’t load the products. {error}</p>
                <button
                  type="button"
                  onClick={() => setRetryCount((count) => count + 1)}
                >
                  Try again
                </button>
              </div>
            ) : null}
            {!loading && !error && data.products.length ? (
              <div className="storefront-shop-grid">
                {data.products.map((product) => (
                  <StorefrontProductCard key={product.slug} product={product} />
                ))}
              </div>
            ) : null}
            {!loading && !error && !data.products.length ? (
              <div className="storefront-state">
                <h2>No products found</h2>
                <p>Try removing a filter or searching for something else.</p>
              </div>
            ) : null}
            {!loading && !error ? (
              <Pagination
                pagination={data.pagination}
                searchParams={searchParams}
              />
            ) : null}
          </section>
        </div>
      </main>
      <StorefrontFooter storeDetails={data.storeDetails} />
      {filtersOpen ? (
        <MobileFilterDialog
          data={data}
          onFilter={updateFilters}
          onClose={closeFilters}
        />
      ) : null}
    </div>
  );
}
