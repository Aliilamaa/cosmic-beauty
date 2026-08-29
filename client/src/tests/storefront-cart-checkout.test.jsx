import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CartProvider } from "../context/CartContext.jsx";
import StorefrontCartPage from "../pages/StorefrontCartPage.jsx";
import StorefrontCheckoutPage from "../pages/StorefrontCheckoutPage.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

vi.mock("../services/storefrontApi.js", () => ({
  validateCart: vi.fn(),
  validateCheckout: vi.fn(),
  getProducts: vi.fn(),
  storefrontImageUrl: (id, rendition, version) =>
    `/images/${id}/${rendition}?v=${version}`,
}));

const item = { slug: "moon-serum", quantity: 1, selections: [] };
const row = {
  index: 0,
  reference: item,
  status: "valid",
  product: { slug: "moon-serum", name: "Moon Serum", primaryImage: null },
  selections: [],
  regularPriceCents: 3000,
  salePriceCents: 2500,
  unitPriceCents: 2500,
  lineTotalCents: 2500,
};
const shell = {
  navigation: { categories: [], brands: [] },
  storeDetails: null,
};

function renderPage(page) {
  return render(
    <MemoryRouter>
      <CartProvider>{page}</CartProvider>
    </MemoryRouter>
  );
}

describe("guest cart and checkout", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    localStorage.setItem("cosmicBeauty.guestCart.v1", JSON.stringify([item]));
    storefrontApi.getProducts.mockResolvedValue({
      products: [
        {
          slug: "rose-mist",
          name: "Rose Mist",
          actionType: "add_to_cart",
          minimumPriceCents: 1800,
          minimumRegularPriceCents: 1800,
          onSale: false,
          primaryImage: null,
        },
      ],
    });
  });

  it("restores persisted references, validates server-side, updates quantity, and links to checkout", async () => {
    storefrontApi.validateCart.mockImplementation(async (items) => ({
      ...shell,
      items: [
        {
          ...row,
          reference: items[0],
          lineTotalCents: 2500 * items[0].quantity,
        },
      ],
      subtotalCents: 2500 * items[0].quantity,
      allPurchasable: true,
    }));
    const user = userEvent.setup();
    renderPage(<StorefrontCartPage />);
    expect(await screen.findByText("Moon Serum")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "PROCEED TO CHECKOUT" })
    ).toHaveAttribute("href", "/checkout");
    await user.click(
      screen.getByRole("button", { name: "Increase Moon Serum quantity" })
    );
    await waitFor(() =>
      expect(storefrontApi.validateCart).toHaveBeenLastCalledWith([
        expect.objectContaining({ quantity: 2 }),
      ])
    );
    expect(
      JSON.parse(localStorage.getItem("cosmicBeauty.guestCart.v1"))[0].quantity
    ).toBe(2);
  });

  it("uses dynamic Beirut delivery, explicit payment selection, and performs no placement write", async () => {
    storefrontApi.validateCheckout.mockImplementation(async (payload) => {
      const ready = Boolean(
        payload.customer.fullName &&
        payload.customer.phone &&
        payload.customer.email &&
        payload.customer.address &&
        payload.customer.area &&
        payload.deliveryArea &&
        payload.paymentMethod
      );
      return {
        ...shell,
        items: [row],
        subtotalCents: 2500,
        allPurchasable: true,
        deliveryOptions: [
          { id: "beirut", label: "Inside Beirut", feeCents: 500 },
          { id: "outside_beirut", label: "Outside Beirut", feeCents: 700 },
        ],
        deliveryFeeCents: payload.deliveryArea === "beirut" ? 500 : null,
        totalCents: payload.deliveryArea === "beirut" ? 3000 : null,
        fieldErrors: {},
        readyToPlace: ready,
      };
    });
    const user = userEvent.setup();
    renderPage(<StorefrontCheckoutPage />);
    expect(
      await screen.findByRole("heading", { name: "Customer" })
    ).toBeInTheDocument();
    expect(screen.queryByText(/promo code/i)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/Full Name/), "Luna Moon");
    await user.type(screen.getByLabelText(/WhatsApp Number/), "70123456");
    await user.type(screen.getByLabelText(/Email/), "luna@example.test");
    await user.type(
      screen.getByLabelText(/Delivery Address/),
      "Main Street 10"
    );
    await user.type(screen.getByLabelText(/Area\/Region/), "Beirut");
    await user.click(screen.getByRole("radio", { name: /Inside Beirut/ }));
    await user.click(screen.getByRole("radio", { name: /Cash on Delivery/ }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Place Order" })).toBeEnabled()
    );
    await user.click(screen.getByRole("button", { name: "Place Order" }));
    expect(
      await screen.findByText("Order placement is coming soon.")
    ).toBeInTheDocument();
  });

  it("opens the accessible cart drawer, adds a recommendation, and restores focus", async () => {
    storefrontApi.validateCart.mockResolvedValue({
      ...shell,
      items: [row],
      subtotalCents: 2500,
      allPurchasable: true,
    });
    const user = userEvent.setup();
    renderPage(<StorefrontCartPage />);
    const trigger = screen.getByRole("button", { name: "Cart, 1 items" });
    await user.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Your cart" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const checkout = await screen.findByRole("link", { name: "Checkout" });
    expect(checkout).toHaveAttribute("href", "/checkout");
    expect(
      screen.getByRole("link", { name: "Add more items" })
    ).toHaveAttribute("href", "/shop");
    expect(await screen.findByText("People also bought")).toBeInTheDocument();
    const currentCheckout = screen.getByRole("link", { name: "Checkout" });
    currentCheckout.focus();
    fireEvent.keyDown(currentCheckout, { key: "Tab" });
    expect(
      screen.getAllByRole("button", { name: "Close cart" })[1]
    ).toHaveFocus();
    await user.click(
      screen.getByRole("button", { name: "Add Rose Mist to cart" })
    );
    expect(
      screen.getByRole("button", { name: "Cart, 2 items" })
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", { name: "Your cart" })
    ).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(document.body.style.overflow).toBe("");
    await user.click(trigger);
    await user.click(screen.getAllByRole("button", { name: "Close cart" })[0]);
    expect(
      screen.queryByRole("dialog", { name: "Your cart" })
    ).not.toBeInTheDocument();
  });
});
