import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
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

function CategoryColumns({ roots, onNavigate }) {
  return (
    <div className="storefront-nav-columns">
      {roots.map((root) => (
        <div className="storefront-nav-column" key={root.slug}>
          <Link
            className="storefront-nav-column-heading"
            to={shopPathForCategory(root.slug)}
            onClick={onNavigate}
          >
            {root.name}
          </Link>
          {root.children.length ? (
            <ul>
              {root.children.map((child) => (
                <li key={child.slug}>
                  <Link
                    to={shopPathForCategory(child.slug)}
                    onClick={onNavigate}
                  >
                    {child.name}
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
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
 * A panel shows a root's immediate children only. Deeper categories are not
 * removed from anything -- the taxonomy keeps its full depth and Shop filters
 * it recursively. "Shop all" is the door to what the header does not list.
 */
export default function StorefrontNav({ categories = [], compact = false }) {
  const [openKey, setOpenKey] = useState(null);
  const navRef = useRef(null);
  const triggerRefs = useRef(new Map());
  const baseId = useId();
  const { key: locationKey } = useLocation();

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
  const onNavigate = () => setOpenKey(null);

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
      <NavLink className="storefront-nav-link" to="/shop" end>
        Shop
      </NavLink>

      {/* Compact desktop folds the whole taxonomy into one disclosure so the
          wordmark and the actions keep their room. */}
      {compact && roots.length ? (
        <Disclosure {...disclosureProps("categories")} label="Categories">
          <CategoryColumns roots={roots} onNavigate={onNavigate} />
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
                  <ul>
                    {root.children.map((child) => (
                      <li key={child.slug}>
                        <Link
                          to={shopPathForCategory(child.slug)}
                          onClick={onNavigate}
                        >
                          {child.name}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
                <Link
                  className="storefront-nav-shop-all"
                  to={shopPathForCategory(root.slug)}
                  onClick={onNavigate}
                >
                  Shop all {root.name}
                </Link>
              </div>
            </Disclosure>
          ) : (
            <NavLink
              key={root.slug}
              className="storefront-nav-link"
              to={shopPathForCategory(root.slug)}
            >
              {root.name}
            </NavLink>
          )
        )}

      {!compact && overflow.length ? (
        <Disclosure {...disclosureProps("more")} label="More">
          <CategoryColumns roots={overflow} onNavigate={onNavigate} />
        </Disclosure>
      ) : null}

      <NavLink className="storefront-nav-link" to="/about">
        About Us
      </NavLink>
    </div>
  );
}
