import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fireEvent } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CartProvider } from "../context/CartContext.jsx";
import BrandLogoGrid from "../components/BrandLogoGrid.jsx";
import StorefrontLayout from "../layouts/StorefrontLayout.jsx";
import StorefrontCheckoutPage from "../pages/StorefrontCheckoutPage.jsx";
import { brandsWithLogos, brandLogoUrl } from "../utils/brandLogos.js";
import {
  quantityState,
  remainingLabel,
  shouldShowRemaining,
} from "../utils/cartQuantity.js";
import * as storefrontApi from "../services/storefrontApi.js";

/**
 * Live header search, the cart quantity ceiling, the delivery controls and
 * the homepage brand logos.
 *
 * CSS is read as file text, the convention this repository already uses,
 * because jsdom does not apply the imported stylesheets.
 */

vi.mock("../services/storefrontApi.js", () => ({
  getLanding: vi.fn(),
  getProducts: vi.fn(),
  validateCart: vi.fn(),
  validateCheckout: vi.fn(),
  placeOrder: vi.fn(),
  storefrontImageUrl: (id, rendition, version) =>
    `/images/${id}/${rendition}?v=${version}`,
  brandLogoImageUrl: (id, rendition = "thumbnail") =>
    `/brand-images/${id}/${rendition}`,
}));

const read = (relative) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
const STOREFRONT = read("../styles/storefront.css").replaceAll("\r\n", "\n");
const TOKENS = read("../styles/tokens.css").replaceAll("\r\n", "\n");

function rule(css, selector) {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, `missing rule: ${selector}`).toBeGreaterThan(-1);
  const open = css.indexOf("{", start);
  return css.slice(open + 1, css.indexOf("}", open));
}

const suggestion = (index, overrides = {}) => ({
  slug: `product-${index}`,
  name: `Goli Dreamy Sleep Gummies ${index}`,
  brand: { name: "Goli Nutrition", slug: "goli-nutrition" },
  minimumPriceCents: 2500,
  minimumRegularPriceCents: 3000,
  onSale: true,
  actionType: "add_to_cart",
  primaryImage: {
    id: `image-${index}`,
    version: 2,
    altText: `Product ${index}`,
  },
  ...overrides,
});

const SHELL = {
  categories: [],
  brands: [],
  storeDetails: null,
  publishedPolicySlugs: [],
};

const CART_ITEM = { slug: "moon-serum", quantity: 1, selections: [] };
const cartRow = (quantity, remainingQuantity) => ({
  index: 0,
  reference: CART_ITEM,
  status: "valid",
  product: { slug: "moon-serum", name: "Moon Serum", primaryImage: null },
  selections: [],
  regularPriceCents: 3000,
  salePriceCents: null,
  unitPriceCents: 3000,
  lineTotalCents: 3000 * quantity,
  effectiveQuantity: quantity,
  quantityAdjusted: false,
  canIncrement: remainingQuantity > 0,
  remainingQuantity,
});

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

const openSearch = (user) =>
  user.click(screen.getByRole("button", { name: "Search products" }));
const openCart = (user) =>
  user.click(screen.getByRole("button", { name: /^Cart, / }));
const field = () => screen.getByRole("combobox");

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  storefrontApi.getLanding.mockResolvedValue(SHELL);
  storefrontApi.getProducts.mockResolvedValue({ products: [] });
  storefrontApi.validateCart.mockResolvedValue({
    items: [],
    subtotalCents: 0,
    allPurchasable: true,
  });
});

/* --------------------------------------------------------------- search */

describe("live header search", () => {
  const withSuggestions = (count) =>
    storefrontApi.getProducts.mockResolvedValue({
      products: Array.from({ length: count }, (_, index) =>
        suggestion(index + 1)
      ),
    });

  it("suggests matching products beneath the field", async () => {
    const user = userEvent.setup();
    withSuggestions(3);
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    await openSearch(user);
    await user.type(field(), "goli");

    const list = await screen.findByRole("listbox", {
      name: "Product suggestions",
    });
    const options = within(list).getAllByRole("option");
    expect(options).toHaveLength(3);
    // Image, name, brand and price where the product supplies them.
    expect(options[0]).toHaveTextContent("Goli Dreamy Sleep Gummies 1");
    expect(options[0]).toHaveTextContent("Goli Nutrition");
    expect(options[0]).toHaveTextContent("USD 25.00");
    expect(options[0].querySelector("img")).not.toBeNull();
    // The page behind is still there: this is a disclosure, not a takeover.
    expect(screen.getByRole("heading", { name: "Page content" })).toBeVisible();
  });

  it("asks the shared product endpoint, so public visibility is not re-implemented", async () => {
    const user = userEvent.setup();
    withSuggestions(2);
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    await openSearch(user);
    await user.type(field(), "goli");
    await waitFor(() =>
      expect(storefrontApi.getProducts).toHaveBeenCalledWith(
        expect.objectContaining({ q: "goli" })
      )
    );
    // Archived and non-public products never reach the client because the
    // same endpoint Shop uses filters them; there is no second rule here.
    expect(storefrontApi.getProducts).not.toHaveBeenCalledWith(
      expect.objectContaining({ includeArchived: true })
    );
  });

  it("shows no more than six suggestions", async () => {
    const user = userEvent.setup();
    withSuggestions(12);
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    await openSearch(user);
    await user.type(field(), "goli");
    const list = await screen.findByRole("listbox", {
      name: "Product suggestions",
    });
    expect(within(list).getAllByRole("option").length).toBeLessThanOrEqual(6);
    expect(storefrontApi.getProducts).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 6 })
    );
  });

  it("opens the product detail page for a clicked suggestion", async () => {
    const user = userEvent.setup();
    withSuggestions(2);
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    await openSearch(user);
    await user.type(field(), "goli");
    const list = await screen.findByRole("listbox", {
      name: "Product suggestions",
    });
    await user.click(within(list).getAllByRole("link")[0]);
    // The exact product, not a Shop page filtered down to one result.
    await waitFor(() =>
      expect(screen.getByLabelText("Location")).toHaveTextContent(
        "/products/product-1"
      )
    );
  });

  it("still hands a broader query to Shop on submit", async () => {
    const user = userEvent.setup();
    withSuggestions(2);
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    await openSearch(user);
    await user.type(field(), "goli nutrition");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Location")).toHaveTextContent(
        "/shop?q=goli%20nutrition"
      )
    );
  });

  it("moves through suggestions with the arrow keys and opens one with Enter", async () => {
    const user = userEvent.setup();
    withSuggestions(3);
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    await openSearch(user);
    await user.type(field(), "goli");
    await screen.findByRole("listbox", { name: "Product suggestions" });

    await user.keyboard("{ArrowDown}{ArrowDown}");
    const options = screen.getAllByRole("option");
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    expect(field()).toHaveAttribute("aria-activedescendant", options[1].id);

    await user.keyboard("{ArrowUp}");
    expect(screen.getAllByRole("option")[0]).toHaveAttribute(
      "aria-selected",
      "true"
    );

    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.getByLabelText("Location")).toHaveTextContent(
        "/products/product-1"
      )
    );
  });

  it("closes the suggestions on Escape before closing the panel", async () => {
    const user = userEvent.setup();
    withSuggestions(3);
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    const trigger = screen.getByRole("button", { name: "Search products" });
    await user.click(trigger);
    await user.type(field(), "goli");
    await screen.findByRole("listbox", { name: "Product suggestions" });

    await user.keyboard("{Escape}");
    // The list goes; the query the customer typed stays.
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(field()).toHaveValue("goli");

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("search", { name: "Search products" })
      ).toBeNull()
    );
    expect(trigger).toHaveFocus();
  });

  it("keeps multi-word text and spaces exactly as typed", async () => {
    const user = userEvent.setup();
    withSuggestions(2);
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    await openSearch(user);

    for (const phrase of ["hair care", "body mist", "the ordinary"]) {
      await user.clear(field());
      await user.type(field(), phrase);
      expect(field()).toHaveValue(phrase);
      await waitFor(() =>
        expect(storefrontApi.getProducts).toHaveBeenCalledWith(
          expect.objectContaining({ q: phrase })
        )
      );
      expect(field()).toHaveValue(phrase);
    }
    // Rapid typing, backspace, then re-adding a space.
    await user.clear(field());
    await user.type(field(), "goli nutrition");
    await user.type(field(), "{Backspace}{Backspace}");
    expect(field()).toHaveValue("goli nutriti");
    await user.type(field(), "on");
    expect(field()).toHaveValue("goli nutrition");
  });
});

/* ----------------------------------------------------------------- cart */

describe("cart quantity ceiling", () => {
  beforeEach(() => {
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([CART_ITEM])
    );
  });

  const increase = () =>
    screen.getByRole("button", { name: "Increase Moon Serum quantity" });
  const quantity = () => screen.getByLabelText(/^Quantity \d+$/);

  it("never renders a quantity above the known maximum, however fast + is clicked", async () => {
    // Maximum purchasable is 3: one in the basket, two more available.
    storefrontApi.validateCart.mockResolvedValue({
      items: [cartRow(1, 2)],
      subtotalCents: 3000,
      allPurchasable: true,
    });
    const user = userEvent.setup();
    renderShell();
    await openCart(user);
    await screen.findByRole("dialog", { name: "Your cart" });
    await waitFor(() => expect(increase()).toBeEnabled());

    const seen = new Set();
    for (let click = 0; click < 6; click += 1) {
      seen.add(Number(quantity().textContent));
      if (!increase().disabled) await user.click(increase());
      seen.add(Number(quantity().textContent));
    }
    // 4 was never painted, not even for a frame between clicks.
    expect([...seen].every((value) => value <= 3)).toBe(true);
    expect(Math.max(...seen)).toBe(3);
  });

  it("disables + the moment the ceiling is reached, without a round trip", async () => {
    storefrontApi.validateCart.mockResolvedValue({
      items: [cartRow(1, 2)],
      subtotalCents: 3000,
      allPurchasable: true,
    });
    const user = userEvent.setup();
    renderShell();
    await openCart(user);
    await screen.findByRole("dialog", { name: "Your cart" });
    await waitFor(() => expect(increase()).toBeEnabled());

    await user.click(increase());
    await user.click(increase());
    expect(quantity()).toHaveTextContent("3");
    // Disabled straight away: the validate call for quantity 3 has not
    // resolved, and the decision did not wait for it.
    expect(increase()).toBeDisabled();
  });

  it("counts down remaining units as the quantity changes, with correct grammar", async () => {
    storefrontApi.validateCart.mockResolvedValue({
      items: [cartRow(1, 2)],
      subtotalCents: 3000,
      allPurchasable: true,
    });
    const user = userEvent.setup();
    renderShell();
    await openCart(user);
    await screen.findByRole("dialog", { name: "Your cart" });

    expect(await screen.findByText("2 items remaining")).toBeVisible();
    await user.click(increase());
    expect(await screen.findByText("1 item remaining")).toBeVisible();
    await user.click(increase());
    expect(await screen.findByText("0 items remaining")).toBeVisible();
  });

  it("hides healthy stock in the Cart Drawer without relaxing its ceiling", async () => {
    storefrontApi.validateCart.mockResolvedValue({
      items: [cartRow(1, 4)],
      subtotalCents: 3000,
      allPurchasable: true,
    });
    const user = userEvent.setup();
    renderShell();
    await openCart(user);
    const dialog = await screen.findByRole("dialog", { name: "Your cart" });
    await within(dialog).findByText("Moon Serum");

    expect(within(dialog).queryByText(/items? remaining/)).toBeNull();
    expect(increase()).toBeEnabled();
    await user.click(increase());
    expect(await within(dialog).findByText("3 items remaining")).toBeVisible();
  });

  it("accepts a lower ceiling when the server corrects it", async () => {
    storefrontApi.validateCart.mockResolvedValue({
      items: [cartRow(1, 2)],
      subtotalCents: 3000,
      allPurchasable: true,
    });
    const user = userEvent.setup();
    renderShell();
    await openCart(user);
    await screen.findByRole("dialog", { name: "Your cart" });
    expect(await screen.findByText("2 items remaining")).toBeVisible();

    // Stock fell away underneath the customer while they were shopping: the
    // next authoritative response caps the line at what they now hold, and
    // the client accepts the correction rather than arguing with it.
    storefrontApi.validateCart.mockResolvedValue({
      items: [cartRow(2, 0)],
      subtotalCents: 6000,
      allPurchasable: true,
    });
    await user.click(increase());
    await waitFor(() =>
      expect(screen.getByText("0 items remaining")).toBeVisible()
    );
    expect(increase()).toBeDisabled();
  });

  it("derives the ceiling and the wording from the shared rules", () => {
    const maxQuantityFor = () => 3;
    const remainingFor = (key, quantity) => Math.max(0, 3 - quantity);
    expect(
      quantityState({
        key: "k",
        quantity: 3,
        row: {},
        maxQuantityFor,
        remainingFor,
      })
    ).toEqual({ atMax: true, remaining: 0 });
    expect(
      quantityState({
        key: "k",
        quantity: 2,
        row: {},
        maxQuantityFor,
        remainingFor,
      })
    ).toEqual({ atMax: false, remaining: 1 });
    // Before any ceiling is known the boolean is all there is.
    expect(
      quantityState({
        key: "k",
        quantity: 2,
        row: { canIncrement: false },
        maxQuantityFor: () => null,
        remainingFor: () => null,
      }).atMax
    ).toBe(true);
    expect(remainingLabel(1)).toBe("1 item remaining");
    expect(remainingLabel(2)).toBe("2 items remaining");
    expect(remainingLabel(0)).toBe("0 items remaining");
    expect(shouldShowRemaining(4)).toBe(false);
    expect(shouldShowRemaining(3)).toBe(true);
    expect(shouldShowRemaining(2)).toBe(true);
    expect(shouldShowRemaining(1)).toBe(true);
    expect(shouldShowRemaining(0)).toBe(true);
  });

  it("centres the value between two 44px controls", () => {
    for (const selector of [
      ".storefront-quantity-control",
      ".storefront-cart-drawer-stepper",
    ])
      expect(rule(STOREFRONT, selector)).toMatch(
        /grid-template-columns:\s*44px minmax\(\d+px, auto\) 44px/
      );
    const value = rule(STOREFRONT, ".storefront-cart-drawer-stepper > span");
    expect(value).toMatch(/place-items:\s*center/);
    // Digits share a width, so 1 and 11 sit on the same axis.
    expect(value).toMatch(/font-variant-numeric:\s*tabular-nums/);
  });
});

/* ------------------------------------------------------------- checkout */

describe("checkout delivery options", () => {
  const CHECKOUT = {
    items: [cartRow(1, 2)],
    subtotalCents: 3000,
    navigation: { categories: [], brands: [] },
    storeDetails: null,
    publishedPolicySlugs: [],
    deliveryOptions: [
      { id: "beirut", label: "Inside Beirut", feeCents: 200 },
      { id: "outside_beirut", label: "Outside Beirut", feeCents: 400 },
    ],
    deliveryFeeCents: 0,
    totalCents: 3000,
    fieldErrors: {},
    readyToPlace: false,
    customer: {},
    allPurchasable: true,
  };

  beforeEach(() => {
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([CART_ITEM])
    );
    storefrontApi.validateCheckout.mockResolvedValue(CHECKOUT);
    storefrontApi.validateCart.mockResolvedValue({
      items: [cartRow(1, 2)],
      subtotalCents: 3000,
      allPurchasable: true,
    });
  });

  function renderCheckout() {
    return render(
      <MemoryRouter initialEntries={["/checkout"]}>
        <CartProvider>
          <Routes>
            <Route element={<StorefrontLayout />}>
              <Route path="/checkout" element={<StorefrontCheckoutPage />} />
            </Route>
          </Routes>
        </CartProvider>
      </MemoryRouter>
    );
  }

  it("keeps real radio semantics with one choice at a time", async () => {
    const user = userEvent.setup();
    renderCheckout();
    const inside = await screen.findByRole("radio", { name: /Inside Beirut/ });
    const outside = screen.getByRole("radio", { name: /Outside Beirut/ });
    expect(inside).not.toBeChecked();

    await user.click(inside);
    expect(inside).toBeChecked();
    await user.click(outside);
    expect(outside).toBeChecked();
    expect(inside).not.toBeChecked();
  });

  it("gives each delivery option its own decorative icon -- Outside Beirut a truck, never the Inside Beirut bike", async () => {
    renderCheckout();
    // Wait for the configured options, not the pre-load fallback.
    await screen.findByText(/USD 2.00 delivery/);
    const inside = screen.getByRole("radio", { name: /Inside Beirut/ });
    const outside = screen.getByRole("radio", { name: /Outside Beirut/ });
    const insideRow = inside.closest("label");
    const outsideRow = outside.closest("label");
    expect(insideRow).toHaveTextContent("🏍️");
    expect(insideRow).not.toHaveTextContent("🚚");
    expect(outsideRow).toHaveTextContent("🚚");
    expect(outsideRow).not.toHaveTextContent("🏍️");
    // Decorative: the option is still named by its own configured label.
    for (const row of [insideRow, outsideRow])
      expect(row.querySelector('[aria-hidden="true"]')).not.toBeNull();
    // Fees are untouched.
    expect(insideRow).toHaveTextContent("USD 2.00 delivery");
  });

  it("shrinks the indicator without shrinking the target, and drops the outer card", () => {
    const indicator = rule(
      STOREFRONT,
      '.storefront-choice input[type="radio"]'
    );
    expect(indicator).toMatch(/width:\s*16px/);
    expect(indicator).toMatch(/height:\s*16px/);
    // The row itself stays comfortably above the 44px standard, with the
    // outer border/background card removed -- the label is still the full
    // click target, the checked state no longer depends on either.
    const row = rule(STOREFRONT, ".storefront-choice");
    expect(row).toMatch(/min-height:\s*44px/);
    expect(row).toMatch(/border:\s*0;/);
  });
});

/* ----------------------------------------- checkout layout and alignment */

/**
 * The Checkout customer form pairs its short fields on desktop, and the Order
 * Summary stepper resolves to [ - ] n [ + ] with equal cheeks.
 *
 * jsdom loads no stylesheet and runs no layout, so geometry is asserted as
 * CSS file text -- the convention this repository already uses -- while
 * structure is asserted against the rendered DOM. The two together pin the
 * defect: the old rule named `button` and `input`, so the Checkout value --
 * the one surface that renders it as a span -- matched nothing and drew its
 * digits at the top-left of its track while both buttons stayed centred.
 */
function mediaRule(css, query, selector) {
  const at = css.indexOf(`@media ${query} {`);
  expect(at, `missing media query: ${query}`).toBeGreaterThan(-1);
  const start = css.indexOf(`\n  ${selector} {`, at);
  expect(start, `missing ${selector} inside ${query}`).toBeGreaterThan(-1);
  const open = css.indexOf("{", start);
  return css.slice(open + 1, css.indexOf("}", open));
}

describe("checkout layout and quantity alignment", () => {
  const CHECKOUT = {
    items: [cartRow(1, 2)],
    subtotalCents: 3000,
    navigation: { categories: [], brands: [] },
    storeDetails: null,
    publishedPolicySlugs: [],
    deliveryOptions: [
      { id: "beirut", label: "Inside Beirut", feeCents: 200 },
      { id: "outside_beirut", label: "Outside Beirut", feeCents: 400 },
    ],
    deliveryFeeCents: 0,
    totalCents: 3000,
    fieldErrors: {},
    readyToPlace: false,
    customer: {},
    allPurchasable: true,
  };

  beforeEach(() => {
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([CART_ITEM])
    );
    storefrontApi.validateCheckout.mockResolvedValue(CHECKOUT);
    storefrontApi.validateCart.mockResolvedValue({
      items: [cartRow(1, 2)],
      subtotalCents: 3000,
      allPurchasable: true,
    });
  });

  function renderCheckout() {
    return render(
      <MemoryRouter initialEntries={["/checkout"]}>
        <CartProvider>
          <Routes>
            <Route element={<StorefrontLayout />}>
              <Route path="/checkout" element={<StorefrontCheckoutPage />} />
            </Route>
          </Routes>
        </CartProvider>
      </MemoryRouter>
    );
  }

  const stepper = () =>
    document.querySelector(
      ".storefront-checkout-items .storefront-quantity-control"
    );

  /* ------------------------------------------------- customer field grid */

  it("pairs the short customer fields into two columns on desktop", () => {
    // One field per row is the base state, so the narrow layout needs no
    // override of its own and cannot be stranded by a missing breakpoint.
    expect(rule(STOREFRONT, ".storefront-checkout-fields")).toMatch(
      /grid-template-columns:\s*minmax\(0, 1fr\);/
    );
    expect(
      mediaRule(
        STOREFRONT,
        "(min-width: 1024px)",
        ".storefront-checkout-fields"
      )
    ).toMatch(/grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  });

  it("gives each short field its own cell and error slot", async () => {
    renderCheckout();
    await screen.findByLabelText(/Full Name/);
    for (const label of [
      /Full Name/,
      /WhatsApp Number/,
      /Email/,
      /Area\/Region/,
    ]) {
      const cell = screen.getByLabelText(label).closest(".storefront-field");
      expect(cell, `${label} is not in a field cell`).not.toBeNull();
      // A short field takes one track, so it must not also span the row.
      expect(cell).not.toHaveClass("storefront-field-wide");
    }
  });

  it("keeps Delivery Address and Delivery Notes on a full-width row", async () => {
    renderCheckout();
    await screen.findByLabelText(/Delivery Address/);
    for (const label of [/Delivery Address/, /Delivery Notes/])
      expect(
        screen.getByLabelText(label).closest(".storefront-field")
      ).toHaveClass("storefront-field-wide");
    expect(rule(STOREFRONT, ".storefront-field-wide")).toMatch(
      /grid-column:\s*1 \/ -1/
    );
    // Both stay textareas that never truncate what is typed, just compact
    // ones -- no manual resize handle, per the remediation.
    expect(screen.getByLabelText(/Delivery Address/).tagName).toBe("TEXTAREA");
    expect(STOREFRONT).toMatch(
      /\.storefront-checkout-card textarea \{[^}]*min-height:\s*60px;[^}]*resize:\s*none;/
    );
    // Notes starts smaller still, since it is optional and should not
    // dominate the page.
    expect(rule(STOREFRONT, ".storefront-field-notes textarea")).toMatch(
      /min-height:\s*44px/
    );
  });

  /* ------------------------------------------------------ delivery area */

  it("lets the two delivery choices sit side by side on desktop only", async () => {
    renderCheckout();
    const inside = await screen.findByRole("radio", { name: /Inside Beirut/ });
    const outside = screen.getByRole("radio", { name: /Outside Beirut/ });
    const track = inside.closest(".storefront-delivery-options");
    expect(track).not.toBeNull();
    // One track, so exactly one selection is still possible between them.
    expect(outside.closest(".storefront-delivery-options")).toBe(track);
    expect(rule(STOREFRONT, ".storefront-delivery-options")).toMatch(
      /grid-template-columns:\s*minmax\(0, 1fr\);/
    );
    expect(
      mediaRule(
        STOREFRONT,
        "(min-width: 1024px)",
        ".storefront-delivery-options"
      )
    ).toMatch(/grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
    // Pairing them changes the track count, never the target.
    expect(rule(STOREFRONT, ".storefront-choice")).toMatch(
      /min-height:\s*44px/
    );
  });

  /* ------------------------------------------------------------ stepper */

  it("normalises every stepper cell by position, not by element name", () => {
    const cell = rule(STOREFRONT, ".storefront-quantity-control > *");
    expect(cell).toMatch(/place-items:\s*center/);
    expect(cell).toMatch(/min-width:\s*44px/);
    expect(cell).toMatch(/min-height:\s*44px/);
    // Global button padding, border and radius are all cleared, so neither
    // cheek can be inflated by inherited geometry.
    expect(cell).toMatch(/padding:\s*0;/);
    expect(cell).toMatch(/border:\s*0;/);
    expect(cell).toMatch(/border-radius:\s*0;/);
    expect(cell).toMatch(/margin:\s*0;/);
    // Digits share a width, so 1 and 11 sit on the same axis.
    expect(cell).toMatch(/font-variant-numeric:\s*tabular-nums/);
  });

  it("gives - and + equal fixed tracks with the value centred between them", () => {
    expect(rule(STOREFRONT, ".storefront-quantity-control")).toMatch(
      /grid-template-columns:\s*44px minmax\(\d+px, auto\) 44px/
    );
    // Colour and opacity only: a reached bound must not resize its control.
    const off = rule(
      STOREFRONT,
      ".storefront-quantity-control > button:disabled"
    );
    expect(off).not.toMatch(/width|height|padding|border|margin/);
  });

  it("covers the Checkout value cell that the element-name selector missed", async () => {
    renderCheckout();
    await screen.findByLabelText("Quantity 1");
    const [minus, value, plus] = [...stepper().children];
    expect(minus.tagName).toBe("BUTTON");
    expect(plus.tagName).toBe("BUTTON");
    // The number is its own cell, never inside either button.
    expect(value.tagName).toBe("SPAN");
    expect(minus).not.toContainElement(value);
    expect(plus).not.toContainElement(value);
    // The regression itself: the old rule listed `button` and `input`, so the
    // value matched nothing and fell to the top-left of its track.
    expect(
      value.matches(
        ".storefront-quantity-control button, .storefront-quantity-control input"
      )
    ).toBe(false);
    expect(value.matches(".storefront-quantity-control > *")).toBe(true);
    // Both cheeks are covered by that same rule, so they cannot diverge.
    for (const button of [minus, plus])
      expect(button.matches(".storefront-quantity-control > *")).toBe(true);
  });

  it("keeps the remaining-stock line under the stepper without shifting it", async () => {
    renderCheckout();
    expect(await screen.findByText("2 items remaining")).toBeVisible();
    const control = stepper();
    // The line sits after the control in the same column, so it reserves its
    // own row rather than widening or offsetting the cells above it.
    expect(control.nextElementSibling).toHaveClass(
      "storefront-quantity-remaining"
    );
    expect(
      rule(
        STOREFRONT,
        ".storefront-checkout-items .storefront-quantity-control"
      )
    ).toMatch(/justify-self:\s*start/);
  });
});

/* --------------------------------------------------------------- brands */

describe("homepage brand logos", () => {
  const brand = (slug, name) => ({ slug, name });

  it("uses only committed project assets, matched by slug", () => {
    // Real slugs from the prepared pack.
    expect(brandLogoUrl("the-ordinary")).toBeTruthy();
    expect(brandLogoUrl("rare-beauty")).toBeTruthy();
    // Nothing is guessed for a brand the pack has no asset for.
    expect(brandLogoUrl("a-brand-with-no-asset")).toBeNull();
    expect(brandLogoUrl(undefined)).toBeNull();
  });

  it("shows about ten, de-duplicated, and never invents a brand", () => {
    const catalogue = [
      brand("the-ordinary", "The Ordinary"),
      brand("the-ordinary", "The Ordinary"),
      brand("rare-beauty", "Rare Beauty"),
      brand("cerave-not-in-pack", "CeraVe"),
      ...Array.from({ length: 20 }, (_, index) =>
        brand(`missing-${index}`, `Missing ${index}`)
      ),
    ];
    const shown = brandsWithLogos(catalogue);
    expect(shown.length).toBeLessThanOrEqual(10);
    expect(new Set(shown.map((value) => value.slug)).size).toBe(shown.length);
    expect(shown.map((value) => value.slug)).not.toContain(
      "cerave-not-in-pack"
    );
    expect(shown.every((value) => value.logo)).toBe(true);
  });

  it("renders a clean grid of links into the existing Shop brand filter", () => {
    render(
      <MemoryRouter>
        <BrandLogoGrid
          brands={[
            brand("the-ordinary", "The Ordinary"),
            brand("rare-beauty", "Rare Beauty"),
          ]}
        />
      </MemoryRouter>
    );
    const link = screen.getByRole("link", { name: "Shop The Ordinary" });
    // The existing contract, not a new brand route.
    expect(link).toHaveAttribute("href", "/shop?brand=the-ordinary");
    // The logo is decorative: the link is already named, so the brand is
    // announced once rather than twice.
    expect(link.querySelector("img")).toHaveAttribute("alt", "");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.queryByRole("link", { name: /view all brands/i })).toBeNull();
  });

  it("removes a tile rather than showing its name when its only source fails", () => {
    // The storefront's Brand row is logo-only: a name tile is a different
    // design it does not use, so an exhausted source chain hides the tile
    // instead -- never a broken-image icon, never text standing in.
    render(
      <MemoryRouter>
        <BrandLogoGrid
          brands={[
            brand("the-ordinary", "The Ordinary"),
            brand("rare-beauty", "Rare Beauty"),
          ]}
        />
      </MemoryRouter>
    );
    const broken = screen.getByRole("link", { name: "Shop Rare Beauty" });
    fireEvent.error(broken.querySelector("img"));
    expect(screen.queryByRole("link", { name: "Shop Rare Beauty" })).toBeNull();
    // The rest of the section is untouched.
    expect(
      screen.getByRole("link", { name: "Shop The Ordinary" })
    ).toBeVisible();
  });

  const withLogo = (slug, name, imageId) => ({
    slug,
    name,
    logo: imageId ? { id: imageId, altText: "" } : null,
  });

  it("shows the persisted upload for a brand that has one", () => {
    render(
      <MemoryRouter>
        <BrandLogoGrid
          brands={[withLogo("the-ordinary", "The Ordinary", "img-1")]}
        />
      </MemoryRouter>
    );
    const img = screen
      .getByRole("link", { name: "Shop The Ordinary" })
      .querySelector("img");
    expect(img).toHaveAttribute("src", "/brand-images/img-1/thumbnail");
  });

  it("shows the uploaded logo over a matching pack asset", () => {
    // the-ordinary has a real pack asset; the upload must still win.
    render(
      <MemoryRouter>
        <BrandLogoGrid
          brands={[withLogo("the-ordinary", "The Ordinary", "img-2")]}
        />
      </MemoryRouter>
    );
    const img = screen
      .getByRole("link", { name: "Shop The Ordinary" })
      .querySelector("img");
    expect(img).toHaveAttribute("src", "/brand-images/img-2/thumbnail");
  });

  it("falls back to the pack match when there is no persisted upload", () => {
    render(
      <MemoryRouter>
        <BrandLogoGrid
          brands={[withLogo("the-ordinary", "The Ordinary", null)]}
        />
      </MemoryRouter>
    );
    const img = screen
      .getByRole("link", { name: "Shop The Ordinary" })
      .querySelector("img");
    expect(img.getAttribute("src")).not.toMatch(/^\/brand-images\//);
    expect(img).toHaveAttribute("src", brandLogoUrl("the-ordinary"));
  });

  it("omits a brand with neither an upload nor a pack match, never a text tile", () => {
    const { container } = render(
      <MemoryRouter>
        <BrandLogoGrid
          brands={[withLogo("cerave-not-in-pack", "CeraVe", null)]}
        />
      </MemoryRouter>
    );
    expect(container.querySelector(".storefront-brand-logos")).toBeNull();
    expect(screen.queryByText("CeraVe")).toBeNull();
  });

  it("falls back to the pack match when an uploaded logo fails to load", () => {
    render(
      <MemoryRouter>
        <BrandLogoGrid
          brands={[withLogo("the-ordinary", "The Ordinary", "img-broken")]}
        />
      </MemoryRouter>
    );
    const tile = screen.getByRole("link", { name: "Shop The Ordinary" });
    fireEvent.error(tile.querySelector("img"));
    expect(tile.querySelector("img")).toHaveAttribute(
      "src",
      brandLogoUrl("the-ordinary")
    );
    // Still one tile, still a real image -- not a broken-image icon and no
    // second failure loop once the pack source is showing.
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("omits the tile once every source in the chain has failed", () => {
    render(
      <MemoryRouter>
        <BrandLogoGrid
          brands={[withLogo("cerave-not-in-pack", "CeraVe", "img-only-source")]}
        />
      </MemoryRouter>
    );
    const tile = screen.getByRole("link", { name: "Shop CeraVe" });
    fireEvent.error(tile.querySelector("img"));
    expect(screen.queryByRole("link", { name: "Shop CeraVe" })).toBeNull();
    expect(screen.queryByText("CeraVe")).toBeNull();
  });

  it("renders nothing rather than an empty shell when no brand has an asset", () => {
    const { container } = render(
      <MemoryRouter>
        <BrandLogoGrid brands={[brand("missing", "Missing")]} />
      </MemoryRouter>
    );
    expect(container.querySelector(".storefront-brand-logos")).toBeNull();
  });

  it("normalises logos by the tile, never by distorting the image", () => {
    const img = rule(STOREFRONT, ".storefront-brand-tile img");
    // A fixed row height with an automatic width preserves every ratio.
    expect(img).toMatch(/height:\s*30px/);
    expect(img).toMatch(/width:\s*auto/);
    expect(img).toMatch(/object-fit:\s*contain/);
    expect(img).not.toMatch(/object-fit:\s*(cover|fill)/);
    const grid = rule(STOREFRONT, ".storefront-brand-logos");
    expect(grid).toMatch(/repeat\(5, minmax\(0, 1fr\)\)/);
    // Three per row on tablet, two on mobile.
    const shell = STOREFRONT.indexOf("shell responsive ranges");
    expect(
      STOREFRONT.slice(STOREFRONT.indexOf("@media (max-width: 1023px)", shell))
    ).toMatch(/repeat\(3, minmax\(0, 1fr\)\)/);
    expect(
      STOREFRONT.slice(STOREFRONT.indexOf("@media (max-width: 767px)", shell))
    ).toMatch(/repeat\(2, minmax\(0, 1fr\)\)/);
  });
});

/* ----------------------------------------------------------- plum system */

describe("lighter storefront plum", () => {
  it("resolves the navbar and primary actions to one semantic token", () => {
    const storefront = TOKENS.slice(TOKENS.indexOf("\n.storefront-page"));
    expect(storefront).toContain("--action: #6f3155");
    expect(storefront).toContain("--nav-surface: var(--action)");
    expect(storefront).toContain("--storefront-plum: var(--action)");
    // The footer stays deliberately darker.
    expect(storefront).toContain("--surface-inverse: var(--plum-900)");
  });

  it("gives the primary action every state from the action role", () => {
    expect(
      rule(STOREFRONT, ".storefront-primary-action,\n.storefront-card-action")
    ).toMatch(/background:\s*var\(--action\)/);
    expect(
      rule(
        STOREFRONT,
        ".storefront-primary-action:hover:not(:disabled),\n.storefront-card-action:hover"
      )
    ).toMatch(/background:\s*var\(--action-hover\)/);
    expect(
      rule(STOREFRONT, ".storefront-primary-action:active:not(:disabled)")
    ).toMatch(/background:\s*var\(--action-active\)/);
    expect(rule(STOREFRONT, ".storefront-primary-action:disabled")).toMatch(
      /cursor:\s*default/
    );
  });

  it("leaves danger and secondary treatments distinct", () => {
    const primitives = read("../styles/primitives.css");
    expect(primitives).toMatch(/button\.danger\s*\{[^}]*--danger-600/);
    expect(primitives).toMatch(/--action-quiet-surface/);
    // Neither borrows the primary fill.
    expect(primitives).not.toMatch(/button\.danger\s*\{[^}]*var\(--action\)/);
  });
});
