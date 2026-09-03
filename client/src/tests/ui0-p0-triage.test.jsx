import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CartProvider } from "../context/CartContext.jsx";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import CartDrawer from "../components/CartDrawer.jsx";
import StorefrontLandingPage from "../pages/StorefrontLandingPage.jsx";
import StorefrontShopPage from "../pages/StorefrontShopPage.jsx";
import StorefrontCartPage from "../pages/StorefrontCartPage.jsx";
import StorefrontCheckoutPage from "../pages/StorefrontCheckoutPage.jsx";
import StorefrontProductPage from "../pages/StorefrontProductPage.jsx";
import StorefrontTrackOrderPage from "../pages/StorefrontTrackOrderPage.jsx";
import StorefrontAboutPage from "../pages/StorefrontAboutPage.jsx";
import StorefrontPolicyPage from "../pages/StorefrontPolicyPage.jsx";
import StorefrontMessagePage from "../pages/StorefrontMessagePage.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

vi.mock("../services/storefrontApi.js", () => ({
  getLanding: vi.fn(),
  getProducts: vi.fn(),
  getProduct: vi.fn(),
  getAboutContent: vi.fn(),
  getPolicyContent: vi.fn(),
  validateCart: vi.fn(),
  validateCheckout: vi.fn(),
  placeOrder: vi.fn(),
  trackOrder: vi.fn(),
  storefrontImageUrl: (id, rendition, version) =>
    `/images/${id}/${rendition}?v=${version}`,
  contentImageUrl: (id, rendition, version) =>
    `/content/${id}/${rendition}?v=${version}`,
}));

// A taxonomy that shares no names with the retired hard-coded arrays, so any
// test that passes here is reading configured data rather than a constant.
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
  category("Eau de Parfum", "fragrance-eau-de-parfum", "fragrance", 0),
  category("Travel Sprays", "fragrance-travel-sprays", "fragrance", 1),
  // A third level exists in the data and must not reach the header.
  category(
    "Refill Bottles",
    "fragrance-travel-sprays-refill",
    "fragrance-travel-sprays",
    0
  ),
];

const LANDING = {
  categories: TAXONOMY,
  brands: [],
  featuredProducts: [],
  discoveryProducts: [],
  heroSlides: [],
  storeDetails: null,
  homepage: null,
  publishedPolicySlugs: [],
};

const item = { slug: "moon-serum", quantity: 1, selections: [] };
const row = {
  index: 0,
  reference: item,
  status: "valid",
  product: { slug: "moon-serum", name: "Moon Serum", primaryImage: null },
  selections: [],
  regularPriceCents: 3000,
  salePriceCents: null,
  unitPriceCents: 3000,
  lineTotalCents: 3000,
  effectiveQuantity: 1,
  quantityAdjusted: false,
  canIncrement: true,
};
const cartResponse = {
  items: [row],
  subtotalCents: 3000,
  allPurchasable: true,
};
const checkoutResponse = {
  ...cartResponse,
  navigation: { categories: [], brands: [] },
  storeDetails: null,
  publishedPolicySlugs: [],
  deliveryOptions: [{ id: "beirut", label: "Inside Beirut", feeCents: 200 }],
  deliveryFeeCents: 0,
  totalCents: 3000,
  fieldErrors: {},
  readyToPlace: false,
  customer: {},
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderRoute(element, { path = "/", entries = ["/"] } = {}) {
  return render(
    <MemoryRouter initialEntries={entries}>
      <CartProvider>
        <Routes>
          <Route path={path} element={element} />
        </Routes>
      </CartProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  document.title = "";
  storefrontApi.getLanding.mockResolvedValue(LANDING);
  storefrontApi.validateCart.mockResolvedValue(cartResponse);
  storefrontApi.validateCheckout.mockResolvedValue(checkoutResponse);
});

// ---------------------------------------------------------------- P0-1

describe("P0-1 document titles", () => {
  it("never lets a public page identify itself as Admin", async () => {
    renderRoute(<StorefrontLandingPage />);
    await waitFor(() => expect(document.title).toBe("Cosmic Beauty"));
    expect(document.title).not.toMatch(/admin/i);
  });

  it("names the Shop", async () => {
    storefrontApi.getProducts.mockResolvedValue({
      products: [],
      pagination: { total: 0, page: 1, limit: 24, totalPages: 0 },
      filters: { categories: TAXONOMY, brands: [], priceRange: {} },
      appliedFilters: {
        q: "",
        category: null,
        brand: null,
        sort: "recommended",
      },
      notice: null,
      storeDetails: null,
    });
    renderRoute(<StorefrontShopPage />, { path: "/shop", entries: ["/shop"] });
    await waitFor(() => expect(document.title).toBe("Shop · Cosmic Beauty"));
  });

  it("names a product by its own name", async () => {
    storefrontApi.getProduct.mockResolvedValue({
      product: {
        slug: "moon-serum",
        name: "Moon Serum",
        brand: null,
        sellableMode: "simple",
        setType: null,
        minimumPriceCents: 3000,
        maximumPriceCents: 3000,
        minimumRegularPriceCents: 3000,
        maximumRegularPriceCents: 3000,
        onSale: false,
        available: true,
        availableQuantity: 4,
        description: "",
        gallery: [],
        optionTypes: [],
        variations: [],
        quickFacts: [],
        setComponents: [],
        categoryBreadcrumb: [],
      },
      navigation: { categories: TAXONOMY, brands: [] },
      completeLook: [],
      similarProducts: [],
      storeDetails: null,
      publishedPolicySlugs: [],
    });
    renderRoute(<StorefrontProductPage />, {
      path: "/products/:slug",
      entries: ["/products/moon-serum"],
    });
    await waitFor(() =>
      expect(document.title).toBe("Moon Serum · Cosmic Beauty")
    );
  });

  it("names Cart, Checkout, Track Order, About, a policy and the 404", async () => {
    const cases = [
      [<StorefrontCartPage key="cart" />, "Cart · Cosmic Beauty", "/cart"],
      [
        <StorefrontCheckoutPage key="checkout" />,
        "Checkout · Cosmic Beauty",
        "/checkout",
      ],
      [
        <StorefrontTrackOrderPage key="track" />,
        "Track Order · Cosmic Beauty",
        "/track-order",
      ],
      [<StorefrontAboutPage key="about" />, "About · Cosmic Beauty", "/about"],
      [
        <StorefrontPolicyPage
          key="policy"
          slug="delivery"
          fallbackTitle="Delivery Policy"
        />,
        "Delivery Policy · Cosmic Beauty",
        "/delivery-policy",
      ],
      [
        <StorefrontMessagePage
          key="missing"
          title="Page not found"
          message="The page you requested does not exist."
        />,
        "Page not found · Cosmic Beauty",
        "/nope",
      ],
    ];
    storefrontApi.getAboutContent.mockResolvedValue({ about: null });
    storefrontApi.getPolicyContent.mockResolvedValue({ policy: null });
    for (const [element, expected, path] of cases) {
      document.title = "";
      const view = renderRoute(element, { path, entries: [path] });
      await waitFor(() => expect(document.title).toBe(expected));
      expect(document.title).not.toMatch(/admin/i);
      view.unmount();
    }
  });
});

// ---------------------------------------------------------------- P0-3

describe("P0-3 configured categories", () => {
  const openMenu = async (user) =>
    user.click(screen.getByRole("button", { name: "Open navigation menu" }));

  const rootControls = (menu) =>
    Array.from(
      menu.querySelectorAll(
        ".storefront-menu-accordion > button, .storefront-menu-accordion-link"
      )
    ).map((node) => node.textContent.trim());

  it("renders the configured taxonomy, in display order, with no names in code", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <CartProvider>
          <StorefrontHeader categories={TAXONOMY} brands={[]} />
        </CartProvider>
      </MemoryRouter>
    );
    await openMenu(user);

    const menu = screen.getByRole("dialog", { name: "Main navigation" });
    // Exactly the configured roots, in their configured displayOrder.
    expect(rootControls(menu)).toEqual(["Fragrance", "Nail Care"]);

    // The retired hard-coded names cannot appear when they are not configured.
    for (const retired of [
      "Makeup",
      "Skincare",
      "Haircare",
      "Supplements",
      "Body Care",
    ])
      expect(menu.textContent).not.toMatch(new RegExp(retired, "i"));
  });

  it("discloses immediate children without cluttering the shell with deeper levels", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <CartProvider>
          <StorefrontHeader categories={TAXONOMY} brands={[]} />
        </CartProvider>
      </MemoryRouter>
    );
    await openMenu(user);
    const menu = screen.getByRole("dialog", { name: "Main navigation" });

    // Roots start collapsed: a real catalogue rendered flat is unreadable.
    const fragrance = within(menu).getByRole("button", { name: /Fragrance/ });
    expect(fragrance).toHaveAttribute("aria-expanded", "false");
    expect(
      within(menu).queryByRole("link", { name: "Eau de Parfum" })
    ).toBeNull();

    await user.click(fragrance);
    expect(fragrance).toHaveAttribute("aria-expanded", "true");
    expect(
      within(menu).getByRole("link", { name: "Eau de Parfum" })
    ).toBeInTheDocument();
    expect(
      within(menu).getByRole("link", { name: "Travel Sprays" })
    ).toBeInTheDocument();

    // The third level is deliberately not listed in the shell...
    expect(
      within(menu).queryByRole("link", { name: "Refill Bottles" })
    ).toBeNull();
    // ...but the taxonomy still carries it, and Shop is the door to it. The
    // shell simplifies presentation; it never flattens the model.
    expect(
      TAXONOMY.some(
        (category) =>
          category.slug === "fragrance-travel-sprays-refill" &&
          category.parentSlug === "fragrance-travel-sprays"
      )
    ).toBe(true);
    expect(
      within(menu).getByRole("link", { name: "Shop all Fragrance" })
    ).toHaveAttribute("href", "/shop?category=fragrance");
  });

  it("survives an empty taxonomy without crashing", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <CartProvider>
          <StorefrontHeader categories={[]} brands={[]} />
        </CartProvider>
      </MemoryRouter>
    );
    await openMenu(user);
    const menu = screen.getByRole("dialog", { name: "Main navigation" });
    expect(rootControls(menu)).toEqual([]);
    // The fixed destinations are unaffected by an empty catalogue.
    for (const label of ["Shop All", "New Arrivals", "About Us", "Track Order"])
      expect(within(menu).getByRole("link", { name: label })).toBeVisible();
  });

  it("drives Shop by Category from the configured taxonomy", async () => {
    renderRoute(<StorefrontLandingPage />);
    const grid = await screen.findByRole("link", { name: /FRAGRANCE/ });
    expect(grid).toHaveAttribute("href", "/shop?category=fragrance");
    expect(screen.getByRole("link", { name: /NAIL CARE/ })).toBeInTheDocument();
    // Only roots belong in the grid, and no retired name can appear.
    expect(screen.queryByRole("link", { name: /EAU DE PARFUM/ })).toBeNull();
    // Only configured roots reach the grid.
    const gridElement = document.querySelector(".storefront-category-grid");
    expect(gridElement.querySelectorAll("a")).toHaveLength(2);
  });
});

// ---------------------------------------------------------------- P0-4

describe("P0-4 revalidation keeps the last valid summary", () => {
  function seedCart() {
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([item, { ...item, slug: "star-balm" }])
    );
  }

  it("does not blank the Cart page while revalidating a quantity change", async () => {
    const user = userEvent.setup();
    const twoLines = {
      items: [
        row,
        {
          ...row,
          index: 1,
          product: { ...row.product, slug: "star-balm", name: "Star Balm" },
        },
      ],
      subtotalCents: 6000,
      allPurchasable: true,
    };
    seedCart();
    storefrontApi.validateCart.mockResolvedValue(twoLines);
    renderRoute(<StorefrontCartPage />, { path: "/cart", entries: ["/cart"] });
    expect(await screen.findByText("Moon Serum")).toBeVisible();

    // Hold the next response open so the page is observed mid-revalidation.
    const pending = deferred();
    storefrontApi.validateCart.mockReturnValueOnce(pending.promise);
    await user.click(
      screen.getByRole("button", { name: "Increase Moon Serum quantity" })
    );

    await waitFor(() =>
      expect(storefrontApi.validateCart).toHaveBeenCalledTimes(2)
    );
    // Real product information survives; nothing is reported as unavailable.
    expect(screen.getByText("Moon Serum")).toBeVisible();
    expect(screen.getByText("Star Balm")).toBeVisible();
    expect(screen.queryByText("Unavailable item")).toBeNull();

    pending.resolve(twoLines);
    await waitFor(() => expect(screen.getByText("Moon Serum")).toBeVisible());
  });

  it("does not blank the Cart drawer while revalidating", async () => {
    const user = userEvent.setup();
    localStorage.setItem("cosmicBeauty.guestCart.v1", JSON.stringify([item]));
    render(
      <MemoryRouter>
        <CartProvider>
          <CartDrawer open onClose={() => {}} triggerRef={{ current: null }} />
        </CartProvider>
      </MemoryRouter>
    );
    expect(await screen.findByText("Moon Serum")).toBeVisible();

    const pending = deferred();
    storefrontApi.validateCart.mockReturnValueOnce(pending.promise);
    await user.click(
      screen.getByRole("button", { name: /Increase .*Moon Serum/i })
    );
    await waitFor(() =>
      expect(storefrontApi.validateCart).toHaveBeenCalledTimes(2)
    );
    expect(screen.getByText("Moon Serum")).toBeVisible();
    expect(screen.queryByText("Unavailable item")).toBeNull();
    pending.resolve(cartResponse);
  });

  it("keeps the Checkout summary while typing, and blocks Place Order until it settles", async () => {
    const user = userEvent.setup();
    localStorage.setItem("cosmicBeauty.guestCart.v1", JSON.stringify([item]));
    renderRoute(<StorefrontCheckoutPage />, {
      path: "/checkout",
      entries: ["/checkout"],
    });
    expect(await screen.findByText("Moon Serum")).toBeVisible();

    const pending = deferred();
    storefrontApi.validateCheckout.mockReturnValueOnce(pending.promise);
    await user.type(screen.getByLabelText(/Full Name/), "Luna");

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /Validating|Place Order/ })
      ).toBeDisabled()
    );
    // The summary the customer was reading is still the summary on screen.
    expect(screen.getByText("Moon Serum")).toBeVisible();
    expect(screen.queryByText("Unavailable item")).toBeNull();

    pending.resolve(checkoutResponse);
    await waitFor(() => expect(screen.getByText("Moon Serum")).toBeVisible());
  });

  it("retains the summary on a transient failure, offers retry, and withholds readiness", async () => {
    localStorage.setItem("cosmicBeauty.guestCart.v1", JSON.stringify([item]));
    renderRoute(<StorefrontCartPage />, { path: "/cart", entries: ["/cart"] });
    expect(await screen.findByText("Moon Serum")).toBeVisible();

    storefrontApi.validateCart.mockRejectedValueOnce(
      new Error("Connection lost.")
    );
    // Retrying re-runs validation; the rejection lands on that attempt.
    await userEvent
      .setup()
      .click(
        screen.getByRole("button", { name: "Increase Moon Serum quantity" })
      );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connection lost."
    );
    // Product information is retained rather than fabricated as unavailable...
    expect(screen.getByText("Moon Serum")).toBeVisible();
    expect(screen.queryByText("Unavailable item")).toBeNull();
    // ...but a failed verdict never grants permission to advance.
    expect(
      screen.queryByRole("link", { name: "PROCEED TO CHECKOUT" })
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "PROCEED TO CHECKOUT" })
    ).toBeDisabled();
  });

  it("still reports a line the server says is unavailable", async () => {
    localStorage.setItem("cosmicBeauty.guestCart.v1", JSON.stringify([item]));
    storefrontApi.validateCart.mockResolvedValue({
      items: [
        {
          index: 0,
          reference: item,
          status: "unavailable",
          message: "Moon Serum is sold out.",
          product: null,
        },
      ],
      subtotalCents: 0,
      allPurchasable: false,
    });
    renderRoute(<StorefrontCartPage />, { path: "/cart", entries: ["/cart"] });
    expect(await screen.findByText("Moon Serum is sold out.")).toBeVisible();
    expect(screen.getByText("Unavailable item")).toBeVisible();
  });

  it("discards a stale response that lands after the basket changed", async () => {
    const user = userEvent.setup();
    localStorage.setItem("cosmicBeauty.guestCart.v1", JSON.stringify([item]));
    // The first response is what authorises a further unit at all, so it
    // settles before the basket is touched; the request the click starts is
    // the one left in flight to land stale.
    storefrontApi.validateCart.mockResolvedValueOnce({
      ...cartResponse,
      items: [{ ...row, remainingQuantity: 4 }],
    });
    renderRoute(<StorefrontCartPage />, { path: "/cart", entries: ["/cart"] });
    expect(await screen.findByText("Moon Serum")).toBeVisible();

    const stale = deferred();
    storefrontApi.validateCart.mockReturnValueOnce(stale.promise);
    await user.click(
      screen.getByRole("button", { name: /Increase .*quantity/i })
    );
    await waitFor(() =>
      expect(storefrontApi.validateCart).toHaveBeenCalledTimes(2)
    );
    const fresh = {
      items: [
        {
          ...row,
          effectiveQuantity: 3,
          remainingQuantity: 2,
          lineTotalCents: 6000,
        },
      ],
      subtotalCents: 6000,
      allPurchasable: true,
    };
    storefrontApi.validateCart.mockResolvedValue(fresh);
    await user.click(
      screen.getByRole("button", { name: /Increase .*quantity/i })
    );
    await waitFor(() =>
      expect(storefrontApi.validateCart).toHaveBeenCalledTimes(3)
    );
    const subtotal = () =>
      document.querySelector(".storefront-cart-summary strong").textContent;
    await waitFor(() => expect(subtotal()).toBe("USD 60.00"));

    // The first request finally answers for the superseded basket.
    stale.resolve(cartResponse);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(subtotal()).toBe("USD 60.00");
  });
});
