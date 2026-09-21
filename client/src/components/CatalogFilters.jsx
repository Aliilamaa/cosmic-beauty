import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { CategoryTree, ChevronIcon } from "./CategoryTree.jsx";
import { useCategoryExpansion } from "./useCategoryExpansion.js";
import { buildCategoryTree } from "../utils/storefrontNavigation.js";

export function AdminCategoryPicker({
  categoryId,
  onCategory,
  categories,
  label = "Category",
  emptyLabel = "All categories",
  triggerProps = {},
}) {
  const [open, setOpen] = useState(false),
    [panelRect, setPanelRect] = useState(null),
    containerRef = useRef(null),
    panelRef = useRef(null),
    panelFocusedRef = useRef(false),
    triggerRef = useRef(null),
    controlId = useId();
  /* Declared separately rather than continuing the comma chain above: the
     memoized values depend on each other, and chaining them defeats the
     compiler's ability to preserve the memoization it can otherwise keep. */
  const treeCategories = useMemo(
    () =>
      categories.map((category) => ({
        ...category,
        slug: category.id,
        parentSlug: category.parentId || null,
      })),
    [categories]
  );
  const tree = useMemo(
    () => buildCategoryTree(treeCategories),
    [treeCategories]
  );
  const [expanded, toggle] = useCategoryExpansion(treeCategories, categoryId);
  const selectedPath = useMemo(() => {
    const byId = new Map(categories.map((category) => [category.id, category])),
      names = [],
      seen = new Set();
    let category = byId.get(categoryId);
    while (category && !seen.has(category.id)) {
      seen.add(category.id);
      names.unshift(category.name);
      category = byId.get(category.parentId);
    }
    return names.join(" › ");
  }, [categories, categoryId]);

  /* The panel is portalled to document.body (below) rather than positioned
     relative to the trigger in place, because every place this control is
     used lives inside a scrollable ancestor (a dialog body, an editor card
     grid): `overflow: auto`/`hidden` on that ancestor clips an
     absolutely-positioned popover even at a high z-index, which is why the
     dropdown appeared not to open at all in manual testing. Measuring the
     trigger's viewport rect and rendering with `position: fixed` escapes
     that clipping the same way every other portalled Admin popover does. */
  useLayoutEffect(() => {
    if (!open) return undefined;
    const updateRect = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (rect) setPanelRect(rect);
    };
    updateRect();
    window.addEventListener("resize", updateRect);
    window.addEventListener("scroll", updateRect, true);
    return () => {
      window.removeEventListener("resize", updateRect);
      window.removeEventListener("scroll", updateRect, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const closeWithEscape = (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      },
      closeFromOutside = (event) => {
        if (
          !containerRef.current?.contains(event.target) &&
          !panelRef.current?.contains(event.target)
        )
          setOpen(false);
      };
    document.addEventListener("keydown", closeWithEscape);
    document.addEventListener("pointerdown", closeFromOutside);
    return () => {
      document.removeEventListener("keydown", closeWithEscape);
      document.removeEventListener("pointerdown", closeFromOutside);
    };
  }, [open]);

  /* Moving focus into the panel is what makes it reachable at all when the
     control is used inside the New Product drawer: the drawer's Tab trap only
     cycles nodes inside its own DOM subtree, and this panel is portalled out
     to document.body, so tabbing from the trigger skips straight past it. */
  useEffect(() => {
    if (!open) {
      panelFocusedRef.current = false;
      return;
    }
    /* Once per opening, not once per measurement: panelRect is a fresh object
       on every scroll/resize reposition, and re-focusing on each of those
       would yank the caret back to the top of the panel while scrolling. */
    if (!panelRect || panelFocusedRef.current) return;
    panelFocusedRef.current = true;
    panelRef.current?.querySelector("button")?.focus();
  }, [open, panelRect]);

  function selectCategory(value) {
    onCategory(value);
    setOpen(false);
    triggerRef.current?.focus();
  }

  /* React replays events from a portal through the React tree, so an Escape
     or Tab raised in here would otherwise reach the drawer's own dialog
     handler and close the whole drawer / bounce focus back into it. Handled
     locally, and stopped here. */
  function keyDown(event) {
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (event.key !== "Tab" || !panelRef.current?.contains(event.target))
      return;
    const controls = [
      ...panelRef.current.querySelectorAll("button:not([disabled])"),
    ];
    if (!controls.length) return;
    event.stopPropagation();
    const first = controls[0],
      last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const below = panelRect ? window.innerHeight - panelRect.bottom - 12 : 0;
  const above = panelRect ? panelRect.top - 12 : 0;
  const opensAbove = below < 160 && above > below;

  return (
    <div
      className="catalog-category-filter"
      ref={containerRef}
      onKeyDown={keyDown}
    >
      <span id={`${controlId}-label`}>{label}</span>
      <button
        ref={triggerRef}
        type="button"
        className="catalog-category-trigger"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? `${controlId}-panel` : undefined}
        aria-labelledby={`${controlId}-label ${controlId}-value`}
        {...triggerProps}
        onClick={() => setOpen((current) => !current)}
      >
        <span id={`${controlId}-value`}>
          {categoryId ? selectedPath || "Selected category" : emptyLabel}
        </span>
        <ChevronIcon
          className={`catalog-category-chevron${open ? " is-open" : ""}`}
        />
      </button>
      {open && panelRect
        ? createPortal(
            <div
              ref={panelRef}
              id={`${controlId}-panel`}
              className="catalog-category-panel"
              aria-label={label}
              style={{
                position: "fixed",
                top: opensAbove ? panelRect.top - 4 : panelRect.bottom + 4,
                maxHeight: Math.max(
                  0,
                  Math.min(320, opensAbove ? above : below)
                ),
                transform: opensAbove ? "translateY(-100%)" : undefined,
                left: panelRect.left,
                width: panelRect.width,
                /* Above both --z-drawer (300) and --z-modal (400): this
                   control is used inside the New Product drawer and, via
                   ProductBasicsForm, must still out-stack it once portalled
                   to document.body as a sibling of the drawer's own portal. */
                zIndex: 450,
              }}
            >
              <button
                type="button"
                className="catalog-category-all"
                aria-current={!categoryId ? "true" : undefined}
                onClick={() => selectCategory("")}
              >
                {emptyLabel}
              </button>
              <CategoryTree
                nodes={tree}
                selected={categoryId}
                expanded={expanded}
                onToggle={toggle}
                onSelect={selectCategory}
                depth={0}
                isSelectable={(node) => node.selectable !== false}
              />
            </div>,
            document.body
          )
        : null}
    </div>
  );
}

export function AdminBrandPicker({
  brandId,
  onBrand,
  brands,
  label = "Brand",
  emptyLabel = "All brands",
}) {
  const [open, setOpen] = useState(false),
    [panelRect, setPanelRect] = useState(null),
    containerRef = useRef(null),
    panelRef = useRef(null),
    panelFocusedRef = useRef(false),
    triggerRef = useRef(null),
    controlId = useId(),
    selectedBrand = brands.find((brand) => brand.id === brandId);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const updateRect = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (rect)
        setPanelRect({
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          width: rect.width,
        });
    };
    updateRect();
    window.addEventListener("resize", updateRect);
    window.addEventListener("scroll", updateRect, true);
    return () => {
      window.removeEventListener("resize", updateRect);
      window.removeEventListener("scroll", updateRect, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const closeWithEscape = (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      },
      closeFromOutside = (event) => {
        if (
          !containerRef.current?.contains(event.target) &&
          !panelRef.current?.contains(event.target)
        )
          setOpen(false);
      };
    document.addEventListener("keydown", closeWithEscape);
    document.addEventListener("pointerdown", closeFromOutside);
    return () => {
      document.removeEventListener("keydown", closeWithEscape);
      document.removeEventListener("pointerdown", closeFromOutside);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      panelFocusedRef.current = false;
      return;
    }
    if (!panelRect || panelFocusedRef.current) return;
    panelFocusedRef.current = true;
    const selected = panelRef.current?.querySelector('[aria-selected="true"]');
    (selected ?? panelRef.current?.querySelector("button"))?.focus();
  }, [open, panelRect]);

  function selectBrand(value) {
    onBrand(value);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function panelKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const options = [...panelRef.current.querySelectorAll("button")],
      current = options.indexOf(document.activeElement);
    if (!options.length) return;
    event.preventDefault();
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? options.length - 1
          : event.key === "ArrowDown"
            ? (current + 1) % options.length
            : (current - 1 + options.length) % options.length;
    options[next].focus();
  }

  const panelStyle = (() => {
    if (!panelRect) return null;
    const gap = 4,
      viewportEdge = 8,
      below = window.innerHeight - panelRect.bottom - gap - viewportEdge,
      above = panelRect.top - gap - viewportEdge,
      opensAbove = below < 160 && above > below,
      available = opensAbove ? above : below;
    return {
      position: "fixed",
      top: opensAbove ? panelRect.top - gap : panelRect.bottom + gap,
      left: panelRect.left,
      width: panelRect.width,
      maxHeight: Math.max(80, Math.min(320, available)),
      transform: opensAbove ? "translateY(-100%)" : undefined,
      zIndex: 450,
    };
  })();

  return (
    <div className="catalog-category-filter" ref={containerRef}>
      <span id={`${controlId}-label`}>{label}</span>
      <button
        ref={triggerRef}
        type="button"
        className="catalog-category-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${controlId}-panel` : undefined}
        aria-labelledby={`${controlId}-label ${controlId}-value`}
        onClick={() => setOpen((current) => !current)}
      >
        <span id={`${controlId}-value`}>
          {selectedBrand?.name ?? emptyLabel}
        </span>
        <ChevronIcon
          className={`catalog-category-chevron${open ? " is-open" : ""}`}
        />
      </button>
      {open && panelStyle
        ? createPortal(
            <div
              ref={panelRef}
              id={`${controlId}-panel`}
              className="catalog-category-panel catalog-brand-panel"
              role="listbox"
              aria-label={label}
              style={panelStyle}
              onKeyDown={panelKeyDown}
            >
              <button
                type="button"
                role="option"
                className="catalog-category-all catalog-brand-option"
                aria-selected={!brandId}
                onClick={() => selectBrand("")}
              >
                {emptyLabel}
              </button>
              {brands.map((brand) => (
                <button
                  key={brand.id}
                  type="button"
                  role="option"
                  className="catalog-category-all catalog-brand-option"
                  aria-selected={brand.id === brandId}
                  onClick={() => selectBrand(brand.id)}
                >
                  {brand.name}
                </button>
              ))}
            </div>,
            document.body
          )
        : null}
    </div>
  );
}

export default function CatalogFilters({
  search,
  onSearch,
  searchPlaceholder = "Name or SKU",
  status = "",
  onStatus,
  categoryId = "",
  onCategory,
  categories = [],
  brandId = "",
  onBrand,
  brands = [],
  featured = "",
  onFeatured,
  stockState = "",
  onStockState,
}) {
  return (
    <div className="catalog-filters">
      <label>
        Search
        <input
          type="search"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder={searchPlaceholder}
        />
      </label>
      {onStatus ? (
        <label>
          Status
          <select value={status} onChange={(e) => onStatus(e.target.value)}>
            <option value="">Draft and Active (default)</option>
            <option value="draft">Draft</option>
            <option value="active">Active</option>
            <option value="archived">Archived</option>
          </select>
        </label>
      ) : null}
      {onCategory ? (
        <AdminCategoryPicker
          categoryId={categoryId}
          onCategory={onCategory}
          categories={categories}
        />
      ) : null}
      {onBrand ? (
        <label>
          Brand
          <select
            value={brandId}
            onChange={(event) => onBrand(event.target.value)}
          >
            <option value="">All brands</option>
            {brands.map((brand) => (
              <option key={brand.id} value={brand.id}>
                {brand.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {onFeatured ? (
        <label>
          Featured
          <select
            value={featured}
            onChange={(event) => onFeatured(event.target.value)}
          >
            <option value="">All products</option>
            <option value="true">Featured</option>
            <option value="false">Not featured</option>
          </select>
        </label>
      ) : null}
      {onStockState ? (
        <label>
          Stock
          <select
            value={stockState}
            onChange={(event) => onStockState(event.target.value)}
          >
            <option value="">All stock states</option>
            <option value="in_stock">Available</option>
            <option value="low_stock">Low stock</option>
            <option value="sold_out">Sold out</option>
          </select>
        </label>
      ) : null}
    </div>
  );
}
