import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import ProductSetEditor from "../components/ProductSetEditor.jsx";
import { searchSetComponentSkus } from "../services/catalogApi.js";

vi.mock("../services/catalogApi.js", () => ({
  searchSetComponentSkus: vi.fn(),
  productImageUrl: vi.fn(() => "/image.png"),
}));

const groups = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Choose gummies",
    requiredQuantity: 1,
    productName: "Dreamy Sleep Gummies",
    brandName: "Goli",
    choices: [
      {
        sku: "GOLI-60",
        variantId: "variant-60",
        productName: "Dreamy Sleep Gummies",
        options: [{ optionName: "Size", value: "60 Gummies" }],
        effectivePriceCents: 2500,
        availableQuantity: 4,
      },
      {
        sku: "GOLI-120",
        variantId: "variant-120",
        productName: "Dreamy Sleep Gummies",
        options: [{ optionName: "Size", value: "120 Gummies" }],
        effectivePriceCents: 3500,
        availableQuantity: 2,
      },
    ],
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Palette",
    requiredQuantity: 1,
    productName: "Palette",
    choices: [
      {
        sku: "PALETTE-105",
        productName: "Palette",
        effectivePriceCents: 2000,
        availableQuantity: 3,
      },
    ],
  },
];

function Harness({ initial = groups }) {
  const [items, setItems] = useState(initial);
  const [pricing, setPricing] = useState({
    mode: "automatic",
    discountBasisPoints: null,
    manualPriceCents: null,
  });
  return (
    <ProductSetEditor
      productId="product-id"
      items={items}
      setItems={setItems}
      pricing={pricing}
      setPricing={setPricing}
    />
  );
}

const searchField = () =>
  screen.getByRole("combobox", { name: "Search product or SKU" });

describe("Custom Set editor", () => {
  it("shows truthful automatic, discount, and manual ranges", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getAllByText("USD 45.00 – USD 55.00")).toHaveLength(2);
    await user.selectOptions(screen.getByLabelText("Pricing mode"), "discount");
    expect(screen.getByText("USD 40.50 – USD 49.50")).toBeVisible();
    await user.selectOptions(screen.getByLabelText("Pricing mode"), "manual");
    const manualPrice = screen.getByLabelText("Manual customer price (USD)");
    await user.clear(manualPrice);
    await user.type(manualPrice, "42.00");
    expect(screen.getByText("USD 42.00")).toBeVisible();
    await user.selectOptions(
      screen.getByLabelText("Pricing mode"),
      "automatic"
    );
    expect(screen.getAllByText("USD 45.00 – USD 55.00")).toHaveLength(2);
  });

  it("presents each Choice as a product card rather than a component group", () => {
    render(<Harness />);
    const cards = screen.getAllByRole("listitem");
    expect(
      within(cards[0]).getByRole("heading", { name: "Dreamy Sleep Gummies" })
    ).toBeVisible();
    expect(within(cards[0]).getByText("Choice 1")).toBeVisible();
    expect(within(cards[0]).getByText("Goli · From USD 25.00")).toBeVisible();
    expect(
      within(cards[0]).getByRole("checkbox", { name: /60 Gummies/ })
    ).toBeChecked();
    expect(screen.queryByText(/Group 1/)).toBeNull();
    expect(screen.queryByLabelText("Group name")).toBeNull();
    expect(screen.queryByRole("button", { name: "Move group up" })).toBeNull();
    /* A Simple product owns no variants, so no checklist is offered for it. */
    expect(
      within(cards[1]).queryByRole("checkbox", { name: /PALETTE-105/ })
    ).toBeNull();
  });

  it("hides the customer label behind an optional disclosure", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const disclosure = screen
      .getAllByText("Edit customer label")[0]
      .closest("details");
    expect(disclosure).not.toHaveAttribute("open");
    await user.click(within(disclosure).getByText("Edit customer label"));
    expect(disclosure).toHaveAttribute("open");
    expect(within(disclosure).getByLabelText("Customer label")).toHaveValue(
      "Choose gummies"
    );
  });

  it("adds a searched product as the next Choice and collapses the results", async () => {
    const user = userEvent.setup();
    searchSetComponentSkus.mockResolvedValue({
      exactMatchSku: null,
      items: [
        {
          productId: "niacinamide",
          productName: "The Ordinary Niacinamide",
          brandName: "The Ordinary",
          primaryImage: null,
          sku: "ORD-NIA",
          effectivePriceCents: 1400,
          availableQuantity: 9,
        },
      ],
    });
    render(<Harness initial={[]} />);
    await user.type(searchField(), "Niacinamide");
    const option = await screen.findByRole("option", {
      name: /The Ordinary Niacinamide/,
    });
    expect(within(option).getByText(/SKU ORD-NIA/)).toBeVisible();
    expect(within(option).getByText("USD 14.00")).toBeVisible();
    await user.click(option);

    expect(
      screen.getByRole("heading", { name: "The Ordinary Niacinamide" })
    ).toBeVisible();
    expect(searchField()).toHaveValue("");
    expect(
      screen.queryByRole("option", { name: /The Ordinary Niacinamide/ })
    ).toBeNull();
    expect(screen.getByLabelText("Quantity in set")).toHaveValue(1);
  });

  it("selects a product with the keyboard and offers its variants as checkboxes", async () => {
    const user = userEvent.setup();
    searchSetComponentSkus.mockResolvedValue({
      exactMatchSku: null,
      items: [
        {
          productId: "gummies",
          productName: "Dreamy Sleep Gummies",
          brandName: "Goli",
          primaryImage: null,
          choices: [
            {
              sku: "GOLI-DREAM-SLEEP-60",
              variantId: "variant-60",
              options: [{ optionName: "Size", value: "60 Gummies" }],
              effectivePriceCents: 2500,
              availableQuantity: 5,
            },
            {
              sku: "GOLI-DREAM-SLEEP-120",
              variantId: "variant-120",
              options: [{ optionName: "Size", value: "120 Gummies" }],
              effectivePriceCents: 3500,
              availableQuantity: 3,
            },
          ],
        },
      ],
    });
    render(<Harness initial={[]} />);
    await user.type(searchField(), "Dreamy");
    await screen.findByRole("option", { name: /Dreamy Sleep Gummies/ });
    await user.keyboard("{Enter}");

    const sixty = screen.getByRole("checkbox", { name: /60 Gummies/ }),
      oneTwenty = screen.getByRole("checkbox", { name: /120 Gummies/ });
    expect(sixty).not.toBeChecked();
    expect(oneTwenty).not.toBeChecked();
    expect(
      screen.getByText("Select at least one variant customers may choose.")
    ).toBeVisible();
    await user.click(sixty);
    await user.click(oneTwenty);
    expect(screen.getByText("Goli · From USD 25.00")).toBeVisible();
  });

  it("removes a Choice with one action and returns focus to the search field", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(
      screen.getByRole("button", {
        name: "Remove Choice 1: Dreamy Sleep Gummies",
      })
    );
    expect(
      screen.queryByRole("heading", { name: "Dreamy Sleep Gummies" })
    ).toBeNull();
    expect(screen.getByText("Choice 1")).toBeVisible();
    expect(searchField()).toHaveFocus();
  });

  it("reorders Choices from the keyboard without a drag dependency", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(
      screen.getByRole("button", {
        name: "Reorder Choice 1, Dreamy Sleep Gummies",
      })
    );
    await user.keyboard("{ }{ArrowDown}");
    const headings = screen.getAllByRole("heading", { level: 3 });
    expect(headings[0]).toHaveTextContent("Palette");
    expect(headings[1]).toHaveTextContent("Dreamy Sleep Gummies");
  });

  it("preselects and focuses an exact SKU match without smooth scrolling under reduced motion", async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi.fn();
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    window.matchMedia = vi.fn(() => ({ matches: true }));
    searchSetComponentSkus.mockResolvedValue({
      exactMatchSku: "GOLI-DREAM-SLEEP-120",
      items: [
        {
          productId: "gummies",
          productName: "Dreamy Sleep Gummies",
          brandName: "Goli",
          primaryImage: null,
          choices: [
            {
              sku: "GOLI-DREAM-SLEEP-60",
              variantId: "variant-60",
              options: [{ optionName: "Size", value: "60 Gummies" }],
              effectivePriceCents: 2500,
              availableQuantity: 5,
            },
            {
              sku: "GOLI-DREAM-SLEEP-120",
              variantId: "variant-120",
              options: [{ optionName: "Size", value: "120 Gummies" }],
              effectivePriceCents: 3500,
              availableQuantity: 3,
            },
          ],
        },
      ],
    });

    try {
      render(<Harness initial={[]} />);
      await user.type(searchField(), "GOLI-DREAM-SLEEP-120");
      const option = await screen.findByRole("option", {
        name: /Dreamy Sleep Gummies/,
      });
      expect(option).toHaveTextContent("matches SKU GOLI-DREAM-SLEEP-120");
      await user.click(option);

      const exact = screen.getByRole("checkbox", { name: /120 Gummies/ });
      expect(exact).toBeChecked();
      expect(exact).toHaveFocus();
      expect(
        screen.getByRole("checkbox", { name: /60 Gummies/ })
      ).not.toBeChecked();
      expect(scrollIntoView).toHaveBeenCalledWith({
        block: "nearest",
        behavior: "auto",
      });
    } finally {
      window.matchMedia = originalMatchMedia;
      delete HTMLElement.prototype.scrollIntoView;
    }
  });
});
