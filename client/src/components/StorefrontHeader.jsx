import { useCallback, useId, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useCart } from "../context/CartContext.jsx";
import logoMark from "../assets/branding/cosmic-beauty-mark.png";
import BrandWordmark from "./BrandWordmark.jsx";
import CartDrawer from "./CartDrawer.jsx";
import SearchOverlay from "./SearchOverlay.jsx";
import StorefrontMenuDrawer from "./StorefrontMenuDrawer.jsx";
import StorefrontNav from "./StorefrontNav.jsx";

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
  };
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {paths[name]}
    </svg>
  );
}

/**
 * The storefront header.
 *
 * Two rows. The utility row carries Track Order and, when approved content
 * exists, an announcement -- it scrolls away, so the sticky height stays
 * small. The main row sticks: navigation, wordmark and the cart remain
 * reachable however far down a grid the customer has scrolled, which is
 * exactly what a non-sticky header cost them before.
 *
 * Which navigation renders is a CSS decision across four ranges rather than a
 * JavaScript one, so there is no layout that only works at an example width
 * and no viewport listener to get wrong. Both navigations are in the markup;
 * the range decides which is shown.
 */
export default function StorefrontHeader({
  categories = [],
  brands = [],
  instagramUrl,
  announcement = null,
}) {
  const { itemCount } = useCart();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  /* Shop has its own search field, with a draft/apply flow the header's
     suggest-as-you-type panel would only duplicate and contradict. Every
     other storefront route keeps the header search unchanged. */
  const searchInHeader = pathname !== "/shop";
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const menuButtonRef = useRef(null);
  const searchButtonRef = useRef(null);
  const cartButtonRef = useRef(null);
  const searchPanelId = `${useId()}-search`;

  // Adjusted during render, not in an effect: an open panel is an answer to
  // the page it was opened on. This also closes it on the way into Shop,
  // where the trigger no longer exists to close it with.
  const [lastPathname, setLastPathname] = useState(pathname);
  if (lastPathname !== pathname) {
    setLastPathname(pathname);
    if (searchOpen) setSearchOpen(false);
  }

  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const closeSearch = useCallback(() => setSearchOpen(false), []);
  const closeCart = useCallback(() => setCartOpen(false), []);

  return (
    <>
      {/* Rendered only when configured announcement content exists. Track
          Order has moved into the action cluster, so without this guard the
          row would be a blank 44px strip on every page. The capability is
          kept intact for when approved copy arrives; none is invented. */}
      {announcement ? (
        <div className="storefront-utility">
          <div className="storefront-utility-inner">
            <p className="storefront-announcement">{announcement}</p>
          </div>
        </div>
      ) : null}

      <header className="storefront-header">
        <div className="storefront-header-inner">
          <div className="storefront-header-lead">
            <button
              ref={menuButtonRef}
              type="button"
              className="storefront-icon-button storefront-menu-button"
              aria-label="Open navigation menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(true)}
            >
              <Icon name="menu" />
            </button>
            {/* Decorative: the wordmark beside it is the home link and
                carries the brand name, so a second "Cosmic Beauty" here
                would only be repeated to a screen reader. */}
            <span className="storefront-header-logo-slot">
              <img
                className="storefront-header-logo"
                src={logoMark}
                alt=""
                width="409"
                height="512"
              />
            </span>
            {/* One landmark, two layouts: the range decides which is
                shown, so there is no viewport listener to get wrong and no
                duplicate "Main navigation" for a screen reader to announce. */}
            <nav className="storefront-nav-landmark" aria-label="Main">
              <StorefrontNav categories={categories} />
              <StorefrontNav categories={categories} compact />
            </nav>
            <BrandWordmark />
          </div>

          <div className="storefront-header-actions">
            {/* A disclosure, so the trigger toggles and aria-expanded is the
                truth rather than a one-way flag. */}
            {searchInHeader ? (
              <button
                ref={searchButtonRef}
                type="button"
                className="storefront-icon-button"
                aria-label="Search products"
                aria-expanded={searchOpen}
                aria-controls={searchPanelId}
                onClick={() => setSearchOpen((current) => !current)}
              >
                <Icon name="search" />
              </button>
            ) : null}
            {/* Only rendered when the store actually has a configured
                destination -- no social account is assumed. The label is
                spelled out beside the glyph: the icon alone said "Instagram",
                not "you can message us here". The accessible name contains the
                visible words, so the spoken and printed control agree. */}
            {instagramUrl ? (
              <a
                className="storefront-track-link storefront-instagram-link"
                href={instagramUrl}
                target="_blank"
                rel="noreferrer"
                aria-label="DM us on Instagram"
              >
                <Icon name="instagram" />
                <span>DM US</span>
              </a>
            ) : null}
            {/* Text, not an invented glyph: nothing conventional signifies
                order tracking, and an unlabelled icon would be a guess at
                the one moment a guest most needs to be certain. It sits
                beside the cart, which keeps the far-right anchor. */}
            <button
              type="button"
              className="storefront-track-link"
              onClick={() => navigate("/track-order")}
            >
              Track Order
            </button>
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
          </div>
        </div>

        {/* Inside the header on purpose: the header is the disclosure's
            containing block, so the panel stays anchored to the bar at any
            scroll position without a fixed layer covering the page. */}
        {searchInHeader ? (
          <SearchOverlay
            open={searchOpen}
            onClose={closeSearch}
            triggerRef={searchButtonRef}
            panelId={searchPanelId}
          />
        ) : null}
      </header>

      <StorefrontMenuDrawer
        open={menuOpen}
        onClose={closeMenu}
        triggerRef={menuButtonRef}
        categories={categories}
        brands={brands}
      />
      <CartDrawer
        open={cartOpen}
        onClose={closeCart}
        triggerRef={cartButtonRef}
      />
    </>
  );
}
