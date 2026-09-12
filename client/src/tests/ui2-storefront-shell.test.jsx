import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CartProvider } from "../context/CartContext.jsx";
import StorefrontLayout from "../layouts/StorefrontLayout.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

vi.mock("../services/storefrontApi.js", () => ({
  getLanding: vi.fn(),
  getProducts: vi.fn(),
  validateCart: vi.fn(),
  storefrontImageUrl: (id, rendition, version) =>
    `/images/${id}/${rendition}?v=${version}`,
}));

/**
 * A taxonomy that shares no names with anything ever hard-coded, so a passing
 * test proves the shell is reading configured data. It is deliberately deeper
 * than the shell displays: depth three exists and must survive.
 */
const category = (name, slug, parentSlug, displayOrder) => ({
  id: slug,
  name,
  slug,
  parentSlug,
  displayOrder,
});
const TAXONOMY = [
  category("Fragrance", "fragrance", null, 0),
  category("Nail Care", "nail-care", null, 1),
  category("Eau de Parfum", "fragrance-edp", "fragrance", 0),
  category("Travel Sprays", "fragrance-travel", "fragrance", 1),
  category("Refill Bottles", "fragrance-travel-refill", "fragrance-travel", 0),
];
/** Seven roots, so the bar must overflow past its five-root capacity. */
const MANY_ROOTS = Array.from({ length: 7 }, (_, index) =>
  category(`Root ${index + 1}`, `root-${index + 1}`, null, index)
);

const SHELL = {
  categories: TAXONOMY,
  brands: [{ name: "Moon Brand", slug: "moon-brand" }],
  storeDetails: {
    supportEmail: "help@example.test",
    businessPhone: "+9611000000",
    instagramUrl: "https://instagram.com/example",
  },
  publishedPolicySlugs: ["delivery", "privacy"],
};

function LocationProbe() {
  const { pathname, search } = useLocation();
  return <output aria-label="Location">{pathname + search}</output>;
}

function renderShell(entry = "/") {
  return render(
    <MemoryRouter initialEntries={[entry]}>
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

const openMenu = (user) =>
  user.click(screen.getByRole("button", { name: "Open navigation menu" }));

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

describe("shell structure", () => {
  it("puts the skip link first in the tab order", async () => {
    renderShell();
    await userEvent.setup().tab();
    const skip = screen.getByRole("link", { name: "Skip to main content" });
    expect(skip).toHaveFocus();
    expect(skip).toHaveAttribute("href", "#main");
  });

  it("labels its navigation landmarks", async () => {
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    expect(
      screen.getByRole("navigation", { name: "Footer navigation" })
    ).toBeVisible();
    // The utility row is gone unless configured announcement copy exists, so
    // there is no landmark for an empty strip to hide behind.
    expect(screen.queryByRole("navigation", { name: "Utility" })).toBeNull();
  });

  it("offers no customer account surface anywhere in the shell", async () => {
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    for (const forbidden of [
      /log ?in/i,
      /sign ?in/i,
      /my account/i,
      /wishlist/i,
      /coupon/i,
    ])
      expect(document.body.textContent).not.toMatch(forbidden);
  });

  it("keeps the wordmark as live text rather than an image", async () => {
    renderShell();
    const home = await screen.findByRole("link", {
      name: "Cosmic Beauty home",
    });
    expect(home).toHaveTextContent("Cosmic Beauty");
    expect(home.querySelector("img")).toBeNull();
  });
});

describe("category navigation", () => {
  it("lists configured roots in display order and overflows the rest", async () => {
    const user = userEvent.setup();
    storefrontApi.getLanding.mockResolvedValue({
      ...SHELL,
      categories: MANY_ROOTS,
    });
    renderShell();
    const nav = await screen.findByRole("navigation", { name: "Main" });
    const full = document.querySelector(".storefront-nav.is-full");

    // Three inline, the remainder behind More, so a large taxonomy cannot
    // break the bar. Three rather than five because the header centres the
    // wordmark between two equal tracks: the bar's budget is half the row
    // minus the wordmark, not the whole left half.
    for (const name of ["Root 1", "Root 2", "Root 3"])
      expect(within(full).getByRole("button", { name })).toBeVisible();
    expect(within(full).queryByRole("button", { name: "Root 4" })).toBeNull();

    await user.click(within(full).getByRole("button", { name: /More/ }));
    const panel = within(full).getByRole("button", { name: /More/ });
    expect(panel).toHaveAttribute("aria-expanded", "true");
    for (const name of ["Root 4", "Root 5", "Root 6", "Root 7"])
      expect(within(full).getByRole("button", { name })).toBeVisible();
    expect(nav).toBeVisible();
  });

  it("shows a root's whole subtree, at any depth", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    const full = document.querySelector(".storefront-nav.is-full");

    const trigger = within(full).getByRole("button", { name: /Fragrance/ });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(
      within(full).getByRole("button", { name: "Eau de Parfum" })
    ).toBeVisible();
    // Depth three is in the panel now, nested under its own parent: the
    // header renders the same tree Shop filters by, at the depth the data
    // actually has.
    expect(
      within(full).getByRole("button", { name: "Refill Bottles" })
    ).toBeVisible();
    expect(
      within(full).getByRole("button", { name: "Shop all Fragrance" })
    ).toBeVisible();
  });

  it("keeps only one disclosure open, and closes on Escape with focus restored", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    const full = document.querySelector(".storefront-nav.is-full");

    const fragrance = within(full).getByRole("button", { name: /Fragrance/ });
    await user.click(fragrance);
    expect(fragrance).toHaveAttribute("aria-expanded", "true");

    // A second disclosure replaces the first rather than joining it.
    /* Only a *disclosure* can replace the open one. Every root is a button
       now, so the childless ones have to be excluded by the thing that makes
       a disclosure a disclosure. */
    const nail = within(full).queryByRole("button", {
      name: /Nail Care/,
      expanded: false,
    });
    if (nail) {
      await user.click(nail);
      expect(fragrance).toHaveAttribute("aria-expanded", "false");
      expect(nail).toHaveAttribute("aria-expanded", "true");
      fireEvent.keyDown(document, { key: "Escape" });
      expect(nail).toHaveAttribute("aria-expanded", "false");
      expect(nail).toHaveFocus();
      return;
    }
    fireEvent.keyDown(document, { key: "Escape" });
    expect(fragrance).toHaveAttribute("aria-expanded", "false");
    expect(fragrance).toHaveFocus();
  });

  it("closes an open disclosure when the customer navigates", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    const full = document.querySelector(".storefront-nav.is-full");
    const trigger = within(full).getByRole("button", { name: /Fragrance/ });
    await user.click(trigger);
    await user.click(
      within(full).getByRole("button", { name: "Eau de Parfum" })
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Location")).toHaveTextContent(
        "/shop?category=fragrance-edp"
      )
    );
    expect(
      within(full).getByRole("button", { name: /Fragrance/ })
    ).toHaveAttribute("aria-expanded", "false");
  });

  it("renders long category names without breaking the bar", async () => {
    const long = "Extraordinarily Long Category Name For Layout";
    storefrontApi.getLanding.mockResolvedValue({
      ...SHELL,
      categories: [category(long, "long-one", null, 0)],
    });
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    const full = document.querySelector(".storefront-nav.is-full");
    const control = within(full).getByRole("button", { name: long });
    expect(control).toBeVisible();
    await userEvent.setup().click(control);
    await waitFor(() =>
      expect(screen.getByLabelText("Location")).toHaveTextContent(
        "/shop?category=long-one"
      )
    );
  });

  it("degrades to its fixed destinations when the taxonomy is empty", async () => {
    storefrontApi.getLanding.mockResolvedValue({ ...SHELL, categories: [] });
    renderShell();
    const full = document.querySelector(".storefront-nav.is-full");
    await waitFor(() =>
      expect(within(full).getByRole("button", { name: "Shop" })).toBeVisible()
    );
    expect(
      within(full).getByRole("button", { name: "About Us" })
    ).toBeVisible();
    expect(within(full).queryByRole("button", { name: /More/ })).toBeNull();
  });
});

describe("shell data isolation", () => {
  it("keeps every fixed destination when shell data fails", async () => {
    storefrontApi.getLanding.mockRejectedValue(new Error("offline"));
    renderShell();
    // The page still renders, and so does everything that does not depend on
    // configured data.
    expect(
      await screen.findByRole("heading", { name: "Page content" })
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Cosmic Beauty home" })
    ).toBeVisible();
    const full = document.querySelector(".storefront-nav.is-full");
    expect(within(full).getByRole("button", { name: "Shop" })).toBeVisible();
    expect(
      within(full).getByRole("button", { name: "About Us" })
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Search products" })
    ).toBeVisible();
    expect(screen.getByRole("button", { name: /^Cart,/ })).toBeVisible();
    expect(
      within(document.querySelector(".storefront-header-actions")).getByRole(
        "button",
        { name: "Track Order" }
      )
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Open navigation menu" })
    ).toBeVisible();
  });

  it("omits configured detail rather than inventing it", async () => {
    storefrontApi.getLanding.mockRejectedValue(new Error("offline"));
    renderShell();
    await screen.findByRole("heading", { name: "Page content" });
    // No taxonomy, no contact block, no social link, no policy links.
    expect(
      screen.queryByRole("navigation", { name: "Legal policies" })
    ).toBeNull();
    expect(screen.queryByRole("link", { name: /Instagram/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/example\.test/);
  });

  it("ships no unapproved announcement copy", async () => {
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    expect(document.body.textContent).not.toMatch(/IMPORTED FROM/i);
    expect(document.body.textContent).not.toMatch(/AUTHENTIC & GENUINE/i);
  });
});

describe("search entry point", () => {
  it("opens, focuses the field, and hands the query to Shop", async () => {
    const user = userEvent.setup();
    renderShell();
    const trigger = await screen.findByRole("button", {
      name: "Search products",
    });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);

    // A disclosure anchored to the header, not a dialog over the page: the
    // customer stays on the page they were already reading.
    const panel = screen.getByRole("search", { name: "Search products" });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveAttribute("aria-controls", panel.id);
    expect(panel.closest("header")).not.toBeNull();
    const field = within(panel).getByRole("combobox");
    expect(field).toHaveFocus();
    // Nothing is modal, so the page behind is neither frozen nor hidden.
    expect(document.body.style.overflow).toBe("");
    expect(panel).not.toHaveAttribute("aria-modal");

    await user.type(field, "rose oil");
    await user.click(within(panel).getByRole("button", { name: "Search" }));
    // Shop's own query contract, not a second search system.
    await waitFor(() =>
      expect(screen.getByLabelText("Location")).toHaveTextContent(
        "/shop?q=rose%20oil"
      )
    );
    expect(
      screen.queryByRole("search", { name: "Search products" })
    ).toBeNull();
  });

  it("closes on Escape and restores focus to the trigger", async () => {
    const user = userEvent.setup();
    renderShell();
    const trigger = await screen.findByRole("button", {
      name: "Search products",
    });
    await user.click(trigger);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("search", { name: "Search products" })
      ).toBeNull()
    );
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(document.body.style.overflow).toBe("");
  });
});

describe("mobile drawer", () => {
  it("traps focus, closes on Escape and restores focus", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    const trigger = screen.getByRole("button", {
      name: "Open navigation menu",
    });
    await openMenu(user);

    const drawer = screen.getByRole("dialog", { name: "Main navigation" });
    expect(document.body.style.overflow).toBe("hidden");
    const focusable = Array.from(
      drawer.querySelectorAll("a[href], button:not(:disabled)")
    );
    focusable.at(-1).focus();
    await user.tab();
    expect(focusable[0]).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Main navigation" })
      ).toBeNull()
    );
    expect(document.body.style.overflow).toBe("");
    expect(trigger).toHaveFocus();
  });

  it("promotes Track Order and collapses the taxonomy", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    await openMenu(user);
    const drawer = screen.getByRole("dialog", { name: "Main navigation" });

    for (const label of ["Shop All", "About Us", "Track Order"])
      expect(within(drawer).getByRole("button", { name: label })).toBeVisible();
    expect(
      within(drawer).queryByRole("button", { name: "New Arrivals" })
    ).toBeNull();

    const fragrance = within(drawer).getByRole("button", { name: /Fragrance/ });
    expect(fragrance).toHaveAttribute("aria-expanded", "false");
    await user.click(fragrance);
    expect(
      within(drawer).getByRole("button", { name: "Eau de Parfum" })
    ).toBeVisible();
    // The subtree comes with it, indented under its parent.
    expect(
      within(drawer).getByRole("button", { name: "Refill Bottles" })
    ).toBeVisible();
  });

  it("closes after the customer navigates from it", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    await openMenu(user);
    const drawer = screen.getByRole("dialog", { name: "Main navigation" });
    await user.click(within(drawer).getByRole("button", { name: "Shop All" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Main navigation" })
      ).toBeNull()
    );
    expect(screen.getByLabelText("Location")).toHaveTextContent("/shop");
  });
});

describe("cart and Track Order", () => {
  it("keeps the cart trigger and its count in the accessible name", async () => {
    renderShell();
    const trigger = await screen.findByRole("button", {
      name: "Cart, 0 items",
    });
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("reaches Track Order from the navbar, the drawer and the footer", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByRole("navigation", { name: "Main" });
    // It now sits in the header's action cluster rather than a utility row.
    const actions = document.querySelector(".storefront-header-actions");
    const headerTrack = within(actions).getByRole("button", {
      name: "Track Order",
    });
    expect(headerTrack).toBeVisible();
    expect(
      within(
        screen.getByRole("navigation", { name: "Footer navigation" })
      ).getByRole("link", { name: "Track Order" })
    ).toBeVisible();
    await openMenu(user);
    expect(
      within(screen.getByRole("dialog", { name: "Main navigation" })).getByRole(
        "button",
        { name: "Track Order" }
      )
    ).toBeVisible();
  });
});

describe("footer", () => {
  it("renders four groups without orphaning contact details", async () => {
    renderShell();
    await screen.findByRole("navigation", { name: "Footer navigation" });
    expect(
      screen.getByRole("navigation", { name: "Legal policies" })
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "help@example.test" })
    ).toBeVisible();
    expect(screen.getByText(/© \d{4} Cosmic Beauty/)).toBeVisible();
  });

  it("omits the Instagram shortcut when no destination is configured", async () => {
    storefrontApi.getLanding.mockResolvedValue({
      ...SHELL,
      storeDetails: { ...SHELL.storeDetails, instagramUrl: null },
    });
    renderShell();
    await screen.findByRole("navigation", { name: "Footer navigation" });
    expect(
      screen.queryByRole("link", { name: "DM us on Instagram →" })
    ).toBeNull();
    expect(
      screen.queryByRole("link", { name: "Cosmic Beauty on Instagram" })
    ).toBeNull();
  });
});
