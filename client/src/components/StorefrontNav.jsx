import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { CategoryTree } from "./CategoryTree.jsx";
import { useCategoryExpansion } from "./useCategoryExpansion.js";
import {
  rootsWithChildren,
  shopPathForCategory,
  splitRootsForBar,
} from "../utils/storefrontNavigation.js";

/** One category disclosure: a trigger plus the panel it controls. */
function Disclosure({
  id,
  label,
  panelId,
  expanded,
  onToggle,
  registerTrigger,
  children,
}) {
  return (
    <div className="storefront-nav-item">
      <button
        ref={registerTrigger}
        type="button"
        className="storefront-nav-trigger"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => onToggle(id)}
      >
        {label}
        <span className="storefront-nav-chevron" aria-hidden="true" />
      </button>
      {expanded ? (
        <div id={panelId} className="storefront-nav-panel">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A root's subtree inside a panel column: the root's own name as a heading,
 * then its immediate children collapsed -- deeper levels disclose on click
 * via the shared CategoryTree, the same collapsed-tree Shop's own category
 * filter uses, so a large taxonomy can never dump every descendant into one
 * flat panel.
 */
function CategoryColumns({ roots, onSelect, current, expanded, onToggle }) {
  return (
    <div className="storefront-nav-columns">
      {roots.map((root) => (
        <div className="storefront-nav-column" key={root.slug}>
          <button
            type="button"
            className="storefront-nav-category storefront-nav-column-heading"
            aria-current={current === root.slug ? "true" : undefined}
            onClick={() => onSelect(root.slug)}
          >
            {root.name}
          </button>
          <CategoryTree
            nodes={root.children}
            selected={current}
            expanded={expanded}
            onToggle={onToggle}
            onSelect={onSelect}
            depth={0}
          />
        </div>
      ))}
    </div>
  );
}

/**
 * Persistent storefront navigation for tablet-and-up.
 *
 * Categories are disclosed on click, never on hover, so the menu is operable
 * by keyboard and touch on equal terms. Exactly one disclosure is open at a
 * time; Escape and outside interaction close it and hand focus back to the
 * trigger; a route change closes it too, because the panel that opened it no
 * longer describes where the customer is.
 *
 * A panel shows a root's immediate children only; a child with its own
 * children carries a chevron that discloses them in place, recursively, so
 * a deep taxonomy never dumps every descendant into one flat panel. Every
 * category is a button driving Shop's own `?category=` filter through
 * useNavigate -- there is no second filtering mechanism in the header.
 */
export default function StorefrontNav({ categories = [], compact = false }) {
  const [openKey, setOpenKey] = useState(null);
  const navRef = useRef(null);
  const triggerRefs = useRef(new Map());
  const baseId = useId();
  const navigate = useNavigate();
  const { key: locationKey, pathname, search } = useLocation();
  const onShop = pathname === "/shop";
  const currentCategory = onShop
    ? new URLSearchParams(search).get("category")
    : null;
  // The same collapsed-tree expansion Shop's own category filter uses --
  // shared rather than reimplemented, so both surfaces read one taxonomy
  // the same way. Slugs are unique across the whole tree, so one Set can
  // back every open panel without them colliding.
  const [expandedCategories, toggleCategory] = useCategoryExpansion(
    categories,
    currentCategory
  );

  // Adjusting state during render rather than in an effect: navigating is a
  // new question, so the open panel is no longer an answer to it.
  const [lastLocationKey, setLastLocationKey] = useState(locationKey);
  if (lastLocationKey !== locationKey) {
    setLastLocationKey(locationKey);
    setOpenKey(null);
  }

  const close = useCallback((restoreFocusTo) => {
    setOpenKey(null);
    if (restoreFocusTo) triggerRefs.current.get(restoreFocusTo)?.focus();
  }, []);

  useEffect(() => {
    if (!openKey) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close(openKey);
    };
    const onPointerDown = (event) => {
      if (!navRef.current?.contains(event.target)) setOpenKey(null);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [close, openKey]);

  const roots = rootsWithChildren(categories);
  const { inline, overflow } = compact
    ? { inline: [], overflow: roots }
    : splitRootsForBar(roots);

  const registerTrigger = (key) => (node) => {
    if (node) triggerRefs.current.set(key, node);
    else triggerRefs.current.delete(key);
  };
  const toggle = (id) => setOpenKey((current) => (current === id ? null : id));
  const selectCategory = (slug) => {
    setOpenKey(null);
    navigate(shopPathForCategory(slug));
  };

  const disclosureProps = (id) => ({
    id,
    panelId: `${baseId}-${id}`,
    expanded: openKey === id,
    onToggle: toggle,
    registerTrigger: registerTrigger(id),
  });

  return (
    <div
      ref={navRef}
      className={`storefront-nav ${compact ? "is-compact" : "is-full"}`}
    >
      {/* Internal destinations are buttons here on purpose -- see the
          storefront control rule. aria-current carries what NavLink's active
          class used to say, so the marker survives the change. */}
      <button
        type="button"
        className={`storefront-nav-link${
          onShop && !currentCategory ? " active" : ""
        }`}
        aria-current={onShop && !currentCategory ? "page" : undefined}
        onClick={() => navigate("/shop")}
      >
        Shop
      </button>

      {/* Compact desktop folds the whole taxonomy into one disclosure so the
          wordmark and the actions keep their room. */}
      {compact && roots.length ? (
        <Disclosure {...disclosureProps("categories")} label="Categories">
          <CategoryColumns
            roots={roots}
            onSelect={selectCategory}
            current={currentCategory}
            expanded={expandedCategories}
            onToggle={toggleCategory}
          />
        </Disclosure>
      ) : null}

      {!compact &&
        inline.map((root) =>
          root.children.length ? (
            <Disclosure
              key={root.slug}
              {...disclosureProps(root.slug)}
              label={root.name}
            >
              <div className="storefront-nav-columns">
                <div className="storefront-nav-column">
                  <CategoryTree
                    nodes={root.children}
                    selected={currentCategory}
                    expanded={expandedCategories}
                    onToggle={toggleCategory}
                    onSelect={selectCategory}
                    depth={0}
                  />
                </div>
                <button
                  type="button"
                  className="storefront-nav-shop-all"
                  aria-current={
                    currentCategory === root.slug ? "true" : undefined
                  }
                  onClick={() => selectCategory(root.slug)}
                >
                  Shop all {root.name}
                </button>
              </div>
            </Disclosure>
          ) : (
            <button
              key={root.slug}
              type="button"
              className={`storefront-nav-link${
                currentCategory === root.slug ? " active" : ""
              }`}
              aria-current={currentCategory === root.slug ? "page" : undefined}
              onClick={() => selectCategory(root.slug)}
            >
              {root.name}
            </button>
          )
        )}

      {!compact && overflow.length ? (
        <Disclosure {...disclosureProps("more")} label="More">
          <CategoryColumns
            roots={overflow}
            onSelect={selectCategory}
            current={currentCategory}
            expanded={expandedCategories}
            onToggle={toggleCategory}
          />
        </Disclosure>
      ) : null}

      <button
        type="button"
        className={`storefront-nav-link${pathname === "/about" ? " active" : ""}`}
        aria-current={pathname === "/about" ? "page" : undefined}
        onClick={() => navigate("/about")}
      >
        About Us
      </button>
    </div>
  );
}
