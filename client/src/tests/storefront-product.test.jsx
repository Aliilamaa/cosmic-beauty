import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import StorefrontProductPage from "../pages/StorefrontProductPage.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

vi.mock("../services/storefrontApi.js", () => ({
  getProduct: vi.fn(),
  storefrontImageUrl: vi.fn(
    (id, rendition, version) => `/images/${id}/${rendition}?v=${version}`
  ),
}));

const card = (slug) => ({
  slug,
  name: slug,
  brand: null,
  sellableMode: "simple",
  setType: "none",
  actionType: "add_to_cart",
  minimumRegularPriceCents: 1000,
  maximumRegularPriceCents: 1000,
  minimumPriceCents: 1000,
  maximumPriceCents: 1000,
  onSale: false,
  primaryImage: null,
});
const response = {
  product: {
    ...card("moon-serum"),
    name: "Moon Serum",
    description: "Hydrating",
    ingredients: "Water",
    howToUse: "Apply daily",
    warnings: "External use only",
    brand: { name: "Moon", slug: "moon" },
    available: true,
    categoryBreadcrumb: [{ name: "Skincare", slug: "skincare" }],
    quickFacts: [{ label: "Finish", value: "Dewy" }],
    gallery: [
      { id: "main", version: 1, altText: "Serum front" },
      { id: "variation", version: 2, altText: "Serum large" },
    ],
    sellableMode: "configurable",
    minimumPriceCents: 1000,
    maximumPriceCents: 1400,
    optionTypes: [
      {
        id: "size",
        name: "Size",
        values: [
          { id: "small", value: "Small" },
          { id: "large", value: "Large" },
        ],
      },
      {
        id: "shade",
        name: "Shade",
        values: [
          { id: "rose", value: "Rose" },
          { id: "blue", value: "Blue" },
        ],
      },
    ],
    variations: [
      {
        selections: { size: "small", shade: "rose" },
        regularPriceCents: 1200,
        salePriceCents: 1000,
        available: true,
        imageId: "variation",
      },
      {
        selections: { size: "large", shade: "blue" },
        regularPriceCents: 1400,
        salePriceCents: null,
        available: false,
        imageId: null,
      },
    ],
    setComponents: [],
    setType: "none",
  },
  completeLook: [card("companion")],
  similarProducts: [card("similar")],
  navigation: { categories: [], brands: [] },
  storeDetails: null,
  publishedPolicySlugs: ["delivery", "privacy"],
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/products/moon-serum"]}>
      <Routes>
        <Route path="/products/:slug" element={<StorefrontProductPage />} />
        <Route path="/shop" element={<h1>Shop fallback</h1>} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  storefrontApi.getProduct.mockResolvedValue(response);
});

describe("public product page", () => {
  it("selects exact available variations and updates sale price and image", async () => {
    const user = userEvent.setup();
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "Moon Serum" })
    ).toBeVisible();
    expect(screen.getAllByText("USD 10.00 – USD 14.00")[0]).toBeVisible();
    expect(screen.getByRole("button", { name: "Blue" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Small" }));
    await user.click(screen.getByRole("button", { name: "Rose" }));
    expect(screen.getByText("Selected variation is available.")).toBeVisible();
    expect(screen.getAllByText("USD 10.00")[0]).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole("img", { name: "Serum large" })).toHaveAttribute(
        "src",
        "/images/variation/main?v=2"
      )
    );
    expect(
      screen.getByRole("button", { name: /Add Moon Serum to cart/ })
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: /Add Moon Serum to cart/ })
    ).toHaveTextContent(/Add USD 10\.00/);
  });

  it("validates quantity and exposes gallery, content, and related routes", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Moon Serum" });
    fireEvent.change(screen.getByLabelText("Quantity"), {
      target: { value: "1.5" },
    });
    expect(
      screen.getByText("Enter a whole number of 1 or more.")
    ).toBeVisible();
    for (const invalid of ["", "0", "-1"]) {
      fireEvent.change(screen.getByLabelText("Quantity"), {
        target: { value: invalid },
      });
      expect(screen.getByLabelText("Quantity")).toHaveAttribute(
        "aria-invalid",
        "true"
      );
    }
    expect(screen.getByText("Ingredients")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(screen.getByRole("img", { name: "Serum front" })).toHaveAttribute(
      "src",
      "/images/main/main?v=1"
    );
    expect(screen.getByRole("link", { name: "companion" })).toHaveAttribute(
      "href",
      "/products/companion"
    );
    expect(screen.getByRole("link", { name: "similar" })).toHaveAttribute(
      "href",
      "/products/similar"
    );
    expect(
      screen.getByRole("heading", { name: "You may also like" })
    ).toBeVisible();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "View image 2 of 2" }));
    expect(screen.getByRole("img", { name: "Serum large" })).toBeVisible();
    fireEvent.keyDown(
      screen.getByLabelText(/Image 2 of 2. Use arrow keys to browse/),
      { key: "ArrowLeft" }
    );
    expect(screen.getByRole("img", { name: "Serum front" })).toBeVisible();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Next product image" }));
    expect(screen.getByRole("img", { name: "Serum large" })).toBeVisible();
  });

  it("falls back to Primary Image for a resolved Variation without an image", async () => {
    storefrontApi.getProduct.mockResolvedValueOnce({
      ...response,
      product: {
        ...response.product,
        variations: response.product.variations.map((variation, index) =>
          index === 1 ? { ...variation, available: true } : variation
        ),
      },
    });
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("heading", { name: "Moon Serum" });
    await user.click(screen.getByRole("button", { name: "Large" }));
    await user.click(screen.getByRole("button", { name: "Blue" }));
    expect(screen.getByText("Selected variation is available.")).toBeVisible();
    expect(screen.getByRole("img", { name: "Serum front" })).toHaveAttribute(
      "src",
      "/images/main/main?v=1"
    );
    expect(
      screen.getByRole("button", { name: /Add Moon Serum to cart/ })
    ).toHaveTextContent(/Add USD 14\.00/);
  });

  it("shows a Simple or Ready product effective sale price in Add", async () => {
    storefrontApi.getProduct.mockResolvedValueOnce({
      ...response,
      product: {
        ...response.product,
        sellableMode: "simple",
        setType: "ready",
        optionTypes: [],
        variations: [],
        minimumRegularPriceCents: 1200,
        maximumRegularPriceCents: 1200,
        minimumPriceCents: 900,
        maximumPriceCents: 900,
        onSale: true,
      },
    });
    renderPage();
    await screen.findByRole("heading", { name: "Moon Serum" });
    expect(
      screen.getByRole("button", { name: /Add Moon Serum to cart/ })
    ).toHaveTextContent(/Add USD 9\.00/);
  });

  it("uses reference Back and quantity controls with safe boundaries", async () => {
    const user = userEvent.setup();
    window.history.replaceState({ idx: 0 }, "");
    renderPage();
    await screen.findByRole("heading", { name: "Moon Serum" });
    const decrease = screen.getByRole("button", {
      name: "Decrease quantity",
    });
    expect(decrease).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Increase quantity" }));
    expect(screen.getByLabelText("Quantity")).toHaveValue("2");
    expect(decrease).toBeEnabled();
    await user.click(decrease);
    expect(screen.getByLabelText("Quantity")).toHaveValue("1");
    await user.click(
      screen.getByRole("button", { name: "Back to previous page" })
    );
    expect(
      await screen.findByRole("heading", { name: "Shop fallback" })
    ).toBeVisible();
  });

  it("renders real collapsible description text only when it overflows", async () => {
    const animation = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        callback();
        return 1;
      });
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockReturnValue(90);
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(40);
    renderPage();
    expect(await screen.findByText("Hydrating")).toBeVisible();
    const toggle = screen.getByRole("button", { name: "Show more" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAttribute("aria-controls", "product-description");
    await userEvent.setup().click(toggle);
    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute(
      "aria-expanded",
      "true"
    );
    animation.mockRestore();
    scrollHeight.mockRestore();
    clientHeight.mockRestore();
  });

  it("renders retryable and sanitized unavailable states", async () => {
    storefrontApi.getProduct
      .mockRejectedValueOnce(
        Object.assign(new Error("Temporary"), { status: 500 })
      )
      .mockResolvedValueOnce(response);
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Temporary");
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("heading", { name: "Moon Serum" })
    ).toBeVisible();
  });

  it("renders ordered Custom Set contents without inventory details", async () => {
    storefrontApi.getProduct.mockResolvedValueOnce({
      ...response,
      product: {
        ...response.product,
        sellableMode: "simple",
        setType: "custom",
        optionTypes: [],
        variations: [],
        setComponents: [
          {
            displayName: "Lip Color — Shade = Rose",
            requiredQuantity: 2,
            primaryImage: {
              id: "component",
              version: 1,
              altText: "Rose lip color",
            },
          },
        ],
      },
    });
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "ITEMS IN THIS SET" })
    ).toBeVisible();
    expect(screen.getByText("Lip Color — Shade = Rose")).toBeVisible();
    expect(screen.getByText("×2")).toBeVisible();
    expect(screen.queryByText(/stock/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Add Moon Serum to cart/ })
    ).toHaveTextContent(/Add USD 10\.00/);
  });

  it("renders published legal policy links in the Product footer", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Moon Serum" });
    const legal = screen.getByRole("navigation", { name: "Legal policies" });
    expect(
      within(legal).getByRole("link", { name: "Delivery" })
    ).toHaveAttribute("href", "/delivery-policy");
    expect(
      within(legal).getByRole("link", { name: "Privacy" })
    ).toHaveAttribute("href", "/privacy-policy");
    // The slugs ride the Product payload -- no extra request is made for them.
    expect(storefrontApi.getProduct).toHaveBeenCalledTimes(1);
  });
});
