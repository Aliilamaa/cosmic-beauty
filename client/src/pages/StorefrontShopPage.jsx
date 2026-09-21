import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { CategoryTree, ChevronIcon } from "../components/CategoryTree.jsx";
import { useCategoryExpansion } from "../components/useCategoryExpansion.js";
import PageTitle from "../components/PageTitle.jsx";
import StorefrontProductCard from "../components/StorefrontProductCard.jsx";
import { useScrollLock } from "../hooks/useScrollLock.js";
import * as storefrontApi from "../services/storefrontApi.js";
import { buildCategoryTree } from "../utils/storefrontNavigation.js";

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
/* Sorting is a price control now. The server still accepts the sorts it
   always did, so an old bookmark is not an error -- but a value the select
   cannot represent would leave the control lying about the order on screen,
   so anything outside this set is dropped on the way in and the listing
   falls back to the server's default order. */
const SUPPORTED_SORTS = new Set(["price-asc", "price-desc"]);

function canonicalShopParams(searchParams) {
  const canonical = new URLSearchParams();
  for (const key of SHOP_QUERY_KEYS) {
    const values = searchParams.getAll(key);
    if (!values.length) continue;
    const value = values.at(-1);
    if (key === "sort" && !SUPPORTED_SORTS.has(value)) continue;
    canonical.set(key, value);
  }
  return canonical;
}

function paramsObject(searchParams) {
  return Object.fromEntries(searchParams.entries());
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="11" cy="11" r="7" />
      <path d="m16 16 4 4" />
    </svg>
  );
}

/**
 * Closes an open popover on Escape or on a pointerdown outside it.
 *
 * Escape and an outside click are different events for the caller: losing
 * focus to a page click should not fight the click, but Escape is a request
 * to return to the control that opened the panel. `onDismiss` receives which
 * one happened so CategoryDropdown and BrandDropdown can refocus only then.
 */
function useOutsideDismiss(containerRef, active, onDismiss) {
  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onDismiss("escape");
    };
    const onPointerDown = (event) => {
      if (!containerRef.current?.contains(event.target)) onDismiss("outside");
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [active, containerRef, onDismiss]);
}

/**
 * Shop's search field: a draft the customer edits, and an applied query.
 *
 * Typing asks the server nothing. The query is applied on submit -- the
 * button, or Enter, which a real <form> gives for free -- so a phrase is
 * searched once, when it is finished, instead of once per pause in typing.
 */
function ShopSearch({ appliedQuery, onSearch }) {
  const [draft, setDraft] = useState(appliedQuery);
  const inputRef = useRef(null);
  // The applied query is the field's reset signal: clearing the search from
  // anywhere else empties the field, and submitting simply agrees with what
  // the field already shows. Adjusted during render rather than in an effect
  // so no intermediate frame shows the stale text.
  const [lastApplied, setLastApplied] = useState(appliedQuery);
  if (lastApplied !== appliedQuery) {
    setLastApplied(appliedQuery);
    setDraft(appliedQuery);
  }

  // input[type=search]'s native clear (x) control fires the platform
  // "search" DOM event with an empty value. React has no synthetic prop for
  // it (an onSearch prop is silently dropped), so it is wired directly as a
  // native listener. This event is what distinguishes the x from an
  // ordinary backspace-to-empty, which reaches only onChange and must NOT
  // search yet -- the x is the one search interaction meant to apply
  // immediately, without another press of Search.
  useEffect(() => {
    const node = inputRef.current;
    if (!node) return undefined;
    const handleNativeClear = (event) => {
      if (event.target.value === "") onSearch("");
    };
    node.addEventListener("search", handleNativeClear);
    return () => node.removeEventListener("search", handleNativeClear);
  }, [onSearch]);

  return (
    <form
      className="storefront-shop-search"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        // Trimming belongs to the request, not to the visible field.
        onSearch(draft.trim());
      }}
    >
      <label htmlFor="storefront-shop-search-input">Search products</label>
      <div className="storefront-shop-search-field">
        <input
          ref={inputRef}
          id="storefront-shop-search-input"
          type="search"
          maxLength="100"
          value={draft}
          placeholder="Search products, brands, or categories"
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" aria-label="Search products">
          <SearchIcon />
          <span aria-hidden="true">Search</span>
        </button>
      </div>
    </form>
  );
}

function CategoryFilter({ categories, selected, onChange, idPrefix }) {
  const tree = useMemo(() => buildCategoryTree(categories), [categories]);
  const [expanded, toggle] = useCategoryExpansion(categories, selected);
  const selectedName =
    categories.find((category) => category.slug === selected)?.name ??
    "All categories";
  return (
    <div className="storefront-category-filter">
      <p className="storefront-category-filter-label" id={`${idPrefix}-label`}>
        Category
      </p>
      <button
        type="button"
        className="storefront-category-current"
        onClick={() => onChange("")}
        disabled={!selected}
      >
        {selected ? `${selectedName} — show all` : selectedName}
      </button>
      <CategoryTree
        nodes={tree}
        selected={selected}
        expanded={expanded}
        onToggle={toggle}
        onSelect={onChange}
        depth={0}
      />
    </div>
  );
}

/**
 * Category, as a button-triggered popover in the toolbar rather than a
 * permanent rail -- the tree itself (CategoryTree, useCategoryExpansion) is
 * the same one the mobile drawer uses, so there is still one hierarchy
 * mechanism, just two places that open it.
 */
function CategoryDropdown({ categories, selected, onChange }) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);
  const triggerRef = useRef(null);
  const tree = useMemo(() => buildCategoryTree(categories), [categories]);
  const [expanded, toggle] = useCategoryExpansion(categories, selected);
  const selectedName =
    categories.find((category) => category.slug === selected)?.name ??
    "All categories";

  const close = useCallback((reason) => {
    setOpen(false);
    if (reason === "escape") triggerRef.current?.focus();
  }, []);
  useOutsideDismiss(containerRef, open, close);

  const handleSelect = (slug) => {
    onChange(slug);
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div className="storefront-filter-dropdown" ref={containerRef}>
      <span className="storefront-filter-label" id="shop-category-label">
        Category
      </span>
      <button
        ref={triggerRef}
        type="button"
        className="storefront-filter-trigger"
        aria-haspopup="true"
        aria-expanded={open}
        aria-labelledby="shop-category-label shop-category-value"
        onClick={() => setOpen((current) => !current)}
      >
        <span id="shop-category-value">{selectedName}</span>
        <ChevronIcon
          className={`storefront-filter-chevron${open ? " is-open" : ""}`}
        />
      </button>
      {open ? (
        <div className="storefront-filter-popover" aria-label="Category">
          <button
            type="button"
            className="storefront-category-current"
            onClick={() => handleSelect("")}
            disabled={!selected}
          >
            All categories
          </button>
          <CategoryTree
            nodes={tree}
            selected={selected}
            expanded={expanded}
            onToggle={toggle}
            onSelect={handleSelect}
            depth={0}
          />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Brand, as an accessible custom listbox instead of a native <select> --
 * the browser decides which way a native select's options open, which on
 * this layout was opening upward. A popover we position ourselves always
 * opens below the trigger.
 */
function BrandDropdown({ brands, selected, onChange }) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);
  const triggerRef = useRef(null);
  const selectedName =
    brands.find((brand) => brand.slug === selected)?.name ?? "All brands";

  const close = useCallback((reason) => {
    setOpen(false);
    if (reason === "escape") triggerRef.current?.focus();
  }, []);
  useOutsideDismiss(containerRef, open, close);

  const handleSelect = (slug) => {
    onChange(slug);
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div className="storefront-filter-dropdown" ref={containerRef}>
      <span className="storefront-filter-label" id="shop-brand-label">
        Brand
      </span>
      <button
        ref={triggerRef}
        type="button"
        className="storefront-filter-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby="shop-brand-label shop-brand-value"
        onClick={() => setOpen((current) => !current)}
      >
        <span id="shop-brand-value">{selectedName}</span>
        <ChevronIcon
          className={`storefront-filter-chevron${open ? " is-open" : ""}`}
        />
      </button>
      {open ? (
        <ul
          className="storefront-filter-popover storefront-filter-listbox"
          role="listbox"
          aria-label="Brand"
        >
          {/* role="option" sits on the button, the element that is actually
              focusable and clickable -- the ARIA "option" role belongs on
              the interactive node, not on an inert <li> wrapper a pointer or
              assistive tech would never land on. The <li> is
              role="presentation" so it drops out of the accessibility tree
              and the button reads as the listbox's direct option. */}
          <li role="presentation">
            <button
              type="button"
              role="option"
              aria-selected={!selected}
              aria-current={!selected ? "true" : undefined}
              onClick={() => handleSelect("")}
            >
              All brands
            </button>
          </li>
          {brands.map((brand) => (
            <li key={brand.slug} role="presentation">
              <button
                type="button"
                role="option"
                aria-selected={selected === brand.slug}
                aria-current={selected === brand.slug ? "true" : undefined}
                onClick={() => handleSelect(brand.slug)}
              >
                {brand.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function FilterPanel({ data, onFilter, prefix }) {
  const applied = data.appliedFilters;
  return (
    <div className="storefront-filter-panel">
      <CategoryFilter
        categories={data.filters.categories}
        selected={applied.category?.slug || ""}
        idPrefix={`${prefix}-category`}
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
        dialogRef.current?.querySelectorAll(
          "button:not(:disabled),input,select,a[href]"
        ) ?? []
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
  const navigate = useNavigate();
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
        <button
          type="button"
          className="storefront-pagination-action"
          onClick={() => navigate(href(pagination.page - 1))}
        >
          Previous
        </button>
      ) : null}
      {pages.map((page, index) => (
        <span key={page}>
          {index > 0 && page - pages[index - 1] > 1 ? (
            <span aria-hidden="true">…</span>
          ) : null}
          <button
            type="button"
            className="storefront-pagination-action"
            aria-current={page === pagination.page ? "page" : undefined}
            onClick={() => navigate(href(page))}
          >
            {page}
          </button>
        </span>
      ))}
      {pagination.page < pagination.totalPages ? (
        <button
          type="button"
          className="storefront-pagination-action"
          onClick={() => navigate(href(pagination.page + 1))}
        >
          Next
        </button>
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
  // make the filter callbacks identity-unstable for the fields holding them.
  const updateFilters = useCallback(
    (changes, { replace = false } = {}) => {
      const next = new URLSearchParams(canonicalParams);
      for (const [name, value] of Object.entries(changes)) {
        if (value === "" || value === null) next.delete(name);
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

  /* The brand facet is category-aware, so narrowing the category can strip
     the brand the customer had chosen out of the choices. Dropping it here
     -- rather than leaving a selection the control cannot show -- keeps the
     rest of the Shop state exactly as it was. `replace` because this is a
     correction to the navigation that just happened, not a step of its own
     for Back to land on. */
  const appliedBrand = canonicalParams.get("brand") || "";
  const brandFacet = data.filters.brands;
  useEffect(() => {
    if (loading || error || !appliedBrand) return;
    if (brandFacet.some((brand) => brand.slug === appliedBrand)) return;
    updateFilters({ brand: "" }, { replace: true });
  }, [appliedBrand, brandFacet, error, loading, updateFilters]);

  function closeFilters() {
    setFiltersOpen(false);
    window.setTimeout(() => filtersButtonRef.current?.focus(), 0);
  }

  const applied = data.appliedFilters;
  /* Search is not a filter. It has its own field, its own submit, and its
     own reset; putting it in this row was what made "Clear filters" clear a
     query nobody asked it to touch, and made the chip beneath the field a
     second, slower echo of what the field already showed. */
  const chips = [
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
          <ShopSearch
            appliedQuery={canonicalParams.get("q") || ""}
            onSearch={handleSearch}
          />
          <CategoryDropdown
            categories={data.filters.categories}
            selected={canonicalParams.get("category") || ""}
            onChange={(category) => updateFilters({ category })}
          />
          <BrandDropdown
            brands={data.filters.brands}
            selected={appliedBrand}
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
            <span>Sort</span>
            <select
              value={canonicalParams.get("sort") || ""}
              onChange={(event) => updateFilters({ sort: event.target.value })}
            >
              {/* Neutral, and neutral is the default: removing the other
                  sorts is not a reason to start imposing one. Empty means no
                  `sort` param, which is the server's own ordering. */}
              <option value="">Sort by price</option>
              <option value="price-asc">Price: Low to High</option>
              <option value="price-desc">Price: High to Low</option>
            </select>
          </label>
        </div>

        <section className="storefront-shop-results">
          {chips.length ? (
            <div
              className="storefront-filter-chips"
              aria-label="Active filters"
            >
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
                className="storefront-clear-filters"
                onClick={() =>
                  updateFilters({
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
