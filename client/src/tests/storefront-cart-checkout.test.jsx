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
import { CartProvider, useCart } from "../context/CartContext.jsx";
import StorefrontCartPage from "../pages/StorefrontCartPage.jsx";
import StorefrontCheckoutPage from "../pages/StorefrontCheckoutPage.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

vi.mock("../services/storefrontApi.js", () => ({
  validateCart: vi.fn(),
  validateCheckout: vi.fn(),
  placeOrder: vi.fn(),
  getProducts: vi.fn(),
  getLanding: vi.fn(),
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
  effectiveQuantity: 1,
  quantityAdjusted: false,
  canIncrement: true,
};
const shell = {
  navigation: { categories: [], brands: [] },
  storeDetails: null,
  publishedPolicySlugs: ["delivery", "privacy"],
};

function renderPage(page) {
  return render(
    <MemoryRouter>
      <CartProvider>
        <Routes>
          <Route element={<StorefrontLayout />}>
            <Route path="*" element={page} />
          </Route>
        </Routes>
      </CartProvider>
    </MemoryRouter>
  );
}

function CartProbe() {
  const { items, itemCount } = useCart();
  return (
    <>
      <output aria-label="Cart references">{JSON.stringify(items)}</output>
      <output aria-label="Cart count">{itemCount}</output>
    </>
  );
}

function SelectiveClearProbe({ purchased }) {
  const { items, itemCount, removePurchasedItems } = useCart();
  return (
    <>
      <button type="button" onClick={() => removePurchasedItems(purchased)}>
        Complete purchase
      </button>
      <output aria-label="Remaining Cart">{JSON.stringify(items)}</output>
      <output aria-label="Remaining count">{itemCount}</output>
    </>
  );
}

describe("guest cart and checkout", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    localStorage.setItem("cosmicBeauty.guestCart.v1", JSON.stringify([item]));
    storefrontApi.getLanding.mockResolvedValue({
      categories: [{ name: "Makeup", slug: "makeup", parentSlug: null }],
      brands: [{ name: "Moon", slug: "moon" }],
      storeDetails: { supportEmail: "help@example.test" },
      publishedPolicySlugs: ["delivery", "privacy"],
    });
    storefrontApi.validateCart.mockImplementation(async (items) => ({
      ...shell,
      items: items.map((reference, index) => ({
        ...row,
        index,
        reference,
        effectiveQuantity: reference.quantity,
        lineTotalCents: 2500 * reference.quantity,
      })),
      subtotalCents: items.reduce(
        (total, reference) => total + 2500 * reference.quantity,
        0
      ),
      allPurchasable: true,
    }));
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
    storefrontApi.placeOrder.mockResolvedValue({
      replayed: false,
      order: {
        trackingId: "CB-0123456789ABCDEFGHJK",
        status: "placed",
        paymentMethod: "cash_on_delivery",
        paymentStatus: "pending",
        placedAt: "2026-08-31T12:00:00.000Z",
        deliveryArea: "beirut",
        deliveryFeeCents: 500,
        subtotalCents: 2500,
        totalCents: 3000,
        items: [
          {
            name: "Moon Serum",
            selections: [],
            regularPriceCents: 3000,
            salePriceCents: 2500,
            unitPriceCents: 2500,
            quantity: 1,
            lineTotalCents: 2500,
          },
        ],
      },
    });
  });

  it("restores persisted references, validates server-side, updates quantity, and links to checkout", async () => {
    storefrontApi.validateCart.mockImplementation(async (items) => ({
      ...shell,
      items: [
        {
          ...row,
          reference: items[0],
          effectiveQuantity: items[0].quantity,
          canIncrement: items[0].quantity < 99,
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
    await waitFor(() =>
      expect(
        JSON.parse(localStorage.getItem("cosmicBeauty.guestCart.v1"))[0]
          .quantity
      ).toBe(2)
    );
  });

  it("subtracts purchased canonical identities while preserving increases and new items", async () => {
    const selections = [
      {
        optionTypeId: "11111111-1111-4111-8111-111111111111",
        optionValueId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      },
    ];
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([
        { slug: "moon-serum", quantity: 3, selections },
        { slug: "rose-mist", quantity: 1, selections: [] },
      ])
    );
    const user = userEvent.setup();
    renderPage(
      <SelectiveClearProbe
        purchased={[
          {
            slug: "moon-serum",
            quantity: 2,
            selections: [...selections].reverse(),
          },
        ]}
      />
    );
    await user.click(screen.getByRole("button", { name: "Complete purchase" }));
    await waitFor(() =>
      expect(JSON.parse(screen.getByLabelText("Remaining Cart").value)).toEqual(
        [
          { slug: "moon-serum", quantity: 1, selections },
          { slug: "rose-mist", quantity: 1, selections: [] },
        ]
      )
    );
    expect(screen.getByLabelText("Remaining count")).toHaveTextContent("2");
    expect(
      JSON.parse(localStorage.getItem("cosmicBeauty.guestCart.v1"))
    ).toHaveLength(2);
  });

  it("validates dynamic Beirut delivery and places a real COD Order", async () => {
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
        customer: {
          fullName: payload.customer.fullName.trim(),
          phone: payload.customer.phone,
          email: payload.customer.email,
          address: payload.customer.address,
          area: payload.customer.area,
        },
      };
    });
    const user = userEvent.setup();
    renderPage(<StorefrontCheckoutPage />);
    expect(
      await screen.findByRole("heading", { name: "Customer" })
    ).toBeInTheDocument();
    expect(screen.queryByText(/promo code/i)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Full Name/), {
      target: { value: "Luna Moon" },
    });
    fireEvent.change(screen.getByLabelText(/WhatsApp Number/), {
      target: { value: "70123456" },
    });
    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: "luna@example.test" },
    });
    fireEvent.change(screen.getByLabelText(/Delivery Address/), {
      target: { value: "Main Street 10" },
    });
    fireEvent.change(screen.getByLabelText(/Area\/Region/), {
      target: { value: "Beirut" },
    });
    await user.click(screen.getByRole("radio", { name: /Inside Beirut/ }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Place Order" })).toBeEnabled()
    );
    await user.click(screen.getByRole("button", { name: "Place Order" }));
    await waitFor(() =>
      expect(storefrontApi.placeOrder).toHaveBeenCalledOnce()
    );
    expect(storefrontApi.placeOrder.mock.calls[0][0]).toEqual({
      items: [item],
      customer: expect.objectContaining({ email: "luna@example.test" }),
      deliveryArea: "beirut",
      paymentMethod: "cash_on_delivery",
    });
    // The retired field is gone from the wire, not merely hidden.
    expect(
      storefrontApi.placeOrder.mock.calls[0][0].customer
    ).not.toHaveProperty("notes");
    expect(storefrontApi.placeOrder.mock.calls[0][1]).toMatch(
      /^[0-9a-f-]{36}$/i
    );
    expect(localStorage.getItem("cosmicBeauty.guestCart.v1")).toBe("[]");
    expect(
      JSON.parse(sessionStorage.getItem("cosmicBeauty.orderConfirmation.v1"))
        .trackingId
    ).toBe("CB-0123456789ABCDEFGHJK");
  });

  it("announces placement failure politely and focuses the placement alert", async () => {
    storefrontApi.validateCheckout.mockImplementation(async (payload) => ({
      ...shell,
      items: [row],
      subtotalCents: 2500,
      allPurchasable: true,
      deliveryOptions: [
        { id: "beirut", label: "Inside Beirut", feeCents: 500 },
      ],
      deliveryFeeCents: 500,
      totalCents: 3000,
      fieldErrors: {},
      readyToPlace: Boolean(
        payload.customer.fullName &&
        payload.customer.phone &&
        payload.customer.email &&
        payload.customer.address &&
        payload.customer.area &&
        payload.deliveryArea &&
        payload.paymentMethod
      ),
      customer: { ...payload.customer },
    }));
    storefrontApi.placeOrder.mockRejectedValue(
      Object.assign(new Error("boom"), { code: "ORDER_STOCK_CONFLICT" })
    );
    const user = userEvent.setup();
    renderPage(<StorefrontCheckoutPage />);
    expect(
      await screen.findByRole("heading", { name: "Customer" })
    ).toBeInTheDocument();
    for (const [label, value] of [
      [/Full Name/, "Luna Moon"],
      [/WhatsApp Number/, "70123456"],
      [/Email/, "luna@example.test"],
      [/Delivery Address/, "Main Street 10"],
      [/Area\/Region/, "Beirut"],
    ])
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    await user.click(screen.getByRole("radio", { name: /Inside Beirut/ }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Place Order" })).toBeEnabled()
    );
    await user.click(screen.getByRole("button", { name: "Place Order" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Cart or delivery availability changed/i);
    await waitFor(() => expect(alert).toHaveFocus());
    // The customer's input and Cart both survive a recoverable failure.
    expect(screen.getByLabelText(/Full Name/)).toHaveValue("Luna Moon");
    expect(
      JSON.parse(localStorage.getItem("cosmicBeauty.guestCart.v1"))
    ).toEqual([item]);
    // No backend error code is ever surfaced to the customer.
    expect(document.body.textContent).not.toMatch(/ORDER_STOCK_CONFLICT/);
  });

  it("offers Cash on Delivery only, with no Whish control or copy", async () => {
    storefrontApi.validateCheckout.mockResolvedValue({
      ...shell,
      items: [row],
      subtotalCents: 2500,
      allPurchasable: true,
      deliveryOptions: [
        { id: "beirut", label: "Inside Beirut", feeCents: 500 },
      ],
      deliveryFeeCents: 500,
      totalCents: 3000,
      fieldErrors: {},
      readyToPlace: false,
      customer: {},
    });
    renderPage(<StorefrontCheckoutPage />);
    expect(
      await screen.findByRole("heading", { name: "Payment Method" })
    ).toBeInTheDocument();
    expect(screen.getByText("Cash on Delivery")).toBeInTheDocument();
    expect(
      screen.getByText("Pay when your order arrives.")
    ).toBeInTheDocument();

    // Whish is deferred: no control, no "coming soon" copy, no mention at all.
    expect(document.body.textContent).not.toMatch(/whish/i);
    expect(screen.queryByText(/Temporarily unavailable/i)).toBeNull();
    expect(screen.queryByText(/coming soon/i)).toBeNull();
    // A single payment method is a statement, not an operable choice.
    expect(
      screen.queryAllByRole("radio", { name: /Cash on Delivery/ })
    ).toHaveLength(0);

    // The populated Checkout footer carries the published policy links from
    // its own payload. Awaited because a debounced re-validate briefly clears
    // the payload between renders.
    const legal = await screen.findByRole("navigation", {
      name: "Legal policies",
    });
    expect(
      within(legal).getByRole("link", { name: "Delivery" })
    ).toHaveAttribute("href", "/delivery-policy");
    expect(
      within(legal).getByRole("link", { name: "Privacy" })
    ).toHaveAttribute("href", "/privacy-policy");
  });

  it("reconciles Checkout quantities before displaying authoritative totals", async () => {
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([{ ...item, quantity: 5 }])
    );
    storefrontApi.validateCheckout.mockResolvedValue({
      ...shell,
      items: [
        {
          ...row,
          reference: { ...item, quantity: 5 },
          effectiveQuantity: 2,
          quantityAdjusted: true,
          canIncrement: false,
          lineTotalCents: 5000,
        },
      ],
      subtotalCents: 5000,
      allPurchasable: true,
      deliveryOptions: [
        { id: "beirut", label: "Inside Beirut", feeCents: 500 },
      ],
      deliveryFeeCents: null,
      totalCents: null,
      fieldErrors: {},
      readyToPlace: false,
    });
    renderPage(<StorefrontCheckoutPage />);
    expect((await screen.findAllByText("USD 50.00")).length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(
        JSON.parse(localStorage.getItem("cosmicBeauty.guestCart.v1"))[0]
          .quantity
      ).toBe(2)
    );
    // Submission validates customer fields; consent no longer disables it.
    expect(screen.getByRole("button", { name: "Place Order" })).toBeEnabled();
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
    // One control carries this name now: the backdrop no longer duplicates it.
    expect(screen.getAllByRole("button", { name: "Close cart" })).toHaveLength(
      1
    );
    expect(screen.getByRole("button", { name: "Close cart" })).toHaveFocus();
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
    await user.click(screen.getByRole("button", { name: "Close cart" }));
    expect(
      screen.queryByRole("dialog", { name: "Your cart" })
    ).not.toBeInTheDocument();
  });

  it("retries Cart validation from the drawer without dropping items", async () => {
    storefrontApi.validateCart.mockRejectedValueOnce(
      new Error("Connection lost.")
    );
    const user = userEvent.setup();
    renderPage(<StorefrontCartPage />);
    const trigger = screen.getByRole("button", { name: "Cart, 1 items" });
    await user.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Your cart" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Connection lost."
    );
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await within(dialog).findByText("Moon Serum")).toBeVisible();
    expect(screen.getByRole("button", { name: "Cart, 1 items" })).toBeVisible();
  });

  it("clamps persisted and typed overages and stops increment without exposing stock", async () => {
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([{ ...item, quantity: 8 }])
    );
    storefrontApi.validateCart.mockImplementation(async (items) => ({
      ...shell,
      items: [
        {
          ...row,
          reference: items[0],
          effectiveQuantity: Math.min(items[0].quantity, 2),
          quantityAdjusted: items[0].quantity > 2,
          canIncrement: items[0].quantity < 2,
          lineTotalCents: 2500 * Math.min(items[0].quantity, 2),
        },
      ],
      subtotalCents: 2500 * Math.min(items[0].quantity, 2),
      allPurchasable: true,
    }));
    const user = userEvent.setup();
    renderPage(<StorefrontCartPage />);
    const quantity = await screen.findByRole("textbox", {
      name: "Quantity for Moon Serum",
    });
    await waitFor(() => expect(quantity).toHaveValue("2"));
    expect(
      JSON.parse(localStorage.getItem("cosmicBeauty.guestCart.v1"))[0].quantity
    ).toBe(2);
    expect(screen.getByRole("button", { name: "Cart, 2 items" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Increase Moon Serum quantity" })
    ).toBeDisabled();
    expect(screen.queryByText(/requested quantity/i)).not.toBeInTheDocument();
    expect(
      screen.getByText("Quantity adjusted to the available maximum.")
    ).toHaveClass("storefront-sr-only");
    expect(
      screen.queryByText(/available units|in stock/i)
    ).not.toBeInTheDocument();

    fireEvent.change(quantity, { target: { value: "9" } });
    await waitFor(() => expect(quantity).toHaveValue("2"));
    await user.click(
      screen.getByRole("button", { name: "Decrease Moon Serum quantity" })
    );
    await waitFor(() => expect(quantity).toHaveValue("1"));
  });

  it("keeps Sold Out rows and blocks Checkout", async () => {
    storefrontApi.validateCart.mockResolvedValue({
      ...shell,
      items: [
        {
          ...row,
          status: "unavailable",
          code: "CART_QUANTITY_UNAVAILABLE",
          message: "Sold Out.",
          effectiveQuantity: null,
          canIncrement: false,
          unitPriceCents: null,
          lineTotalCents: null,
        },
      ],
      subtotalCents: 0,
      allPurchasable: false,
    });
    renderPage(<StorefrontCartPage />);
    expect(await screen.findByText("Sold Out.")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "PROCEED TO CHECKOUT" })
    ).toBeDisabled();
    expect(
      screen.queryByRole("link", { name: "PROCEED TO CHECKOUT" })
    ).toBeNull();
  });

  it("clears stale Checkout readiness on Cart failure and retries in place", async () => {
    const valid = {
      ...shell,
      items: [row],
      subtotalCents: 2500,
      allPurchasable: true,
    };
    storefrontApi.validateCart
      .mockResolvedValueOnce(valid)
      .mockRejectedValueOnce(new Error("Connection lost."))
      .mockResolvedValue(valid);
    const user = userEvent.setup();
    renderPage(<StorefrontCartPage />);
    await screen.findByRole("link", { name: "PROCEED TO CHECKOUT" });
    await user.click(
      screen.getByRole("button", { name: "Increase Moon Serum quantity" })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connection lost."
    );
    expect(
      screen.queryByRole("link", { name: "PROCEED TO CHECKOUT" })
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(
        screen.getByRole("link", { name: "PROCEED TO CHECKOUT" })
      ).toBeVisible()
    );
  });

  it("clears Checkout readiness on failure and retries without losing fields", async () => {
    const checkoutResult = (payload) => ({
      ...shell,
      items: [row],
      subtotalCents: 2500,
      allPurchasable: true,
      deliveryOptions: [
        { id: "beirut", label: "Inside Beirut", feeCents: 500 },
      ],
      deliveryFeeCents: payload.deliveryArea ? 500 : null,
      totalCents: payload.deliveryArea ? 3000 : null,
      fieldErrors: {},
      readyToPlace: Boolean(payload.deliveryArea && payload.paymentMethod),
    });
    storefrontApi.validateCheckout.mockImplementation(async (payload) =>
      checkoutResult(payload)
    );
    const user = userEvent.setup();
    renderPage(<StorefrontCheckoutPage />);
    await screen.findByRole("heading", { name: "Customer" });
    await user.type(screen.getByLabelText(/Full Name/), "Luna Moon");
    await user.click(screen.getByRole("radio", { name: /Inside Beirut/ }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Place Order" })).toBeEnabled()
    );

    storefrontApi.validateCheckout.mockRejectedValueOnce(
      new Error("Connection lost.")
    );
    await user.type(screen.getByLabelText(/Delivery Address/), "12 Cedar St");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connection lost."
    );
    expect(screen.getByRole("button", { name: "Place Order" })).toBeDisabled();
    expect(screen.getByLabelText(/Full Name/)).toHaveValue("Luna Moon");
    expect(screen.getByLabelText(/Delivery Address/)).toHaveValue(
      "12 Cedar St"
    );

    storefrontApi.validateCheckout.mockImplementation(async (payload) =>
      checkoutResult(payload)
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Place Order" })).toBeEnabled()
    );
  });

  it("associates Checkout errors and focuses the first invalid field on submit", async () => {
    storefrontApi.validateCheckout.mockResolvedValue({
      ...shell,
      items: [row],
      subtotalCents: 2500,
      allPurchasable: true,
      deliveryOptions: [
        { id: "beirut", label: "Inside Beirut", feeCents: 500 },
      ],
      deliveryFeeCents: null,
      totalCents: null,
      fieldErrors: {
        fullName: "Enter your full name.",
        phone: "Enter a WhatsApp number.",
      },
      readyToPlace: false,
    });
    renderPage(<StorefrontCheckoutPage />);
    const name = await screen.findByLabelText(/Full Name/);
    await waitFor(() =>
      expect(name).toHaveAttribute("aria-describedby", "checkout-name-error")
    );
    expect(screen.getByText("Enter your full name.")).toHaveAttribute(
      "id",
      "checkout-name-error"
    );
    fireEvent.submit(name.closest("form"));
    await waitFor(() => expect(name).toHaveFocus());
  });

  it("loads the public shell for an empty Cart and Checkout", async () => {
    localStorage.clear();
    const { unmount } = renderPage(<StorefrontCartPage />);
    expect(
      await screen.findByRole("heading", { name: "Your cart is empty" })
    ).toBeVisible();
    await waitFor(() => expect(storefrontApi.getLanding).toHaveBeenCalled());
    const cartTrigger = screen.getByRole("button", { name: "Cart, 0 items" });
    await userEvent.setup().click(cartTrigger);
    const emptyDialog = screen.getByRole("dialog", { name: "Your cart" });
    expect(
      within(emptyDialog).getByRole("link", { name: "Add more items" })
    ).toBeVisible();
    await within(emptyDialog).findByText("People also bought");
    const focusable = Array.from(
      emptyDialog.querySelectorAll("a[href], button:not(:disabled)")
    );
    const last = focusable.at(-1);
    last.focus();
    await userEvent.setup().tab();
    expect(
      within(emptyDialog).getByRole("button", { name: "Close cart" })
    ).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(cartTrigger).toHaveFocus();
    unmount();

    renderPage(<StorefrontCheckoutPage />);
    expect(
      await screen.findByRole("heading", { name: "Your cart is empty." })
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Continue Shopping" })
    ).toHaveAttribute("href", "/shop");
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Open navigation menu" }));
    // Both navigations are in the markup and the viewport range decides which
    // is shown, so scope the assertion to the drawer this test opened.
    const menu = await screen.findByRole("dialog", { name: "Main navigation" });
    // A button: the drawer's category controls drive Shop's filter through
    // useNavigate rather than posing as documents.
    expect(within(menu).getByRole("button", { name: "Makeup" })).toBeVisible();
  });

  it("recovers from malformed storage and ignores invalid references", async () => {
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([
        null,
        { slug: "Bad Slug", quantity: 1 },
        { slug: "bad-quantity", quantity: 0 },
        { slug: "bad-selections", quantity: 1, selections: {} },
        item,
      ])
    );
    const { unmount } = renderPage(<CartProbe />);
    expect(screen.getByLabelText("Cart count")).toHaveTextContent("1");
    await waitFor(() =>
      expect(storefrontApi.validateCart).toHaveBeenCalledWith([item])
    );
    unmount();

    localStorage.setItem("cosmicBeauty.guestCart.v1", "{not-json");
    renderPage(<CartProbe />);
    expect(screen.getByLabelText("Cart count")).toHaveTextContent("0");
    expect(localStorage.getItem("cosmicBeauty.guestCart.v1")).toBe("[]");
  });

  it("canonicalizes and merges logical Cart identities", async () => {
    const typeA = "10000000-0000-4000-8000-000000000001";
    const typeB = "10000000-0000-4000-8000-000000000002";
    const valueA = "20000000-0000-4000-8000-000000000001";
    const valueB = "20000000-0000-4000-8000-000000000002";
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([
        item,
        { ...item, quantity: 2 },
        { slug: "ready-set", quantity: 1 },
        { slug: "ready-set", quantity: 2 },
        { slug: "custom-set", quantity: 1 },
        { slug: "custom-set", quantity: 3 },
        {
          slug: "configurable",
          quantity: 1,
          selections: [
            { optionTypeId: typeA, optionValueId: valueA },
            { optionTypeId: typeB, optionValueId: valueB },
          ],
        },
        {
          slug: "configurable",
          quantity: 2,
          selections: [
            { optionTypeId: typeB, optionValueId: valueB },
            { optionTypeId: typeA, optionValueId: valueA },
          ],
        },
      ])
    );
    renderPage(<CartProbe />);
    const references = JSON.parse(
      screen.getByLabelText("Cart references").textContent
    );
    expect(references).toHaveLength(4);
    expect(references.map(({ quantity }) => quantity)).toEqual([3, 3, 4, 3]);
    expect(
      references[3].selections.map(({ optionTypeId }) => optionTypeId)
    ).toEqual([typeA, typeB]);
  });

  it("discards untrusted presentation data and persists server quantity", async () => {
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([
        {
          ...item,
          quantity: 9,
          name: "Fake name",
          price: 1,
          total: 1,
          image: "https://evil.invalid/image",
          availability: 999,
        },
      ])
    );
    storefrontApi.validateCart.mockResolvedValue({
      ...shell,
      items: [
        { ...row, reference: { ...item, quantity: 9 }, effectiveQuantity: 2 },
      ],
      subtotalCents: 5000,
      allPurchasable: true,
    });
    renderPage(<CartProbe />);
    await waitFor(() =>
      expect(storefrontApi.validateCart).toHaveBeenCalledWith([
        { ...item, quantity: 9 },
      ])
    );
    await waitFor(() =>
      expect(
        JSON.parse(localStorage.getItem("cosmicBeauty.guestCart.v1"))
      ).toEqual([{ ...item, quantity: 2 }])
    );
    expect(screen.getByLabelText("Cart count")).toHaveTextContent("2");
  });

  it("synchronizes canonical Cart state across tabs and survives malformed updates", async () => {
    renderPage(<CartProbe />);
    await waitFor(() =>
      expect(screen.getByLabelText("Cart count")).toHaveTextContent("1")
    );
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([item, { ...item, quantity: 2 }])
    );
    fireEvent(
      window,
      new StorageEvent("storage", { key: "cosmicBeauty.guestCart.v1" })
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Cart count")).toHaveTextContent("3")
    );

    localStorage.setItem("cosmicBeauty.guestCart.v1", "invalid");
    fireEvent(
      window,
      new StorageEvent("storage", { key: "cosmicBeauty.guestCart.v1" })
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Cart count")).toHaveTextContent("0")
    );
    expect(localStorage.getItem("cosmicBeauty.guestCart.v1")).toBe("[]");
  });
});

/** Invokes shared guards directly, including repeated calls in one render. */
function PendingProbe() {
  const {
    items,
    updateQuantity,
    addItem,
    identity,
    canIncrementFor,
    canAddItem,
    reconcileValidatedCart,
  } = useCart();
  const key = items[0] ? identity(items[0]) : "";
  return (
    <>
      <button
        onClick={() => {
          for (let i = 1; i <= 5; i += 1)
            updateQuantity(key, items[0].quantity + i);
        }}
      >
        Burst increments
      </button>
      <button
        onClick={() => {
          for (let i = 0; i < 5; i += 1) addItem(item);
        }}
      >
        Burst additions
      </button>
      <button onClick={() => reconcileValidatedCart({ items: [row] })}>
        Reconcile old
      </button>
      <output aria-label="Can increment">{String(canIncrementFor(key))}</output>
      <output aria-label="Can add">{String(canAddItem(item))}</output>
      <output aria-label="Can add new item">
        {String(canAddItem({ ...item, slug: "rose-mist" }))}
      </output>
    </>
  );
}

describe("cart stock privacy", () => {
  const validated = (references, stock = 3) => ({
    ...shell,
    items: references.map((reference, index) => ({
      ...row,
      index,
      reference,
      status: stock ? "valid" : "unavailable",
      message: stock ? null : "Sold Out.",
      effectiveQuantity: stock ? Math.min(reference.quantity, stock) : null,
      quantityAdjusted: stock > 0 && reference.quantity > stock,
      canIncrement: reference.quantity < stock,
      lineTotalCents: 2500 * Math.min(reference.quantity, stock),
    })),
    subtotalCents: 2500,
    allPurchasable: stock > 0,
  });
  const increase = () =>
    screen.getByRole("button", { name: /Increase .*quantity/i });
  const noCounts = () =>
    expect(
      screen.queryByText(/only \d+|\d+ items? (?:remaining|left|available)/i)
    ).toBeNull();
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    localStorage.setItem("cosmicBeauty.guestCart.v1", JSON.stringify([item]));
    storefrontApi.getLanding.mockResolvedValue(shell);
    storefrontApi.getProducts.mockResolvedValue({ products: [] });
    storefrontApi.validateCart.mockImplementation(async (references) =>
      validated(references)
    );
  });

  it("shows cart quantities and generic correction without stock counts", async () => {
    renderPage(<StorefrontCartPage />);
    await waitFor(() => expect(increase()).toBeEnabled());
    noCounts();
    fireEvent.change(screen.getByLabelText(/Quantity for/), {
      target: { value: "9" },
    });
    expect(increase()).toBeDisabled();
    await waitFor(() =>
      expect(screen.getByLabelText(/Quantity for/)).toHaveValue("3")
    );
    expect(
      await screen.findByText("Quantity adjusted because availability changed.")
    ).toBeInTheDocument();
    expect(increase()).toBeDisabled();
    expect(storefrontApi.validateCart.mock.calls.at(-1)[0][0].quantity).toBe(9);
    noCounts();
  });

  it.each(["Burst increments", "Burst additions"])(
    "blocks %s synchronously until the request settles",
    async (action) => {
      renderPage(
        <>
          <StorefrontCartPage />
          <PendingProbe />
        </>
      );
      await waitFor(() => expect(increase()).toBeEnabled());
      let resolve;
      storefrontApi.validateCart.mockImplementationOnce(
        (references) =>
          new Promise((done) => {
            resolve = () => done(validated(references));
          })
      );
      fireEvent.click(screen.getByRole("button", { name: action }));
      expect(screen.getByLabelText(/Quantity for/)).toHaveValue("2");
      expect(increase()).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: action }));
      fireEvent.click(screen.getByRole("button", { name: "Reconcile old" }));
      expect(screen.getByLabelText("Can increment")).toHaveTextContent("false");
      expect(screen.getByLabelText(/Quantity for/)).toHaveValue("2");
      await waitFor(() => expect(resolve).toBeTypeOf("function"));
      resolve();
      await waitFor(() => expect(increase()).toBeEnabled());
      fireEvent.click(increase());
      await waitFor(() =>
        expect(screen.getByLabelText(/Quantity for/)).toHaveValue("3")
      );
      await waitFor(() => expect(increase()).toBeDisabled());
    }
  );

  it("releases a failed request lock for manual retry and preserves server availability", async () => {
    renderPage(
      <>
        <StorefrontCartPage />
        <PendingProbe />
      </>
    );
    await waitFor(() => expect(increase()).toBeEnabled());
    let reject;
    storefrontApi.validateCart.mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        })
    );
    fireEvent.click(screen.getByRole("button", { name: "Burst increments" }));
    fireEvent.click(screen.getByRole("button", { name: "Burst additions" }));
    expect(screen.getByLabelText(/Quantity for/)).toHaveValue("2");
    expect(increase()).toBeDisabled();
    expect(screen.getByLabelText("Can add")).toHaveTextContent("false");
    await waitFor(() => expect(reject).toBeTypeOf("function"));
    reject(new Error("Connection lost"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connection lost"
    );
    await waitFor(() => expect(increase()).toBeEnabled());
    expect(screen.getByLabelText("Can add")).toHaveTextContent("true");

    let resolve;
    storefrontApi.validateCart.mockImplementationOnce(
      (references) =>
        new Promise((done) => {
          resolve = () => done(validated(references));
        })
    );
    fireEvent.click(screen.getByRole("button", { name: "Burst additions" }));
    fireEvent.click(screen.getByRole("button", { name: "Burst increments" }));
    expect(screen.getByLabelText(/Quantity for/)).toHaveValue("3");
    expect(increase()).toBeDisabled();
    await waitFor(() => expect(resolve).toBeTypeOf("function"));
    resolve();
    // This line has reached the server's limit, but the global pending lock is gone.
    await waitFor(() =>
      expect(screen.getByLabelText("Can add new item")).toHaveTextContent(
        "true"
      )
    );
    expect(increase()).toBeDisabled();
    expect(screen.getByLabelText("Can add")).toHaveTextContent("false");
    expect(storefrontApi.validateCart).toHaveBeenCalledTimes(3);
    expect(
      JSON.parse(localStorage.getItem("cosmicBeauty.guestCart.v1"))[0].quantity
    ).toBe(3);
  });

  it("blocks increases before validation and after failure until a successful retry", async () => {
    storefrontApi.validateCart.mockRejectedValueOnce(
      new Error("Connection lost")
    );
    renderPage(
      <>
        <StorefrontCartPage />
        <PendingProbe />
      </>
    );
    fireEvent.click(screen.getByRole("button", { name: "Burst increments" }));
    expect(screen.getByLabelText(/Quantity for/)).toHaveValue("1");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connection lost"
    );
    fireEvent.click(screen.getByRole("button", { name: "Burst additions" }));
    expect(screen.getByLabelText(/Quantity for/)).toHaveValue("1");
    expect(increase()).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(increase()).toBeEnabled());
  });

  it("preserves SOLD OUT and requested quantities without a numeric limit", async () => {
    storefrontApi.validateCart.mockImplementation(async (references) =>
      validated(references, 0)
    );
    renderPage(<StorefrontCartPage />);
    expect(await screen.findByText("Sold Out.")).toBeVisible();
    expect(increase()).toBeDisabled();
    expect(screen.getByLabelText(/Quantity for/)).toHaveValue("1");
    noCounts();
  });
});

describe("checkout stock corrections", () => {
  const fill = (user) => {
    fireEvent.change(screen.getByLabelText(/Full Name/), {
      target: { value: "Luna Moon" },
    });
    fireEvent.change(screen.getByLabelText(/WhatsApp Number/), {
      target: { value: "70123456" },
    });
    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: "luna@example.test" },
    });
    fireEvent.change(screen.getByLabelText(/Delivery Address/), {
      target: { value: "Main Street 10" },
    });
    fireEvent.change(screen.getByLabelText(/Area\/Region/), {
      target: { value: "Beirut" },
    });
    return user.click(screen.getByRole("radio", { name: /Inside Beirut/ }));
  };
  const checkoutShell = (items, overrides = {}) => ({
    ...shell,
    items,
    subtotalCents: 2500,
    allPurchasable: true,
    deliveryOptions: [{ id: "beirut", label: "Inside Beirut", feeCents: 500 }],
    deliveryFeeCents: 500,
    totalCents: 3000,
    fieldErrors: {},
    readyToPlace: true,
    customer: {
      fullName: "Luna Moon",
      phone: "70123456",
      email: "luna@example.test",
      address: "Main Street 10",
      area: "Beirut",
    },
    ...overrides,
  });

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    storefrontApi.getLanding.mockResolvedValue(shell);
    storefrontApi.getProducts.mockResolvedValue({ products: [] });
    // The provider revalidates the basket behind every Checkout render.
    storefrontApi.validateCart.mockImplementation(async (references) => ({
      ...shell,
      items: references.map((reference, index) => ({
        ...row,
        index,
        reference,
        effectiveQuantity: reference.quantity,
        canIncrement: true,
      })),
      subtotalCents: 2500,
      allPurchasable: true,
    }));
  });

  it("refuses to place a reduced quantity silently", async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([{ ...item, quantity: 3 }])
    );
    // Three units are available while the form is filled in.
    let stock = 3;
    storefrontApi.validateCheckout.mockImplementation(async (payload) =>
      checkoutShell([
        {
          ...row,
          reference: payload.items[0],
          effectiveQuantity: Math.min(payload.items[0].quantity, stock),
          quantityAdjusted: payload.items[0].quantity > stock,
          canIncrement: payload.items[0].quantity < stock,
        },
      ])
    );
    renderPage(<StorefrontCheckoutPage />);
    await screen.findByRole("heading", { name: "Customer" });
    await fill(user);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Place Order" })).toBeEnabled()
    );
    // Someone else takes the last two units in the moment before submitting.
    stock = 1;
    await user.click(screen.getByRole("button", { name: "Place Order" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Availability changed while you were checking out."
    );
    expect(storefrontApi.placeOrder).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        JSON.parse(localStorage.getItem("cosmicBeauty.guestCart.v1"))[0]
          .quantity
      ).toBe(1)
    );
  });

  it("carries Custom Set component selections into the placement", async () => {
    const user = userEvent.setup();
    const componentSelections = [
      {
        groupId: "c0000000-0000-4000-8000-000000000001",
        sku: "GOLI-60",
      },
    ];
    const setItem = { ...item, slug: "cosmic-set", componentSelections };
    localStorage.setItem(
      "cosmicBeauty.guestCart.v1",
      JSON.stringify([setItem])
    );
    storefrontApi.validateCheckout.mockImplementation(async (payload) =>
      checkoutShell([
        {
          ...row,
          reference: payload.items[0],
          effectiveQuantity: payload.items[0].quantity,
          canIncrement: true,
        },
      ])
    );
    renderPage(<StorefrontCheckoutPage />);
    await screen.findByRole("heading", { name: "Customer" });
    await fill(user);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Place Order" })).toBeEnabled()
    );
    await user.click(screen.getByRole("button", { name: "Place Order" }));
    await waitFor(() =>
      expect(storefrontApi.placeOrder).toHaveBeenCalledOnce()
    );
    expect(storefrontApi.placeOrder.mock.calls[0][0].items).toEqual([
      { slug: "cosmic-set", quantity: 1, selections: [], componentSelections },
    ]);
  });
});
