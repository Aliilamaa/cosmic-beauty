import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { useScrollLock } from "../hooks/useScrollLock.js";
import {
  rootsWithChildren,
  shopPathForCategory,
} from "../utils/storefrontNavigation.js";

/**
 * The small-screen navigation drawer.
 *
 * Its mechanics are the existing ones and are preserved deliberately: focus
 * trap, Escape, focus return to the trigger, body scroll lock, and a close
 * animation that yields to prefers-reduced-motion. That interaction was
 * already the best in the codebase; only its contents change.
 *
 * What changes is hierarchy. Every root and every child used to render flat
 * and fully expanded, which a real catalogue turns into an unreadable wall.
 * Roots are now collapsed disclosures, and the destinations a guest actually
 * needs -- Shop, About, Track Order -- sit above the taxonomy rather than
 * below it.
 */
export default function StorefrontMenuDrawer({
  open,
  onClose,
  triggerRef,
  categories = [],
  brands = [],
}) {
  const drawerRef = useRef(null);
  const closingRef = useRef(false);
  const [expanded, setExpanded] = useState(null);

  const close = useCallback(() => {
    if (closingRef.current) return;
    const drawer = drawerRef.current;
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
        [
          { transform: "translateX(0)", opacity: 1 },
          { transform: "translateX(-100%)", opacity: 0.75 },
        ],
        { duration: 180, easing: "ease-in", fill: "forwards" }
      )
      .finished.catch(() => {})
      .finally(() => {
        closingRef.current = false;
        onClose();
      });
  }, [onClose]);

  /* Shared, counted scroll lock -- see useScrollLock. */
  useScrollLock(open);

  useEffect(() => {
    if (!open) return undefined;
    const trigger = triggerRef?.current;
    const focusable = () =>
      Array.from(
        drawerRef.current?.querySelectorAll("a[href],button:not(:disabled)") ||
          []
      );
    focusable()[0]?.focus();
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      if (!items.length) return;
      const first = items[0];
      const last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      trigger?.focus();
    };
  }, [close, open, triggerRef]);

  if (!open) return null;
  const roots = rootsWithChildren(categories);

  /* Portalled for the same reason CartDrawer now is: rendered inline this
     was a position:fixed layer inside `.storefront-page` (overflow-x: clip),
     which clips fixed descendants to the page's own box in every major
     engine whenever the page is shorter than the viewport. */
  return createPortal(
    /* `storefront-page` repeated here for the same reason as CartDrawer's
       portal: it is the scoping selector for every storefront colour token
       and `.storefront-page`-descendant rule. */
    <div className="storefront-page storefront-menu-layer">
      {/* Hidden from assistive technology and from the tab order: it echoed
          the accessible name of the drawer's own close button, so the drawer
          announced two identical "Close navigation menu" controls. Escape and
          the visible close button are the non-pointer routes out. */}
      <button
        className="storefront-menu-backdrop"
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        /* A native <button> still takes focus on mouse click even with
           tabIndex={-1} -- that is only removed from the Tab sequence.
           An aria-hidden element must never become the focused element,
           which is exactly what "Blocked aria-hidden on an element because
           its descendant retained focus" reports. preventDefault on
           mousedown stops the click-to-focus step without affecting the
           click itself, so `close` still fires normally. */
        onMouseDown={(event) => event.preventDefault()}
        onClick={close}
      />
      <aside
        ref={drawerRef}
        className="storefront-menu-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Main navigation"
      >
        <div className="storefront-menu-heading">
          <span>Menu</span>
          <button
            type="button"
            className="storefront-icon-button"
            aria-label="Close navigation menu"
            onClick={close}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>

        <nav aria-label="Mobile navigation">
          <div className="storefront-menu-primary">
            <Link to="/shop" onClick={close}>
              Shop All
            </Link>
            <Link to="/shop?sort=newest" onClick={close}>
              New Arrivals
            </Link>
            <Link to="/about" onClick={close}>
              About Us
            </Link>
            {/* Guest checkout makes tracking the main post-purchase action,
                so it sits with the primary destinations rather than at the
                bottom of the taxonomy. */}
            <Link to="/track-order" onClick={close}>
              Track Order
            </Link>
          </div>

          {roots.length ? (
            <div className="storefront-menu-group">
              <h2>Categories</h2>
              {roots.map((root) =>
                root.children.length ? (
                  <div className="storefront-menu-accordion" key={root.slug}>
                    <button
                      type="button"
                      aria-expanded={expanded === root.slug}
                      onClick={() =>
                        setExpanded(expanded === root.slug ? null : root.slug)
                      }
                    >
                      {root.name}
                      <span
                        className="storefront-nav-chevron"
                        aria-hidden="true"
                      />
                    </button>
                    {expanded === root.slug ? (
                      <div className="storefront-menu-children">
                        <Link
                          to={shopPathForCategory(root.slug)}
                          onClick={close}
                        >
                          Shop all {root.name}
                        </Link>
                        {root.children.map((child) => (
                          <Link
                            key={child.slug}
                            to={shopPathForCategory(child.slug)}
                            onClick={close}
                          >
                            {child.name}
                          </Link>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <Link
                    key={root.slug}
                    className="storefront-menu-accordion-link"
                    to={shopPathForCategory(root.slug)}
                    onClick={close}
                  >
                    {root.name}
                  </Link>
                )
              )}
            </div>
          ) : null}

          {brands.length ? (
            <div className="storefront-menu-group">
              <div className="storefront-menu-accordion">
                <button
                  type="button"
                  aria-expanded={expanded === "brands"}
                  onClick={() =>
                    setExpanded(expanded === "brands" ? null : "brands")
                  }
                >
                  Brands
                  <span className="storefront-nav-chevron" aria-hidden="true" />
                </button>
                {expanded === "brands" ? (
                  <div className="storefront-menu-children">
                    {brands.map((brand) => (
                      <Link
                        key={brand.slug}
                        to={`/shop?brand=${brand.slug}`}
                        onClick={close}
                      >
                        {brand.name}
                      </Link>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </nav>
      </aside>
    </div>,
    document.body
  );
}
