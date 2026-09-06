import {
  act,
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
    const categorySelect = screen.getByRole("combobox", { name: "Category" });
    expect(categorySelect).toHaveValue("makeup-face-eyes");
    const toolbar = categorySelect.closest(".storefront-shop-toolbar");
    expect(
      within(toolbar).getByRole("searchbox", { name: "Search products" })
    ).toBeInTheDocument();
    expect(
      within(toolbar).getByRole("combobox", { name: "Sort by" })
    ).toBeInTheDocument();
    const brandSelect = within(toolbar).getByRole("combobox", {
      name: "Brand",
    });
    expect(brandSelect).toHaveValue("moon-brand");
    expect(
      screen.getByRole("option", { name: "All categories" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "All brands" })
    ).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Eyes$/ })).toBeInTheDocument();
    expect(
      screen.queryByRole("complementary", { name: "Shop filters" })
    ).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Sort by" })).toHaveValue(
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
      screen.getByText("26 products").closest(".storefront-shop-results")
        ?.parentElement
    ).toHaveClass("storefront-shop");
  });

  it("synchronizes nested Category selection with URL history and resets page", async () => {
    const user = userEvent.setup();
    renderShop("/shop?page=2");
    await screen.findByText("26 products");
    const category = screen.getByRole("combobox", { name: "Category" });
    expect(category).toHaveValue("");

    await user.selectOptions(category, "makeup-face-eyes");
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
    const brand = screen.getByRole("combobox", { name: "Brand" });
    expect(brand).toHaveValue("");

    await user.selectOptions(brand, "moon-brand");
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

  it("debounces search with replace semantics and resets page", async () => {
    vi.useFakeTimers();
    renderShop("/shop?page=2&brand=moon-brand");
    await act(async () => Promise.resolve());
    const input = screen.getByRole("searchbox", { name: "Search products" });
    fireEvent.change(input, { target: { value: " serum " } });
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?brand=moon-brand&page=2"
    );
    act(() => vi.advanceTimersByTime(350));
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?q=serum&brand=moon-brand"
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
      screen.getByRole("combobox", { name: "Sort by" }),
      "name"
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Current location")).toHaveTextContent(
        "sort=name"
      )
    );
    await user.click(
      screen.getByRole("button", { name: /Remove Makeup filter/ })
    );
    expect(screen.getByLabelText("Current location").textContent).not.toContain(
      "category="
    );
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByLabelText("Current location")).toHaveTextContent(
      "/shop?sort=name"
    );
  });

  it("no longer offers a retired Best Sellers sort", async () => {
    renderShop();
    await screen.findByText("26 products");
    const sort = screen.getByLabelText(/Sort/i);
    expect([...sort.options].map((option) => option.value)).not.toContain(
      "best-selling"
    );
    expect(screen.queryByText(/Best Sellers/i)).toBeNull();
    expect(screen.queryByText(/ranking is coming soon/i)).toBeNull();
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
    expect(
      within(dialog).getByRole("radio", { name: "Eyes" })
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
        screen.getByRole("combobox", { name: "Sort by" }),
        "newest"
      );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Temporary problem."
    );
    storefrontApi.getProducts.mockResolvedValueOnce(
      response({ sort: "newest" })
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
