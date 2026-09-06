import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import PageTitle from "../components/PageTitle.jsx";
import StorefrontProductCard from "../components/StorefrontProductCard.jsx";
import { useScrollLock } from "../hooks/useScrollLock.js";
import * as storefrontApi from "../services/storefrontApi.js";

/* The widest shop grid is four columns, so this is one full row. */
const SHOP_EAGER_IMAGE_COUNT = 4;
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
const SHOP_QUERY_KEYS = [
  "q",
  "category",
  "brand",
  "minPrice",
  "maxPrice",
  "sort",
  "page",
  "limit",
];

function canonicalShopParams(searchParams) {
  const canonical = new URLSearchParams();
  for (const key of SHOP_QUERY_KEYS) {
    const values = searchParams.getAll(key);
    if (values.length) canonical.set(key, values.at(-1));
  }
  return canonical;
}

function paramsObject(searchParams) {
  return Object.fromEntries(searchParams.entries());
}

function DebouncedSearch({ initialValue, onSearch }) {
  const [value, setValue] = useState(initialValue);
  // What this field last handed to Shop. The query it sets comes straight back
  // through `initialValue`, and without this the field could not tell its own
  // echo from a reset arriving from outside: it overwrote the live text with
  // its own trimmed value, deleting the space the customer had just pressed
  // and dropping anything typed inside the debounce window.
  const [sent, setSent] = useState(initialValue);
  // The field used to be remounted whenever the query changed, which reset it
  // from the outside at the cost of throwing the caret out mid-word. Syncing
  // during render keeps the same reset without ever tearing the field down.
  const [lastInitialValue, setLastInitialValue] = useState(initialValue);
  if (lastInitialValue !== initialValue) {
    setLastInitialValue(initialValue);
    // Only a change this field did not cause resets it. Clearing the Search
    // chip still empties the input; an echo of its own query never touches it.
    if (initialValue !== sent) {
      setValue(initialValue);
      setSent(initialValue);
    }
  }
  useEffect(() => {
    // Trimming belongs to the request, not to the visible field: a trailing
    // space mid-phrase is meaningful to the person typing it.
    const query = value.trim();
    if (query === sent) return undefined;
    const timeout = window.setTimeout(() => {
      setSent(query);
      onSearch(query);
    }, 350);
    return () => window.clearTimeout(timeout);
  }, [onSearch, sent, value]);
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

function categorySelectOptions(categories) {
  const children = new Map();
  for (const category of categories) {
    const key = category.parentSlug ?? "root";
    children.set(key, [...(children.get(key) ?? []), category]);
  }
  const options = [];
  function appendBranch(parentSlug = "root", depth = 0, trail = new Set()) {
    for (const category of children.get(parentSlug) ?? []) {
      if (trail.has(category.slug)) continue;
      options.push({ ...category, depth });
      appendBranch(category.slug, depth + 1, new Set(trail).add(category.slug));
    }
  }
  appendBranch();
  return options;
}

function CategorySelect({ categories, selected, onChange }) {
  return (
    <label className="storefront-shop-category">
      <span>Category</span>
      <select
        value={selected}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">All categories</option>
        {categorySelectOptions(categories).map((category) => (
          <option key={category.slug} value={category.slug}>
            {`${"— ".repeat(category.depth)}${category.name}`}
          </option>
        ))}
      </select>
    </label>
  );
}

function BrandSelect({ brands, selected, onChange }) {
  return (
    <label className="storefront-shop-brand">
      <span>Brand</span>
      <select
        value={selected}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">All brands</option>
        {brands.map((brand) => (
          <option key={brand.slug} value={brand.slug}>
            {brand.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function FilterPanel({ data, onFilter, prefix }) {
  const applied = data.appliedFilters;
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
    </div>
  );
}

function MobileFilterDialog({ data, onClose, onFilter }) {
  const dialogRef = useRef(null);
  const closingRef = useRef(false);
  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    const drawer = dialogRef.current;
    const reduced = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)"
    )?.matches;
    if (!drawer?.animate || reduced) {
      onClose();
      return;
    }
    closingRef.current = true;
    drawer
      .animate(
        [{ transform: "translateX(0)" }, { transform: "translateX(-100%)" }],
        { duration: 180, easing: "ease-in", fill: "forwards" }
      )
      .finished.catch(() => {})
      .finally(onClose);
  }, [onClose]);
  /* Shared, counted scroll lock -- see useScrollLock. */
  useScrollLock(true);

  useEffect(() => {
    const focusable = () =>
      Array.from(
        dialogRef.current?.querySelectorAll("button,input,select,a[href]") ?? []
      );
    focusable()[0]?.focus();
    const keydown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        requestClose();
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
      document.removeEventListener("keydown", keydown);
    };
  }, [requestClose]);
  return (
    <div className="storefront-shop-filter-layer">
      <button
        type="button"
        className="storefront-shop-filter-backdrop"
        aria-label="Close filters"
        onClick={requestClose}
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
          <button
            type="button"
            onClick={requestClose}
            aria-label="Close filters"
          >
            ×
          </button>
        </div>
        <FilterPanel data={data} prefix="mobile" onFilter={onFilter} />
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
  const canonicalParams = useMemo(
    () => canonicalShopParams(new URLSearchParams(queryKey)),
    [queryKey]
  );
  const canonicalKey = canonicalParams.toString();
  const data = requestState.data ?? EMPTY_DATA;
  const loading = requestState.key !== canonicalKey;
  const error = requestState.key === canonicalKey ? requestState.error : "";

  useEffect(() => {
    if (queryKey !== canonicalKey) {
      setSearchParams(canonicalParams, { replace: true });
      return undefined;
    }
    let active = true;
    storefrontApi.getProducts(paramsObject(canonicalParams)).then(
      (result) => {
        if (active)
          setRequestState({ key: canonicalKey, data: result, error: "" });
      },
      (requestError) => {
        if (active)
          setRequestState({
            key: canonicalKey,
            data: null,
            error: requestError.message,
          });
      }
    );
    return () => {
      active = false;
    };
  }, [canonicalKey, canonicalParams, queryKey, retryCount, setSearchParams]);

  // Memoised so an unrelated re-render -- a fetch settling, say -- cannot
  // restart the search debounce and make its timing depend on network luck.
  const updateFilters = useCallback(
    (changes, { replace = false } = {}) => {
      const next = new URLSearchParams(canonicalParams);
      for (const [name, value] of Object.entries(changes)) {
        if (value === "" || value === null || value === "recommended")
          next.delete(name);
        else next.set(name, value);
      }
      next.delete("page");
      setSearchParams(next, { replace });
    },
    [canonicalParams, setSearchParams]
  );

  const handleSearch = useCallback(
    (q) => updateFilters({ q }, { replace: true }),
    [updateFilters]
  );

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
    <>
      <PageTitle section="Shop" />
      <main id="main" className="storefront-shop">
        <header className="storefront-shop-title">
          <p className="storefront-kicker">THE COLLECTION</p>
          {/* The page shows only the brand, set in script. The heading still
              has to say which page this is, so "Shop" is carried in the
              accessible name through the shared sr-only utility -- a reader
              navigating by heading hears "Shop — Cosmic Beauty", which is
              what the document title says too. */}
          <h1>
            <span className="storefront-sr-only">Shop — </span>
            <span className="storefront-shop-script">Cosmic Beauty</span>
          </h1>
        </header>
        <div className="storefront-shop-toolbar">
          {/* Not keyed on the query it sets: remounting on every debounce
              settle threw the caret out of the field mid-word. */}
          <DebouncedSearch
            initialValue={canonicalParams.get("q") || ""}
            onSearch={handleSearch}
          />
          <CategorySelect
            categories={data.filters.categories}
            selected={canonicalParams.get("category") || ""}
            onChange={(category) => updateFilters({ category })}
          />
          <BrandSelect
            brands={data.filters.brands}
            selected={canonicalParams.get("brand") || ""}
            onChange={(brand) => updateFilters({ brand })}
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
              value={
                canonicalParams.get("sort") || applied.sort || "recommended"
              }
              onChange={(event) => updateFilters({ sort: event.target.value })}
            >
              <option value="recommended">Recommended</option>
              <option value="newest">Newest</option>
              <option value="price-asc">Price: Low to High</option>
              <option value="price-desc">Price: High to Low</option>
              <option value="name">Name: A to Z</option>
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

        <section className="storefront-shop-results">
          {/* Announced but not shown. The visible tally was removed from the
              storefront, but it was also the only thing telling a screen
              reader that a filter or a search had changed the result set, so
              the live region stays and only its paint is dropped. Sighted
              users get the same news from the grid itself, and from the
              loading state below. */}
          <p
            className="storefront-shop-count storefront-sr-only"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {loading
              ? "Loading products…"
              : `${data.pagination.total} ${
                  data.pagination.total === 1 ? "product" : "products"
                }`}
          </p>
          {loading ? (
            <div className="storefront-state storefront-state-loading">
              <span aria-hidden="true" />
              <p>Curating products for you…</p>
            </div>
          ) : null}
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
              {/* The widest grid is four across, so the first four cards are
                  the row that is on screen when the page settles. Lazy-
                  loading those defers the largest thing the viewport shows
                  until after layout, which is the one case the attribute is
                  not meant for. */}
              {data.products.map((product, index) => (
                <StorefrontProductCard
                  key={product.slug}
                  product={product}
                  eager={index < SHOP_EAGER_IMAGE_COUNT}
                />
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
              searchParams={canonicalParams}
            />
          ) : null}
        </section>
      </main>
      {filtersOpen ? (
        <MobileFilterDialog
          data={data}
          onFilter={updateFilters}
          onClose={closeFilters}
        />
      ) : null}
    </>
  );
}
