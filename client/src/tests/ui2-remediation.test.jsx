import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useSearchParams,
} from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CartProvider } from "../context/CartContext.jsx";
import HeroCarousel from "../components/HeroCarousel.jsx";
import StorefrontLayout from "../layouts/StorefrontLayout.jsx";
import StorefrontShopPage from "../pages/StorefrontShopPage.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

/**
 * UI-2 remediation coverage.
 *
 * Each block below corresponds to a defect manual QA found after UI-2 passed
 * automated review. Three of them -- the purple backdrop, the invisible cart
 * close control and the invisible quantity glyphs -- were one root cause: an
 * element-level `button` rule in base.css whose hover state outscored every
 * single-class component rule. The CSS assertions read the stylesheets as
 * text, which is how this repository already tests the design system, because
 * jsdom does not apply the imported sheets.
 */

vi.mock("../services/storefrontApi.js", () => ({
  getLanding: vi.fn(),
  getProducts: vi.fn(),
  validateCart: vi.fn(),
  storefrontImageUrl: (id, rendition, version) =>
    `/images/${id}/${rendition}?v=${version}`,
}));

const read = (relative) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
const BASE = read("../styles/base.css");
const STOREFRONT = read("../styles/storefront.css");

/** Extracts one rule body so an assertion cannot pass on a neighbour's text. */
function rule(css, selector) {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, `missing rule: ${selector}`).toBeGreaterThan(-1);
  const open = css.indexOf("{", start);
  return css.slice(open + 1, css.indexOf("}", open));
}

const category = (name, slug, parentSlug, displayOrder) => ({
  id: slug,
  name,
  slug,
  parentSlug,
  displayOrder,
});
const SHELL = {
  categories: [
    category("Fragrance", "fragrance", null, 0),
    category("Eau de Parfum", "fragrance-edp", "fragrance", 0),
  ],
  brands: [],
  storeDetails: { supportEmail: "help@example.test" },
  publishedPolicySlugs: ["delivery"],
};

const CART_ITEM = { slug: "moon-serum", quantity: 2, selections: [] };
const CART_ROW = {
  index: 0,
  reference: CART_ITEM,
  status: "valid",
  product: { slug: "moon-serum", name: "Moon Serum", primaryImage: null },
  selections: [],
  regularPriceCents: 3000,
  salePriceCents: null,
  unitPriceCents: 3000,
  lineTotalCents: 6000,
  effectiveQuantity: 2,
  quantityAdjusted: false,
  canIncrement: true,
};

function LocationProbe() {
  const { pathname, search } = useLocation();
  return <output aria-label="Location">{pathname + search}</output>;
}

function renderShell() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <CartProvider>
        <Routes>
          <Route element={<StorefrontLayout />}>
            <Route
              path="*"
              element={
                <>
                  <main id="main">
                    <h1>Page content</h1>
                  </main>
                  <LocationProbe />
                </>
              }
            />
          </Route>
        </Routes>
      </CartProvider>
    </MemoryRouter>
  );
}

const openCart = (user) =>
  user.click(screen.getByRole("button", { name: /^Cart, / }));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  storefrontApi.getLanding.mockResolvedValue(SHELL);
  storefrontApi.getProducts.mockResolvedValue({ products: [] });
  storefrontApi.validateCart.mockResolvedValue({
    items: [CART_ROW],
    subtotalCents: 6000,
    allPurchasable: true,
  });
});

/* ------------------------------------------------------------- defect 1 */

describe("hero Shop Now destination", () => {
  const renderHero = (homepage) =>
    render(
      <MemoryRouter>
        <HeroCarousel slides={[]} homepage={homepage} />
      </MemoryRouter>
    );

  it("sends the default SHOP NOW call to action to Shop", () => {
    renderHero(null);
    expect(screen.getByRole("link", { name: "SHOP NOW" })).toHaveAttribute(
      "href",
      "/shop"
    );
  });

  it("honours a configured destination verbatim rather than assuming one", () => {
    // Both directions matter. The label is content and so is the path: the
    // hero must not infer a destination from the words on the button, and it
    // must not hard-code /shop over a legitimately configured value.
    for (const [ctaPath, label] of [
      ["/shop", "SHOP NOW"],
      ["/about", "OUR STORY"],
      ["/", "HOME"],
    ]) {
      const { unmount } = renderHero({
        heading: "COSMIC BEAUTY",
        kicker: null,
        supportingText: null,
        ctaLabel: label,
        ctaPath,
      });
      expect(screen.getByRole("link", { name: label })).toHaveAttribute(
        "href",
        ctaPath
      );
      unmount();
    }
  });
});

describe("Track Order routing stays independent", () => {
  it("reaches /track-order from the navbar and the footer", async () => {
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    const actions = document.querySelector(".storefront-header-actions");
    // A button in the header: internal navigation, driven by useNavigate.
    expect(
      within(actions).getByRole("button", { name: "Track Order" })
    ).toBeVisible();

    const footer = within(screen.getByRole("contentinfo")).getByRole(
      "navigation",
      { name: "Footer navigation" }
    );
    expect(
      within(footer).getByRole("link", { name: "Track Order" })
    ).toHaveAttribute("href", "/track-order");
  });

  it("gives Track Order a full 44px target in the action cluster", () => {
    const link = rule(STOREFRONT, ".storefront-track-link");
    expect(link).toMatch(/min-height:\s*44px/);
    // Reads from the navbar role set, so it stays legible on the plum bar.
    expect(link).toMatch(/color:\s*var\(--nav-text\)/);
  });
});

/* ------------------------------------------------------------- defect 7 */

describe("About Us label", () => {
  it("reads About Us in every shell surface while /about is unchanged", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });

    // Both desktop layouts render; each carries the same label.
    const controls = screen.getAllByRole("button", { name: "About Us" });
    expect(controls.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole("button", { name: "About" })).toBeNull();
    expect(
      within(screen.getByRole("contentinfo")).getByRole("link", {
        name: "About Us",
      })
    ).toHaveAttribute("href", "/about");

    await user.click(
      screen.getByRole("button", { name: "Open navigation menu" })
    );
    const drawer = screen.getByRole("dialog", { name: "Main navigation" });
    expect(
      within(drawer).getByRole("button", { name: "About Us" })
    ).toBeVisible();
  });
});

/* --------------------------------------------------------- defects 3-5 */

describe("global button specificity root cause", () => {
  it("keeps the base hover rule below any component class", () => {
    // (0,0,1) rather than (0,2,1): a component that declares its own
    // background keeps it in every state, including hover.
    expect(BASE).toMatch(/button:where\(:hover:not\(:disabled\)\)\s*\{/);
    expect(BASE).not.toMatch(/\nbutton:hover:not\(:disabled\)\s*\{/);
    // Fixed at the root, not papered over: no button rule reaches for
    // !important. (The reduced-motion block legitimately does, and is not a
    // button rule.)
    expect(rule(BASE, "button")).not.toMatch(/!important/);
    expect(rule(BASE, "button:where(:hover:not(:disabled))")).not.toMatch(
      /!important/
    );
  });
});

describe("cart backdrop", () => {
  it("dims with the shared scrim and never restates it on hover", () => {
    for (const selector of [
      ".storefront-cart-drawer-backdrop",
      ".storefront-menu-backdrop",
    ]) {
      expect(rule(STOREFRONT, selector)).toMatch(
        /background:\s*var\(--scrim\)/
      );
      // Declared explicitly, so no rule elsewhere can paint the viewport.
      expect(rule(STOREFRONT, `${selector}:hover`)).toMatch(
        /background:\s*var\(--scrim\)/
      );
    }
  });

  it("puts both drawer layers on the shared z-index token", () => {
    for (const selector of [
      ".storefront-cart-drawer-layer",
      ".storefront-menu-layer",
    ])
      expect(rule(STOREFRONT, selector)).toMatch(
        /z-index:\s*var\(--z-drawer\)/
      );
  });

  it("hides the backdrop from assistive technology and the tab order", async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([CART_ITEM])
    );
    renderShell();
    await openCart(user);
    await screen.findByRole("dialog", { name: "Your cart" });

    const backdrop = document.querySelector(".storefront-cart-drawer-backdrop");
    expect(backdrop).toHaveAttribute("aria-hidden", "true");
    expect(backdrop).toHaveAttribute("tabindex", "-1");
    // Outside click still closes: the behaviour is intact, only the duplicate
    // accessible name is gone.
    await user.click(backdrop);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Your cart" })).toBeNull()
    );
  });
});

describe("cart close control", () => {
  beforeEach(() => {
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([CART_ITEM])
    );
  });

  it("is the single named control, closes the cart and returns focus", async () => {
    const user = userEvent.setup();
    renderShell();
    const trigger = await screen.findByRole("button", { name: /^Cart, / });
    await user.click(trigger);
    await screen.findByRole("dialog", { name: "Your cart" });

    const closers = screen.getAllByRole("button", { name: "Close cart" });
    expect(closers).toHaveLength(1);
    expect(closers[0]).toHaveFocus();

    await user.click(closers[0]);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Your cart" })).toBeNull()
    );
    expect(trigger).toHaveFocus();
  });

  it("is visible and 44x44 without any interaction", () => {
    const closer = rule(STOREFRONT, ".storefront-cart-drawer > header button");
    // The defect was an inherited white --action-text over a near-white panel.
    expect(closer).toMatch(/color:\s*var\(--text\)/);
    expect(closer).toMatch(/width:\s*44px/);
    expect(closer).toMatch(/height:\s*44px/);
    expect(
      rule(
        STOREFRONT,
        ".storefront-cart-drawer > header button:hover:not(:disabled)"
      )
    ).toMatch(/background:\s*var\(--surface-sunk\)/);
  });
});

describe("cart quantity controls", () => {
  beforeEach(() => {
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([CART_ITEM])
    );
  });

  it("renders both glyphs as readable content, not decoration", async () => {
    const user = userEvent.setup();
    renderShell();
    await openCart(user);
    const drawer = await screen.findByRole("dialog", { name: "Your cart" });

    // The row's product name arrives with cart validation, so wait for it.
    const decrease = await within(drawer).findByRole("button", {
      name: "Decrease Moon Serum quantity",
    });
    const increase = within(drawer).getByRole("button", {
      name: "Increase Moon Serum quantity",
    });
    expect(decrease).toHaveTextContent("−");
    expect(increase).toHaveTextContent("+");
    expect(decrease).not.toHaveAttribute("aria-hidden");
    expect(increase).not.toHaveAttribute("aria-hidden");
  });

  it("declares a resting colour and 44x44 targets, so nothing needs hover", () => {
    const stepper = rule(STOREFRONT, ".storefront-cart-drawer-stepper button");
    expect(stepper).toMatch(/color:\s*var\(--text\)/);
    expect(stepper).toMatch(/min-width:\s*44px/);
    expect(stepper).toMatch(/min-height:\s*44px/);
    // Disabled is dimmed by colour, not by opacity over an invisible glyph.
    expect(
      rule(STOREFRONT, ".storefront-cart-drawer-stepper button:disabled")
    ).toMatch(/color:\s*var\(--disabled-text\)/);
    // The container boundary meets 1.4.11 instead of the old 2.05:1 literal.
    expect(rule(STOREFRONT, ".storefront-cart-drawer-stepper")).toMatch(
      /border:\s*1px solid var\(--border-input\)/
    );
  });

  it("leaves quantity behaviour and its bounds unchanged", async () => {
    const user = userEvent.setup();
    renderShell();
    await openCart(user);
    const drawer = await screen.findByRole("dialog", { name: "Your cart" });

    await user.click(
      await within(drawer).findByRole("button", {
        name: "Decrease Moon Serum quantity",
      })
    );
    expect(
      await within(drawer).findByLabelText("Quantity 1")
    ).toBeInTheDocument();
    // Lower bound still holds at one.
    expect(
      within(drawer).getByRole("button", {
        name: "Decrease Moon Serum quantity",
      })
    ).toBeDisabled();
  });

  it("still disables increment when stock says so", async () => {
    storefrontApi.validateCart.mockResolvedValue({
      items: [{ ...CART_ROW, canIncrement: false }],
      subtotalCents: 6000,
      allPurchasable: true,
    });
    const user = userEvent.setup();
    renderShell();
    await openCart(user);
    const drawer = await screen.findByRole("dialog", { name: "Your cart" });
    await waitFor(() =>
      expect(
        within(drawer).getByRole("button", {
          name: "Increase Moon Serum quantity",
        })
      ).toBeDisabled()
    );
  });
});

/* ------------------------------------------------------------- defect 6 */

describe("search disclosure", () => {
  it("is anchored to the header with no fixed layer over the page", () => {
    expect(STOREFRONT).not.toMatch(/\.storefront-search-layer/);
    const panel = rule(STOREFRONT, ".storefront-search-panel");
    expect(panel).toMatch(/position:\s*absolute/);
    expect(panel).toMatch(/top:\s*100%/);
    expect(panel).toMatch(/z-index:\s*var\(--z-popover\)/);
  });

  it("toggles from its trigger and closes on an outside pointer", async () => {
    const user = userEvent.setup();
    renderShell();
    const trigger = await screen.findByRole("button", {
      name: "Search products",
    });

    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    // A second press on the trigger closes it, so aria-expanded is the truth.
    await user.click(trigger);
    await waitFor(() =>
      expect(trigger).toHaveAttribute("aria-expanded", "false")
    );

    await user.click(trigger);
    await screen.findByRole("search", { name: "Search products" });
    await user.click(screen.getByRole("heading", { name: "Page content" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("search", { name: "Search products" })
      ).toBeNull()
    );
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("returns focus to the trigger when dismissed deliberately", async () => {
    const user = userEvent.setup();
    renderShell();
    const trigger = await screen.findByRole("button", {
      name: "Search products",
    });

    // The close button and Escape both mean "I am going back where I was".
    // An outside click does not, and is covered above.
    await user.click(trigger);
    const panel = await screen.findByRole("search", {
      name: "Search products",
    });
    await user.click(
      within(panel).getByRole("button", { name: "Close search" })
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("search", { name: "Search products" })
      ).toBeNull()
    );
    expect(trigger).toHaveFocus();
  });

  it("keeps the page scrollable and claims no dialog semantics", async () => {
    const user = userEvent.setup();
    renderShell();
    await user.click(
      await screen.findByRole("button", { name: "Search products" })
    );
    const panel = screen.getByRole("search", { name: "Search products" });
    expect(document.body.style.overflow).toBe("");
    expect(panel).not.toHaveAttribute("aria-modal");
    expect(
      screen.queryByRole("dialog", { name: "Search products" })
    ).toBeNull();
  });
});

describe("no customer account surface", () => {
  it("offers no login, account or order history anywhere in the shell", async () => {
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    expect(document.body.textContent).not.toMatch(
      /log ?in|sign ?in|my account|order history|register/i
    );
  });
});

/* ------------------------------------------------------------- defect 8 */

describe("Shop search preserves what is being typed", () => {
  const shopResponse = (q = "") => ({
    products: [],
    pagination: { total: 0, page: 1, limit: 24, totalPages: 0 },
    filters: { categories: [], brands: [], priceRange: {} },
    appliedFilters: {
      q,
      category: null,
      brand: null,
      minPrice: "",
      maxPrice: "",
      sort: "recommended",
    },
    notice: null,
    storeDetails: null,
    publishedPolicySlugs: [],
  });

  function ShopHarness() {
    const [params] = useSearchParams();
    return (
      <>
        <StorefrontShopPage />
        <output aria-label="Query">{params.get("q") ?? ""}</output>
      </>
    );
  }

  function renderShop(entry = "/shop") {
    storefrontApi.getProducts.mockImplementation((filters = {}) =>
      Promise.resolve(shopResponse(filters.q || ""))
    );
    return render(
      <MemoryRouter initialEntries={[entry]}>
        <CartProvider>
          <Routes>
            <Route element={<StorefrontLayout />}>
              <Route path="/shop" element={<ShopHarness />} />
            </Route>
          </Routes>
        </CartProvider>
      </MemoryRouter>
    );
  }

  // The Shop heading is now "Shop — Cosmic Beauty": the brand shows, the
  // page identity stays in the accessible name.
  const shopReady = () =>
    screen.findByRole("heading", { name: /Shop.*Cosmic Beauty/ });
  const field = () =>
    screen.getByRole("searchbox", { name: /Search products/ });
  const settled = (value) =>
    waitFor(
      () => expect(screen.getByLabelText("Query")).toHaveTextContent(value),
      { timeout: 3000 }
    );
  /* Searching is an act now, not a pause in typing: nothing below waits for
     a timer, because there is no longer one to wait for. */
  const submit = (user) =>
    user.click(screen.getByRole("button", { name: "Search products" }));

  it.each([
    ["hair care"],
    ["body mist"],
    ["the ordinary"],
    ["skin care products"],
    ["a b"],
  ])("types %s and keeps every space visible", async (phrase) => {
    const user = userEvent.setup();
    renderShop();
    await shopReady();

    await user.type(field(), phrase);
    // Visible immediately, and no request has been made for any prefix of it.
    expect(field()).toHaveValue(phrase);
    expect(screen.getByLabelText("Query")).toHaveTextContent("");
    await submit(user);
    await settled(phrase);
    // And still exactly this after the query it set echoes back.
    expect(field()).toHaveValue(phrase);
  });

  it("keeps a trailing space that its own trimmed query would have removed", async () => {
    const user = userEvent.setup();
    renderShop();
    await shopReady();

    await user.type(field(), "hair");
    await submit(user);
    await settled("hair");
    // The URL now holds the trimmed "hair". Pressing space must not be undone
    // by that value being written back into the field.
    await user.type(field(), " ");
    expect(field()).toHaveValue("hair ");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(field()).toHaveValue("hair ");

    await user.type(field(), "care");
    expect(field()).toHaveValue("hair care");
    await submit(user);
    await settled("hair care");
    expect(field()).toHaveValue("hair care");
  });

  it("survives typing that continues after a search was applied", async () => {
    const user = userEvent.setup();
    renderShop();
    await shopReady();

    await user.type(field(), "skin");
    await submit(user);
    await settled("skin");
    // Keep typing while the previous query is already in the URL.
    await user.type(field(), " care products");
    expect(field()).toHaveValue("skin care products");
    await submit(user);
    await settled("skin care products");
    expect(field()).toHaveValue("skin care products");
  });

  it("handles backspace, deleting a space and repeated spaces", async () => {
    const user = userEvent.setup();
    renderShop();
    await shopReady();

    await user.type(field(), "body  mist");
    expect(field()).toHaveValue("body  mist");
    await user.type(field(), "{Backspace}{Backspace}{Backspace}{Backspace}");
    expect(field()).toHaveValue("body  ");
    await user.type(field(), "{Backspace}");
    expect(field()).toHaveValue("body ");
    await user.type(field(), "mist");
    expect(field()).toHaveValue("body mist");
    await submit(user);
    await settled("body mist");
    expect(field()).toHaveValue("body mist");
  });

  it("never remounts the field, so the caret cannot be thrown out", async () => {
    const user = userEvent.setup();
    renderShop();
    await shopReady();

    const node = field();
    await user.type(node, "hair care");
    await submit(user);
    await settled("hair care");
    // Same DOM node across the settle: the fix that made the space bug
    // possible was replacing a remount, and it must not come back.
    expect(field()).toBe(node);
    expect(node.selectionStart).toBe("hair care".length);
  });

  it("clears the query by submitting an empty field", async () => {
    const user = userEvent.setup();
    renderShop("/shop?q=hair%20care");
    await shopReady();
    await waitFor(() => expect(field()).toHaveValue("hair care"));

    /* The chip that used to echo the field is gone -- it only ever repeated
       what the field already showed, one round trip late. Emptying the field
       and submitting is the way out. */
    expect(
      screen.queryByRole("button", { name: /Remove Search:/ })
    ).toBeNull();
    await user.clear(field());
    await submit(user);
    await waitFor(() =>
      expect(screen.getByLabelText("Query")).toHaveTextContent("")
    );
    expect(field()).toHaveValue("");
  });

  it("trims only at the request boundary", async () => {
    const user = userEvent.setup();
    renderShop();
    await shopReady();

    await user.type(field(), "  hair care  ");
    // Untouched while it is still a draft: the padding is the customer's.
    expect(field()).toHaveValue("  hair care  ");
    await submit(user);
    // The request and the URL get the trimmed phrase, and the field agrees
    // with what was actually searched for.
    await settled("hair care");
    expect(field()).toHaveValue("hair care");
  });

  it("receives a query handed over by the shell search disclosure", async () => {
    renderShop("/shop?q=body%20mist");
    await shopReady();
    await waitFor(() => expect(field()).toHaveValue("body mist"));
    expect(storefrontApi.getProducts).toHaveBeenCalledWith(
      expect.objectContaining({ q: "body mist" })
    );
  });
});
