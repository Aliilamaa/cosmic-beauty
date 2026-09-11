import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import StorefrontLayout from "../layouts/StorefrontLayout.jsx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StorefrontShopPage from "../pages/StorefrontShopPage.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

vi.mock("../services/storefrontApi.js", () => ({
  getProducts: vi.fn(),
  getLanding: vi.fn(),
  storefrontImageUrl: vi.fn(
    (id, rendition, version) =>
      `/api/storefront/images/${id}/${rendition}?v=${version}`
  ),
}));

const product = (index, overrides = {}) => ({
  slug: `product-${index}`,
  name: `Product ${index}`,
  brand: { name: "Moon Brand", slug: "moon-brand" },
  sellableMode: "simple",
  setType: "none",
  actionType: "add_to_cart",
  minimumRegularPriceCents: 3000,
  maximumRegularPriceCents: 3000,
  minimumPriceCents: 2500,
  maximumPriceCents: 2500,
  onSale: true,
  primaryImage: {
    id: `image-${index}`,
    version: 2,
    altText: `Product ${index}`,
  },
  ...overrides,
});

function response(filters = {}) {
  const categoryName = {
    makeup: "Makeup",
    "makeup-face": "Face",
    "makeup-face-eyes": "Eyes",
  }[filters.category];
  return {
    products: [
      product(1),
      product(2, { actionType: "choose_options", onSale: false }),
    ],
    pagination: {
      total: 26,
      page: Number(filters.page || 1),
      limit: 24,
      totalPages: 2,
    },
    filters: {
      categories: [
        { name: "Makeup", slug: "makeup", parentSlug: null, displayOrder: 0 },
        {
          name: "Face",
          slug: "makeup-face",
          parentSlug: "makeup",
          displayOrder: 0,
        },
        {
          name: "Eyes",
          slug: "makeup-face-eyes",
          parentSlug: "makeup-face",
          displayOrder: 0,
        },
      ],
      brands: [{ name: "Moon Brand", slug: "moon-brand" }],
      priceRange: { minimumPriceCents: 1000, maximumPriceCents: 9000 },
    },
    appliedFilters: {
      q: filters.q || "",
      category: filters.category
        ? { slug: filters.category, name: categoryName || null }
        : null,
      brand: filters.brand
        ? {
            slug: filters.brand,
            name: filters.brand === "moon-brand" ? "Moon Brand" : null,
          }
        : null,
      minPrice: filters.minPrice || "",
      maxPrice: filters.maxPrice || "",
      sort: filters.sort || "recommended",
    },
    notice: null,
    publishedPolicySlugs: ["delivery", "privacy"],
    storeDetails: {
      supportEmail: "hello@example.test",
      businessPhone: "+9611000000",
      instagramUrl: "https://instagram.com/cosmic",
    },
  };
}

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="Current location">
        {location.pathname}
        {location.search}
      </output>
      <button type="button" onClick={() => navigate(-1)}>
        History back
      </button>
      <button type="button" onClick={() => navigate(1)}>
        History forward
      </button>
    </>
  );
}

function renderShop(initialEntry = "/shop") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route element={<StorefrontLayout />}>
          <Route
            path="/shop"
            element={
              <>
                <StorefrontShopPage />
                <LocationProbe />
              </>
            }
          />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  // The shell fetches its own navigation data now that it is a layout.
  storefrontApi.getLanding.mockResolvedValue({
    categories: [],
    brands: [],
    storeDetails: null,
    publishedPolicySlugs: ["delivery", "privacy"],
  });
  vi.clearAllMocks();
  storefrontApi.getProducts.mockImplementation(async (filters) =>
    response(filters)
  );
});

afterEach(() => {
  vi.useRealTimers();
  document.body.style.overflow = "";
});

describe("public Shop page", () => {
  it("restores combined URL filters, recursive choices, cards, images, and pagination", async () => {
    renderShop(
      "/shop?category=makeup-face-eyes&brand=moon-brand&minPrice=10&maxPrice=50&sort=price-asc&page=2"
    );
    expect(await screen.findByText("26 products")).toBeVisible();
    expect(storefrontApi.getProducts).toHaveBeenCalledWith({
      category: "makeup-face-eyes",
      brand: "moon-brand",
      minPrice: "10",
      maxPrice: "50",
      sort: "price-asc",
      page: "2",
    });
    const user = userEvent.setup();
    const searchbox = screen.getByRole("searchbox", {
      name: "Search products",
    });
    const toolbar = searchbox.closest(".storefront-shop-toolbar");
    expect(
      within(toolbar).getByRole("button", { name: "Search products" })
    ).toBeInTheDocument();
    // Category and Brand are toolbar popovers now, not a permanent rail and
    // not a native select -- both open on their own trigger, downward.
    expect(
      within(toolbar).getByRole("button", { name: "Category Eyes" })
    ).toBeInTheDocument();
    const brandTrigger = within(toolbar).getByRole("button", {
      name: "Brand Moon Brand",
    });
    await user.click(brandTrigger);
    expect(
      screen.getByRole("option", { name: "All brands" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Moon Brand", selected: true })
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(brandTrigger).toHaveFocus();

    await user.click(
      within(toolbar).getByRole("button", { name: "Category Eyes" })
    );
    /* The applied category opens its own ancestor path and nothing else,
       and the leaf is the one marked current. */
    expect(screen.getByRole("button", { name: "Eyes" })).toHaveAttribute(
      "aria-current",
      "true"
    );
    expect(
      screen.getByRole("button", { name: "Collapse Makeup" })
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.queryByRole("complementary", { name: "Shop filters" })
    ).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Sort" })).toHaveValue(
      "price-asc"
    );
    /* First row eager: at the widest grid the first four cards are the ones
       on screen when the page settles, and deferring those is the one case
       loading="lazy" is not for. Cards past the first row stay lazy -- see
       "loads only the first row of card images eagerly". */
    expect(screen.getByRole("img", { name: "Product 1" })).toHaveAttribute(
      "loading",
      "eager"
    );
    expect(storefrontApi.storefrontImageUrl).toHaveBeenCalledWith(
      "image-1",
      "thumbnail",
      2
    );
    expect(
      screen.getAllByRole("link", { name: "Product 1" })[0]
    ).toHaveAttribute("href", "/products/product-1");
    expect(
      screen.getAllByRole("link", { name: "Product 1" })[1]
    ).toHaveAttribute("title", "Product 1");
    expect(
      screen.getByRole("link", { name: "CHOOSE OPTIONS" })
    ).toHaveAttribute("href", "/products/product-2");
    expect(
      screen.getByRole("button", { name: /Add Product 1 to cart/ })
    ).toBeEnabled();
    expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute(
      "href",
      expect.stringContaining("category=makeup-face-eyes")
    );
    expect(screen.queryByText("Price (USD)")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Minimum")).not.toBeInTheDocument();
    expect(
      screen
        .getByText("26 products")
        .closest(".storefront-shop-results")
        ?.closest(".storefront-shop")
    ).not.toBeNull();
  });

  it("synchronizes nested Category selection with URL history and resets page", async () => {
    const user = userEvent.setup();
    renderShop("/shop?page=2");
    await screen.findByText("26 products");
    // Collapsed inside the popover until the trigger opens it.
    expect(screen.queryByRole("button", { name: "Face" })).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Category All categories" })
    );
    /* Collapsed by default: only roots are rendered until a branch is
       opened, which is the whole point of the tree. */
    expect(screen.queryByRole("button", { name: "Face" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Expand Makeup" }));
    await user.click(screen.getByRole("button", { name: "Expand Face" }));
    await user.click(screen.getByRole("button", { name: "Eyes" }));
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?category=makeup-face-eyes"
    );
    expect(screen.getByLabelText("Current location").textContent).not.toContain(
      "page="
    );

    await user.click(screen.getByRole("button", { name: "History back" }));
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?page=2"
    );
    await user.click(screen.getByRole("button", { name: "History forward" }));
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?category=makeup-face-eyes"
    );
  });

  it("synchronizes Brand selection with combined filters and URL history", async () => {
    const user = userEvent.setup();
    renderShop("/shop?category=makeup&page=2");
    await screen.findByText("26 products");
    const brand = screen.getByRole("button", { name: "Brand All brands" });

    await user.click(brand);
    await user.click(screen.getByRole("option", { name: "Moon Brand" }));
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?category=makeup&brand=moon-brand"
    );
    expect(screen.getByLabelText("Current location").textContent).not.toContain(
      "page="
    );

    await user.click(screen.getByRole("button", { name: "History back" }));
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?category=makeup&page=2"
    );
    await user.click(screen.getByRole("button", { name: "History forward" }));
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?category=makeup&brand=moon-brand"
    );
  });

  it("searches only on submit, never while typing", async () => {
    const user = userEvent.setup();
    renderShop("/shop?page=2&brand=moon-brand");
    await screen.findByText("26 products");
    expect(storefrontApi.getProducts).toHaveBeenCalledTimes(1);
    const input = screen.getByRole("searchbox", { name: "Search products" });

    await user.type(input, " serum ");
    /* The draft is the customer's, not a query: no request, no URL. */
    expect(storefrontApi.getProducts).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?brand=moon-brand&page=2"
    );

    await user.click(screen.getByRole("button", { name: "Search products" }));
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?q=serum&brand=moon-brand"
    );
    await waitFor(() =>
      expect(storefrontApi.getProducts).toHaveBeenCalledTimes(2)
    );
  });

  it("submits the search on Enter and keeps Clear filters out of it", async () => {
    const user = userEvent.setup();
    renderShop();
    await screen.findByText("26 products");
    await user.type(
      screen.getByRole("searchbox", { name: "Search products" }),
      "serum{Enter}"
    );
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?q=serum"
    );
    /* A search is not a filter: no chip echoing the field, and nothing to
       clear. */
    expect(screen.queryByText("Search: serum")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("restores the full result set the instant the field's native clear (x) fires", async () => {
    renderShop("/shop?q=serum");
    await screen.findByText("26 products");
    expect(storefrontApi.getProducts).toHaveBeenCalledTimes(1);
    const input = screen.getByRole("searchbox", { name: "Search products" });
    expect(input).toHaveValue("serum");

    /* jsdom renders no OS chrome, so the field's native x is not a clickable
       node a query can reach. What a real browser does when it is clicked
       is empty the value and fire the "search" DOM event -- both steps are
       reproduced here. No Enter, no Search click: the x is meant to act on
       its own. */
    fireEvent.change(input, { target: { value: "" } });
    fireEvent(input, new Event("search", { bubbles: true }));

    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop"
    );
    expect(screen.getByLabelText("Current location").textContent).not.toContain(
      "q="
    );
    await waitFor(() =>
      expect(storefrontApi.getProducts).toHaveBeenCalledTimes(2)
    );
    expect(storefrontApi.getProducts).toHaveBeenLastCalledWith({});
  });

  it("drops a brand the new category has no products for", async () => {
    const user = userEvent.setup();
    renderShop("/shop?brand=moon-brand");
    await screen.findByText("26 products");
    /* The facet is the server's answer for this context. When it stops
       listing the applied brand, the selection cannot stand. */
    storefrontApi.getProducts.mockImplementation(async (filters) => ({
      ...response(filters),
      filters: { ...response(filters).filters, brands: [] },
    }));
    await user.click(
      screen.getByRole("button", { name: "Category All categories" })
    );
    await user.click(screen.getByRole("button", { name: "Makeup" }));
    await waitFor(() =>
      expect(
        screen.getByLabelText("Current location").textContent
      ).not.toContain("brand=")
    );
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?category=makeup"
    );
  });

  it("canonicalizes unknown and duplicate query keys before requesting products", async () => {
    renderShop(
      "/shop?utm_source=test&category=old&category=makeup&brand=moon-brand&page=2"
    );
    await screen.findByText("26 products");
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?category=makeup&brand=moon-brand&page=2"
    );
    expect(storefrontApi.getProducts).toHaveBeenCalledTimes(1);
    expect(storefrontApi.getProducts).toHaveBeenCalledWith({
      category: "makeup",
      brand: "moon-brand",
      page: "2",
    });
  });

  it("updates deliberate filters and sort, then removes chips and clears filters", async () => {
    const user = userEvent.setup();
    renderShop("/shop?q=serum&category=makeup&brand=moon-brand");
    await screen.findByText("26 products");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Sort" }),
      "price-desc"
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Current location")).toHaveTextContent(
        "sort=price-desc"
      )
    );
    await user.click(
      screen.getByRole("button", { name: /Remove Makeup filter/ })
    );
    expect(screen.getByLabelText("Current location").textContent).not.toContain(
      "category="
    );
    const clearFilters = screen.getByRole("button", { name: "Clear filters" });
    // The rendered element itself: a real <button type="button">, not an
    // anchor or a Link standing in for one.
    expect(clearFilters.tagName).toBe("BUTTON");
    expect(clearFilters).toHaveAttribute("type", "button");
    expect(clearFilters).not.toHaveAttribute("href");
    await user.click(clearFilters);
    /* Clearing filters leaves the search and the sort alone -- they are not
       filters and were not asked about. */
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?q=serum&sort=price-desc"
    );
  });

  it("offers price sorting only, neutral by default", async () => {
    renderShop();
    await screen.findByText("26 products");
    const sort = screen.getByRole("combobox", { name: "Sort" });
    expect([...sort.options].map((option) => option.value)).toEqual([
      "",
      "price-asc",
      "price-desc",
    ]);
    /* Neutral is the default: removing the other sorts is not a reason to
       impose one. */
    expect(sort).toHaveValue("");
    expect(screen.queryByText(/Best Sellers/i)).toBeNull();
  });

  it("degrades a legacy sort value instead of sending it", async () => {
    renderShop("/shop?sort=newest&category=makeup");
    await screen.findByText("26 products");
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?category=makeup"
    );
    expect(storefrontApi.getProducts).toHaveBeenCalledWith({
      category: "makeup",
    });
    expect(screen.getByRole("combobox", { name: "Sort" })).toHaveValue("");
  });

  it("renders published legal policy links in the Shop footer", async () => {
    renderShop();
    await screen.findByText("26 products");
    const legal = screen.getByRole("navigation", { name: "Legal policies" });
    expect(
      within(legal).getByRole("link", { name: "Delivery" })
    ).toHaveAttribute("href", "/delivery-policy");
    expect(
      within(legal).getByRole("link", { name: "Privacy" })
    ).toHaveAttribute("href", "/privacy-policy");
    // The slugs ride the Shop payload -- no extra request is made for them.
    expect(storefrontApi.getProducts).toHaveBeenCalledTimes(1);
  });

  it("provides an accessible mobile filter dialog with focus restoration", async () => {
    const user = userEvent.setup();
    renderShop();
    await screen.findByText("26 products");
    const trigger = screen.getByRole("button", { name: "Filters" });
    await user.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Shop filters" });
    expect(document.body.style.overflow).toBe("hidden");
    /* The drawer renders the same category tree the sidebar does, so the
       branch starts collapsed here too. */
    await user.click(
      within(dialog).getByRole("button", { name: "Expand Makeup" })
    );
    expect(
      within(dialog).getByRole("button", { name: "Face" })
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("radio", { name: "Moon Brand" })
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", { name: "Shop filters" })
    ).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(document.body.style.overflow).toBe("");
  });

  it("renders loading, empty, and error/retry states", async () => {
    let resolveFirst;
    storefrontApi.getProducts.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirst = resolve;
      })
    );
    renderShop();
    const loadingStatus = screen.getByRole("status", {
      name: "",
    });
    expect(loadingStatus).toHaveTextContent("Loading products…");
    expect(loadingStatus.closest("section")).not.toHaveAttribute("aria-live");
    resolveFirst({
      ...response(),
      products: [],
      pagination: { ...response().pagination, total: 0, totalPages: 0 },
    });
    expect(
      await screen.findByRole("heading", { name: "No products found" })
    ).toBeVisible();

    storefrontApi.getProducts.mockRejectedValueOnce(
      new Error("Temporary problem.")
    );
    await userEvent
      .setup()
      .selectOptions(
        screen.getByRole("combobox", { name: "Sort" }),
        "price-desc"
      );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Temporary problem."
    );
    storefrontApi.getProducts.mockResolvedValueOnce(
      response({ sort: "price-desc" })
    );
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Try again" }));
    /* Still announced after a retry, still not painted. */
    expect(await screen.findByText("26 products")).toHaveClass(
      "storefront-sr-only"
    );
  });

  it("keeps the result count out of sight but in the accessibility tree", async () => {
    storefrontApi.getProducts.mockResolvedValue(response());
    renderShop();
    const count = await screen.findByText("26 products");
    expect(count).toHaveClass("storefront-sr-only");
    expect(count).toHaveAttribute("role", "status");
    expect(count).toHaveAttribute("aria-live", "polite");
  });

  it("loads only the first row of card images eagerly", async () => {
    storefrontApi.getProducts.mockResolvedValue({
      ...response(),
      products: Array.from({ length: 6 }, (_, index) => product(index)),
    });
    renderShop();
    await screen.findByRole("img", { name: "Product 0" });
    // Four columns is the widest grid, so cards 0-3 are the settled viewport.
    for (const index of [0, 1, 2, 3])
      expect(
        screen.getByRole("img", { name: `Product ${index}` })
      ).toHaveAttribute("loading", "eager");
    for (const index of [4, 5])
      expect(
        screen.getByRole("img", { name: `Product ${index}` })
      ).toHaveAttribute("loading", "lazy");
  });
});
