import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useCart } from "../context/CartContext.jsx";
import CartDrawer from "./CartDrawer.jsx";

function Icon({ name }) {
  const paths = {
    menu: <path d="M4 6h16M4 12h16M4 18h16" />,
    search: (
      <>
        <circle cx="11" cy="11" r="7" />
        <path d="m16 16 4 4" />
      </>
    ),
    instagram: (
      <>
        <rect x="3" y="3" width="18" height="18" rx="5" />
        <circle cx="12" cy="12" r="4" />
        <path d="M17.5 6.5h.01" />
      </>
    ),
    cart: (
      <>
        <path d="M3 4h2l2.2 10.2a2 2 0 0 0 2 1.6h7.8a2 2 0 0 0 2-1.6L20 7H6" />
        <circle cx="10" cy="20" r="1" />
        <circle cx="17" cy="20" r="1" />
      </>
    ),
    close: <path d="m6 6 12 12M18 6 6 18" />,
  };
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {paths[name]}
    </svg>
  );
}

const TOP_LEVEL = [
  "Makeup",
  "Skincare",
  "Haircare",
  "Supplements",
  "Body Care",
];

export default function StorefrontHeader({ categories, brands, instagramUrl }) {
  const { itemCount } = useCart();
  const [open, setOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const menuButtonRef = useRef(null);
  const drawerRef = useRef(null);
  const cartButtonRef = useRef(null);
  const closingRef = useRef(false);

  const close = useCallback(() => {
    if (closingRef.current) return;
    const drawer = drawerRef.current;
    const reduced = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)"
    )?.matches;
    if (!drawer?.animate || reduced) {
      setOpen(false);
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
        setOpen(false);
      });
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const previousOverflow = document.body.style.overflow;
    const menuButton = menuButtonRef.current;
    document.body.style.overflow = "hidden";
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
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
      menuButton?.focus();
    };
  }, [close, open]);
  const closeCart = useCallback(() => setCartOpen(false), []);
  const topCategories = TOP_LEVEL.map((name) =>
    categories.find(
      (category) =>
        !category.parentSlug &&
        category.name.toLowerCase() === name.toLowerCase()
    )
  ).filter(Boolean);

  return (
    <>
      <div className="storefront-announcement">
        IMPORTED FROM THE U.S.A. <span>•</span> AUTHENTIC &amp; GENUINE PRODUCTS
      </div>
      <header className="storefront-header">
        <button
          ref={menuButtonRef}
          type="button"
          className="storefront-icon-button"
          aria-label="Open navigation menu"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          <Icon name="menu" />
        </button>
        <Link
          className="storefront-brand-lockup"
          to="/"
          aria-label="Cosmic Beauty home"
        >
          <span className="storefront-logo-slot" aria-hidden="true" />
          <span>COSMIC BEAUTY</span>
        </Link>
        <nav className="storefront-header-actions" aria-label="Store tools">
          <Link
            className="storefront-icon-button"
            to="/shop"
            aria-label="Search products"
          >
            <Icon name="search" />
          </Link>
          {instagramUrl ? (
            <a
              className="storefront-icon-button storefront-instagram-link"
              href={instagramUrl}
              target="_blank"
              rel="noreferrer"
              aria-label="Cosmic Beauty on Instagram"
            >
              <Icon name="instagram" />
            </a>
          ) : null}
          <button
            ref={cartButtonRef}
            type="button"
            className="storefront-icon-button storefront-cart-link"
            aria-label={`Cart, ${itemCount} items`}
            aria-haspopup="dialog"
            aria-expanded={cartOpen}
            onClick={() => setCartOpen(true)}
          >
            <Icon name="cart" />
            {itemCount ? (
              <span className="storefront-cart-badge">
                {itemCount > 99 ? "99+" : itemCount}
              </span>
            ) : null}
          </button>
        </nav>
      </header>
      {open ? (
        <div className="storefront-menu-layer">
          <button
            className="storefront-menu-backdrop"
            type="button"
            aria-label="Close navigation menu"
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
              <span>MENU</span>
              <button
                type="button"
                className="storefront-icon-button"
                aria-label="Close navigation menu"
                onClick={close}
              >
                <Icon name="close" />
              </button>
            </div>
            <nav aria-label="Main menu">
              <Link to="/" onClick={close}>
                HOME
              </Link>
              <section>
                <h2>SHOP</h2>
                <Link to="/shop" onClick={close}>
                  Shop All
                </Link>
                <Link to="/shop?sort=newest" onClick={close}>
                  New Arrivals
                </Link>
                <Link to="/shop?sort=best-selling" onClick={close}>
                  Best Sellers
                </Link>
              </section>
              {topCategories.map((category) => {
                const children = categories.filter(
                  (item) => item.parentSlug === category.slug
                );
                return (
                  <section key={category.slug}>
                    <h2>
                      <Link
                        to={`/shop?category=${category.slug}`}
                        onClick={close}
                      >
                        {category.name.toUpperCase()}
                      </Link>
                    </h2>
                    {children.map((child) => (
                      <Link
                        key={child.slug}
                        to={`/shop?category=${child.slug}`}
                        onClick={close}
                      >
                        {child.name}
                      </Link>
                    ))}
                  </section>
                );
              })}
              <section>
                <h2>BRANDS</h2>
                {brands.map((brand) => (
                  <Link
                    key={brand.slug}
                    to={`/shop?brand=${brand.slug}`}
                    onClick={close}
                  >
                    {brand.name}
                  </Link>
                ))}
                {!brands.length ? (
                  <Link to="/shop" onClick={close}>
                    Shop All
                  </Link>
                ) : null}
              </section>
              <Link to="/about" onClick={close}>
                ABOUT US
              </Link>
              <Link to="/#contact" onClick={close}>
                CONTACT US
              </Link>
              <Link to="/track-order" onClick={close}>
                TRACK ORDER
              </Link>
            </nav>
          </aside>
        </div>
      ) : null}
      <CartDrawer
        open={cartOpen}
        onClose={closeCart}
        triggerRef={cartButtonRef}
      />
    </>
  );
}
