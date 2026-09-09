import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CartProvider } from "../context/CartContext.jsx";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

/**
 * The cart drawer's Subtotal + Checkout footer, exercised through the SAME
 * path the running application uses: StorefrontHeader owns the `cartOpen`
 * state and renders <CartDrawer>, and the cart itself comes from the single
 * <CartProvider> that App.jsx wraps every route in.
 *
 * A previous regression was only reproducible here and not in an isolated
 * CartDrawer mount, because an isolated mount is handed its cart state
 * directly while the real drawer reads it from context -- and useCart() is
 * built on createContext(EMPTY_CART), so a drawer that ends up outside the
 * provider silently renders an EMPTY cart rather than throwing. An empty
 * cart still renders "Add more items" (the empty state has its own copy of
 * that link) and still renders "People also bought" (recommendations are
 * gated on suggestions.length, not on items.length) -- but it renders NO
 * footer, because the footer alone is gated on items.length. That failure
 * mode looks like "the footer is missing" while the drawer otherwise looks
 * populated, so it is asserted here explicitly.
 */

vi.mock("../services/storefrontApi.js", () => ({
  getProducts: vi.fn(),
  validateCart: vi.fn(),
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
  salePriceCents: null,
  unitPriceCents: 3000,
  lineTotalCents: 3000,
  effectiveQuantity: 1,
  quantityAdjusted: false,
  canIncrement: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  storefrontApi.validateCart.mockResolvedValue({
    items: [row],
    subtotalCents: 3000,
    allPurchasable: true,
  });
  // A recommendation the cart does not already contain, so "People also
  // bought" renders -- it must never be mistaken for a populated cart.
  storefrontApi.getProducts.mockResolvedValue({
    products: [
      {
        slug: "star-balm",
        name: "Star Balm",
        primaryImage: null,
        minimumPriceCents: 1000,
        minimumRegularPriceCents: 1000,
        maximumPriceCents: 1000,
        onSale: false,
        actionType: "add_to_cart",
      },
    ],
  });
});

async function openCartFromHeader() {
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <CartProvider>
        <StorefrontHeader />
      </CartProvider>
    </MemoryRouter>
  );
  await user.click(screen.getByRole("button", { name: /^Cart, / }));
  return screen.getByRole("dialog", { name: "Your cart" });
}

describe("cart drawer footer, through the header integration path", () => {
  it("renders Subtotal and a Checkout link for a populated cart", async () => {
    localStorage.setItem("cosmicBeauty.guestCart.v1", JSON.stringify([item]));
    const drawer = await openCartFromHeader();

    // The cart line itself arrives from validateCart.
    expect(await within(drawer).findByText("Moon Serum")).toBeVisible();

    // The footer is a direct child of the drawer, not of the scroll body --
    // if it is nested inside the scrolling region it can be scrolled out of
    // reach, which is the layout defect this guards.
    const footer = drawer.querySelector(":scope > footer");
    expect(footer).not.toBeNull();

    expect(within(footer).getByText("Subtotal")).toBeVisible();
    expect(within(footer).getByText("USD 30.00")).toBeVisible();

    const checkout = within(footer).getByRole("link", { name: "Checkout" });
    expect(checkout).toBeVisible();
    expect(checkout).toHaveAttribute("href", "/checkout");
  });

  it("still shows Subtotal and Checkout while recommendations are present", async () => {
    localStorage.setItem("cosmicBeauty.guestCart.v1", JSON.stringify([item]));
    const drawer = await openCartFromHeader();
    // Wait for validation to settle, otherwise the footer is still showing
    // its pre-validation disabled Checkout button rather than the link.
    await within(drawer).findByText("Moon Serum");

    // "People also bought" and "Add more items" both render for an EMPTY
    // cart too, so their presence alone proves nothing about the footer.
    await waitFor(() =>
      expect(within(drawer).getByText("People also bought")).toBeVisible()
    );
    expect(within(drawer).getAllByText("Add more items").length).toBeGreaterThan(
      0
    );

    const footer = drawer.querySelector(":scope > footer");
    expect(footer).not.toBeNull();
    expect(within(footer).getByText("Subtotal")).toBeVisible();
    expect(
      within(footer).getByRole("link", { name: "Checkout" })
    ).toBeVisible();
  });

  /* Documents the exact DOM an EMPTY cart produces, because that shape is
     what a "the footer is missing" report actually looks like: the drawer
     still shows an "Add more items" link (the empty state has its own) and
     still shows "People also bought" (recommendations are independent of
     the cart), so it reads as populated -- while the <aside> has only TWO
     children and contains no Checkout control anywhere. The item list and
     the footer are gated on the SAME items.length expression, so a drawer
     showing real cart lines can never be missing its footer. */
  it("an empty cart yields header + body only, with no footer at all", async () => {
    const drawer = await openCartFromHeader();
    await waitFor(() =>
      expect(within(drawer).getByText("People also bought")).toBeVisible()
    );

    expect(within(drawer).getByText("Your cart is empty.")).toBeVisible();
    expect(within(drawer).getAllByText("Add more items").length).toBeGreaterThan(
      0
    );

    // The reported live-DOM signature, reproduced exactly.
    expect(Array.from(drawer.children).map((n) => n.tagName)).toEqual([
      "HEADER",
      "DIV",
    ]);
    expect(drawer.querySelector(":scope > footer")).toBeNull();
    expect(within(drawer).queryByLabelText("Checkout")).toBeNull();
  });

  it("keeps the cart from the provider, so the drawer is never silently empty", async () => {
    localStorage.setItem("cosmicBeauty.guestCart.v1", JSON.stringify([item]));
    const drawer = await openCartFromHeader();
    await within(drawer).findByText("Moon Serum");

    // The empty state and the footer are mutually exclusive: seeing the
    // empty copy while a cart exists is the silent-empty-context failure.
    expect(within(drawer).queryByText("Your cart is empty.")).toBeNull();
    expect(drawer.querySelector(":scope > footer")).not.toBeNull();
  });
});
