import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import StorefrontLayout from "../layouts/StorefrontLayout.jsx";
import { beforeEach, describe, expect, it, vi } from "vitest";
import StorefrontProductPage from "../pages/StorefrontProductPage.jsx";
import { CartProvider, useCart } from "../context/CartContext.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

vi.mock("../services/storefrontApi.js", () => ({
  getProduct: vi.fn(),
  getLanding: vi.fn(),
  validateCart: vi.fn(),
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
        <Route element={<StorefrontLayout />}>
          <Route path="/products/:slug" element={<StorefrontProductPage />} />
          <Route path="/shop" element={<h1>Shop fallback</h1>} />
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
  storefrontApi.getProduct.mockResolvedValue(response);
});

describe("public product page", () => {
  it("selects exact available variations and updates sale price and image", async () => {
    const user = userEvent.setup();
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "Moon Serum" })
    ).toBeVisible();
    expect(screen.getAllByText("From USD 10.00")[0]).toBeVisible();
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

  it("renders Custom Set choices with From pricing until the build is complete", async () => {
    storefrontApi.getProduct.mockResolvedValueOnce({
      ...response,
      product: {
        ...response.product,
        sellableMode: "simple",
        setType: "custom",
        optionTypes: [],
        variations: [],
        minimumPriceCents: 4500,
        maximumPriceCents: 5500,
        setComponents: [],
        customSetPricing: {
          mode: "automatic",
          discountBasisPoints: null,
          manualPriceCents: null,
        },
        customSetGroups: [
          {
            id: "gummies",
            name: "Choose gummies",
            requiredQuantity: 1,
            choices: [
              {
                sku: "GOLI-60",
                displayName: "Goli 60 Gummies",
                effectivePriceCents: 2500,
                available: true,
              },
              {
                sku: "GOLI-120",
                displayName: "Goli 120 Gummies",
                effectivePriceCents: 3500,
                available: true,
              },
            ],
          },
          {
            id: "palette",
            name: "Palette",
            requiredQuantity: 1,
            choices: [
              {
                sku: "PALETTE",
                displayName: "Palette",
                effectivePriceCents: 2000,
                available: true,
              },
            ],
          },
        ],
      },
    });
    renderPage();
    expect(await screen.findByText("Choose gummies")).toBeVisible();
    expect(screen.getByText("Choose one item from every group.")).toBeVisible();
    expect(screen.queryByText(/stock/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Add Moon Serum to cart/ })
    ).toHaveTextContent(/Add From USD 45\.00/);
    await userEvent.setup().click(screen.getByLabelText(/Goli 60 Gummies/));
    expect(screen.getByText("Your Custom Set is complete.")).toBeVisible();
    expect(
      screen.getByRole("button", { name: /Add Moon Serum to cart/ })
    ).toHaveTextContent(/Add USD 45\.00/);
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

describe("Product page quantity ceiling", () => {
  const simple = (maxQuantity) => ({
    ...response,
    product: {
      ...response.product,
      sellableMode: "simple",
      setType: "none",
      optionTypes: [],
      variations: [],
      maxQuantity,
    },
  });
  const quantityField = () => screen.getByLabelText("Quantity");
  const increase = () =>
    screen.getByRole("button", { name: "Increase quantity" });

  it("counts down to the ceiling and refuses the unit past it", async () => {
    const user = userEvent.setup();
    storefrontApi.getProduct.mockResolvedValue(simple(3));
    renderPage();
    await screen.findByRole("heading", { name: "Moon Serum" });
    expect(quantityField()).toHaveValue("1");
    expect(screen.getByText("2 items remaining")).toBeVisible();

    await user.click(increase());
    expect(quantityField()).toHaveValue("2");
    expect(screen.getByText("1 item remaining")).toBeVisible();
    expect(increase()).toBeEnabled();

    await user.click(increase());
    expect(quantityField()).toHaveValue("3");
    expect(screen.getByText("0 items remaining")).toBeVisible();
    expect(increase()).toBeDisabled();
  });

  it("never renders a quantity above the ceiling, however fast the clicks", async () => {
    const user = userEvent.setup();
    storefrontApi.getProduct.mockResolvedValue(simple(3));
    renderPage();
    await screen.findByRole("heading", { name: "Moon Serum" });
    // Five clicks at a ceiling of three may only ever reach three.
    for (let click = 0; click < 5; click += 1)
      if (!increase().disabled) await user.click(increase());
    expect(quantityField()).toHaveValue("3");
    expect(screen.queryByDisplayValue("4")).toBeNull();
  });

  it("refuses the handler itself, not only the disabled attribute", async () => {
    const user = userEvent.setup();
    storefrontApi.getProduct.mockResolvedValue(simple(3));
    renderPage();
    await screen.findByRole("heading", { name: "Moon Serum" });
    // Typing past the ceiling is corrected on the spot.
    await user.clear(quantityField());
    await user.type(quantityField(), "9");
    expect(quantityField()).toHaveValue("3");
    expect(screen.getByText("0 items remaining")).toBeVisible();
  });

  it("disables the increment immediately when one unit is left", async () => {
    storefrontApi.getProduct.mockResolvedValue(simple(1));
    renderPage();
    await screen.findByRole("heading", { name: "Moon Serum" });
    expect(quantityField()).toHaveValue("1");
    expect(screen.getByText("0 items remaining")).toBeVisible();
    expect(increase()).toBeDisabled();
  });

  it("bounds a Ready Set by its own stock", async () => {
    storefrontApi.getProduct.mockResolvedValue({
      ...simple(2),
      product: { ...simple(2).product, setType: "ready" },
    });
    renderPage();
    await screen.findByRole("heading", { name: "Moon Serum" });
    expect(screen.getByText("1 item remaining")).toBeVisible();
  });

  /* Every Size/Shade pair exists, so a Variation can actually be switched. */
  const configurable = (smallMax, largeMax) => ({
    ...response,
    product: {
      ...response.product,
      // The parent publishes no ceiling of its own: its stock is only the sum
      // across Variations, and that sum may never bound a line.
      maxQuantity: null,
      variations: [
        ["small", "rose", smallMax],
        ["small", "blue", smallMax],
        ["large", "rose", largeMax],
        ["large", "blue", largeMax],
      ].map(([size, shade, maxQuantity]) => ({
        selections: { size, shade },
        regularPriceCents: 1200,
        salePriceCents: null,
        available: maxQuantity > 0,
        maxQuantity,
        imageId: null,
      })),
    },
  });

  it("follows the selected Variation and never the Configurable parent", async () => {
    const user = userEvent.setup();
    storefrontApi.getProduct.mockResolvedValue(configurable(1, 10));
    renderPage();
    await screen.findByRole("heading", { name: "Moon Serum" });
    // Nothing is selected yet, so no ceiling is claimed.
    expect(screen.queryByText(/items? remaining/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Small" }));
    await user.click(screen.getByRole("button", { name: "Rose" }));
    expect(screen.getByText("0 items remaining")).toBeVisible();
    expect(increase()).toBeDisabled();

    // Switching Variation re-derives the ceiling from the new owner.
    await user.click(screen.getByRole("button", { name: "Large" }));
    expect(screen.queryByText(/items? remaining/)).toBeNull();
    expect(increase()).toBeEnabled();

    // Healthy-stock privacy does not weaken the hard ceiling.
    for (let click = 0; click < 12; click += 1)
      if (!increase().disabled) await user.click(increase());
    expect(quantityField()).toHaveValue("10");
    expect(screen.getByText("0 items remaining")).toBeVisible();
    expect(increase()).toBeDisabled();
  });

  it("clamps a quantity the newly selected Variation cannot supply", async () => {
    const user = userEvent.setup();
    storefrontApi.getProduct.mockResolvedValue(configurable(5, 1));
    renderPage();
    await screen.findByRole("heading", { name: "Moon Serum" });
    await user.click(screen.getByRole("button", { name: "Small" }));
    await user.click(screen.getByRole("button", { name: "Rose" }));
    await user.click(increase());
    await user.click(increase());
    expect(quantityField()).toHaveValue("3");

    await user.click(screen.getByRole("button", { name: "Large" }));
    // The scarcer Variation cannot carry three, so three never stays on screen.
    expect(quantityField()).toHaveValue("1");
    expect(screen.getByText("0 items remaining")).toBeVisible();
  });

  it("bounds a Custom Set by its limiting chosen component", async () => {
    // GOLI-60 supplies 5 Sets, the palette only 1, so the Set ceiling is 1.
    storefrontApi.getProduct.mockResolvedValue(
      customSet([
        {
          ...acvGroup,
          choices: [
            componentChoice({ ...acvGroup.choices[0], maxQuantity: 5 }),
          ],
        },
        {
          id: "b0000000-0000-4000-8000-000000000003",
          name: "Palette",
          requiredQuantity: 1,
          choices: [
            componentChoice({
              sku: "PALETTE-105",
              productName: "Palette",
              effectivePriceCents: 2000,
              maxQuantity: 1,
            }),
          ],
        },
      ])
    );
    renderPage();
    await screen.findByRole("heading", { name: "Moon Serum" });
    expect(screen.getByText("0 items remaining")).toBeVisible();
    expect(increase()).toBeDisabled();
  });

  it("respects a component consumed more than once per Set", async () => {
    // The server already divided 5 units by 2 per Set, leaving 2 Sets.
    storefrontApi.getProduct.mockResolvedValue(
      customSet([
        {
          ...acvGroup,
          requiredQuantity: 2,
          choices: [
            componentChoice({ ...acvGroup.choices[0], maxQuantity: 2 }),
          ],
        },
        {
          id: "b0000000-0000-4000-8000-000000000004",
          name: "Plentiful",
          requiredQuantity: 1,
          choices: [
            componentChoice({
              sku: "PLENTY",
              productName: "Plentiful",
              effectivePriceCents: 1000,
              maxQuantity: 40,
            }),
          ],
        },
      ])
    );
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("heading", { name: "Moon Serum" });
    expect(screen.getByText("1 item remaining")).toBeVisible();
    await user.click(increase());
    expect(quantityField()).toHaveValue("2");
    expect(increase()).toBeDisabled();
  });
});

const componentChoice = (overrides) => ({
  available: true,
  primaryImage: null,
  ...overrides,
});
const acvGroup = {
  id: "a0000000-0000-4000-8000-000000000001",
  name: "Choose your Apple Cider Vinegar Gummies",
  requiredQuantity: 1,
  choices: [
    componentChoice({
      sku: "ACV-60",
      productName: "Apple Cider Vinegar Gummies",
      optionLabel: "60 Gummies",
      displayName: "Apple Cider Vinegar Gummies — 60 Gummies",
      effectivePriceCents: 1700,
      // The server resolved this Variation's own gallery image.
      primaryImage: { id: "acv-variant", version: 3, altText: "ACV 60 pack" },
    }),
  ],
};
const sleepGroup = {
  id: "a0000000-0000-4000-8000-000000000002",
  name: "Choose your Dreamy Sleep Gummies",
  requiredQuantity: 1,
  choices: [
    componentChoice({
      sku: "GOLI-60",
      productName: "Dreamy Sleep Gummies",
      optionLabel: "60 Gummies",
      displayName: "Dreamy Sleep Gummies — 60 Gummies",
      effectivePriceCents: 2500,
      primaryImage: { id: "sleep-60", version: 1, altText: "Sleep 60" },
    }),
    componentChoice({
      sku: "GOLI-120",
      productName: "Dreamy Sleep Gummies",
      optionLabel: "120 Gummies",
      displayName: "Dreamy Sleep Gummies — 120 Gummies",
      effectivePriceCents: 3500,
      // No Variation image, so the owning product's primary image is used.
      primaryImage: { id: "sleep-parent", version: 4, altText: "Sleep box" },
    }),
  ],
};

function customSet(groups) {
  return {
    ...response,
    product: {
      ...response.product,
      sellableMode: "simple",
      setType: "custom",
      optionTypes: [],
      variations: [],
      minimumPriceCents: 4200,
      maximumPriceCents: 5200,
      setComponents: [],
      customSetPricing: {
        mode: "automatic",
        discountBasisPoints: null,
        manualPriceCents: null,
      },
      customSetGroups: groups,
    },
  };
}

function CartProbe() {
  const { items } = useCart();
  return <output aria-label="Cart references">{JSON.stringify(items)}</output>;
}

function renderCustomSet(groups, { withCart = false } = {}) {
  storefrontApi.getProduct.mockResolvedValue(customSet(groups));
  const page = (
    <MemoryRouter initialEntries={["/products/moon-serum"]}>
      <Routes>
        <Route element={<StorefrontLayout />}>
          <Route
            path="/products/:slug"
            element={
              <>
                <StorefrontProductPage />
                {withCart ? <CartProbe /> : null}
              </>
            }
          />
        </Route>
      </Routes>
    </MemoryRouter>
  );
  return render(withCart ? <CartProvider>{page}</CartProvider> : page);
}

describe("Custom Set component presentation", () => {
  it("presents a single-allowed-SKU group as an included item, not a question", async () => {
    renderCustomSet([acvGroup]);
    const included = await screen.findByRole("region", {
      name: "Included in your set",
    });
    expect(
      within(included).getByText("Apple Cider Vinegar Gummies")
    ).toBeVisible();
    expect(within(included).getByText("60 Gummies")).toBeVisible();
    expect(within(included).getByText("USD 17.00")).toBeVisible();
    // No decision to make: no radio, and no "Choose your" prompt.
    expect(screen.queryByRole("radio")).toBeNull();
    expect(
      screen.queryByText("Choose your Apple Cider Vinegar Gummies")
    ).toBeNull();
    // The sole SKU is selected for the customer.
    expect(screen.getByText("Your Custom Set is complete.")).toBeVisible();
  });

  it("keeps radios and the Choose your prompt for a group with two allowed SKUs", async () => {
    const user = userEvent.setup();
    renderCustomSet([acvGroup, sleepGroup]);
    expect(
      await screen.findByText("Choose your Dreamy Sleep Gummies")
    ).toBeVisible();
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    expect(screen.getByText("Choose one item from every group.")).toBeVisible();
    await user.click(screen.getByLabelText(/120 Gummies/));
    expect(screen.getByText("Your Custom Set is complete.")).toBeVisible();
  });

  it("sends the automatically selected single-choice SKU to the Cart", async () => {
    const user = userEvent.setup();
    storefrontApi.validateCart.mockResolvedValue({ items: [] });
    renderCustomSet([acvGroup, sleepGroup], { withCart: true });
    await screen.findByRole("heading", { name: "Moon Serum" });
    await user.click(screen.getByLabelText(/120 Gummies/));
    await user.click(
      screen.getByRole("button", { name: /Add Moon Serum to cart/ })
    );
    const [line] = JSON.parse(
      screen.getByLabelText("Cart references").textContent
    );
    expect(line.componentSelections).toEqual([
      { groupId: "a0000000-0000-4000-8000-000000000001", sku: "ACV-60" },
      { groupId: "a0000000-0000-4000-8000-000000000002", sku: "GOLI-120" },
    ]);
  });

  it("shows the resolved component image for included and selectable items", async () => {
    renderCustomSet([acvGroup, sleepGroup]);
    const included = await screen.findByRole("region", {
      name: "Included in your set",
    });
    // Priority 1: the Variation's own image, as resolved by the server.
    expect(within(included).getByRole("img")).toHaveAttribute(
      "src",
      "/images/acv-variant/thumbnail?v=3"
    );
    // Priority 2: the owning product's image behind a Variation without one.
    // Inside a radio label the image is decorative, so it carries no role.
    const choices = screen
      .getAllByRole("radio")
      .map((radio) => radio.closest("label"));
    expect(choices[0].querySelector("img")).toHaveAttribute(
      "src",
      "/images/sleep-60/thumbnail?v=1"
    );
    expect(choices[1].querySelector("img")).toHaveAttribute(
      "src",
      "/images/sleep-parent/thumbnail?v=4"
    );
    // The decorative image never pollutes the choice's accessible name.
    expect(screen.getByLabelText(/120 Gummies/)).toBe(choices[1].firstChild);
  });

  it("falls back to the storefront placeholder instead of a broken image", async () => {
    renderCustomSet([
      {
        ...acvGroup,
        choices: [
          componentChoice({
            ...acvGroup.choices[0],
            primaryImage: null,
          }),
        ],
      },
      {
        ...sleepGroup,
        choices: sleepGroup.choices.map((choice) =>
          componentChoice({ ...choice, primaryImage: null })
        ),
      },
    ]);
    const included = await screen.findByRole("region", {
      name: "Included in your set",
    });
    expect(included.querySelector("img")).toBeNull();
    expect(
      within(included).getByRole("img", {
        name: "No image for Apple Cider Vinegar Gummies",
      })
    ).toHaveTextContent("COSMIC BEAUTY");
    // A choice without an image renders no <img> at all.
    for (const radio of screen.getAllByRole("radio")) {
      const label = radio.closest("label");
      expect(label.querySelector("img")).toBeNull();
      expect(
        label.querySelector(".storefront-image-placeholder")
      ).toBeInTheDocument();
    }
  });

  it("prices the Set from its components exactly as before", async () => {
    const user = userEvent.setup();
    renderCustomSet([acvGroup, sleepGroup]);
    await screen.findByRole("heading", { name: "Moon Serum" });
    expect(
      screen.getByRole("button", { name: /Add Moon Serum to cart/ })
    ).toHaveTextContent(/Add From USD 42\.00/);
    await user.click(screen.getByLabelText(/120 Gummies/));
    expect(
      screen.getByRole("button", { name: /Add Moon Serum to cart/ })
    ).toHaveTextContent(/Add USD 52\.00/);
  });

  it("keeps an unavailable included item out of the Cart", async () => {
    renderCustomSet([
      {
        ...acvGroup,
        choices: [
          componentChoice({ ...acvGroup.choices[0], available: false }),
        ],
      },
    ]);
    expect(
      await screen.findByText("An included item is currently unavailable.")
    ).toBeVisible();
    expect(screen.getByText("Currently unavailable")).toBeVisible();
    expect(
      screen.getByRole("button", { name: /Add Moon Serum to cart/ })
    ).toBeDisabled();
  });
});
