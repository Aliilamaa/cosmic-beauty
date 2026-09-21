import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CartProvider } from "../context/CartContext.jsx";
import StorefrontLayout from "../layouts/StorefrontLayout.jsx";
import StorefrontCheckoutPage from "../pages/StorefrontCheckoutPage.jsx";
import StorefrontPolicyPage from "../pages/StorefrontPolicyPage.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

vi.mock("../services/storefrontApi.js", () => ({
  validateCart: vi.fn(),
  validateCheckout: vi.fn(),
  placeOrder: vi.fn(),
  getProducts: vi.fn(),
  getLanding: vi.fn(),
  getPolicyContent: vi.fn(),
  storefrontImageUrl: (id, rendition, version) =>
    `/images/${id}/${rendition}?v=${version}`,
}));

const item = { slug: "moon-serum", quantity: 1, selections: [] };
const policyResponse = (slug, version = 1) => ({
  policy: {
    slug,
    version,
    title: slug,
    body: `${slug} version ${version}`,
    createdAt: "2026-09-01T00:00:00.000Z",
  },
});

const shell = {
  navigation: { categories: [], brands: [] },
  storeDetails: null,
  publishedPolicySlugs: ["terms", "privacy", "cancellation-refund"],
};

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

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  localStorage.setItem("cosmicBeauty.guestCart.v1", JSON.stringify([item]));
  storefrontApi.getLanding.mockResolvedValue({
    navigation: { categories: [], brands: [] },
    storeDetails: null,
    publishedPolicySlugs: ["terms", "privacy", "cancellation-refund"],
  });
  storefrontApi.getPolicyContent.mockImplementation(async (slug) =>
    policyResponse(slug)
  );
  storefrontApi.validateCart.mockImplementation(async (items) => ({
    ...shell,
    items: items.map((reference, index) => ({ ...row, index, reference })),
    subtotalCents: 2500,
    allPurchasable: true,
  }));
  storefrontApi.validateCheckout.mockImplementation(async (payload) => ({
    ...shell,
    items: [row],
    subtotalCents: 2500,
    allPurchasable: true,
    deliveryOptions: [
      { id: "beirut", label: "Inside Beirut", feeCents: 500 },
      { id: "outside_beirut", label: "Outside Beirut", feeCents: 800 },
    ],
    selectedDeliveryArea: payload.deliveryArea,
    deliveryFeeCents: payload.deliveryArea === "beirut" ? 500 : null,
    totalCents: payload.deliveryArea === "beirut" ? 3000 : null,
    fieldErrors: {},
    readyToPlace: true,
    customer: {
      fullName: payload.customer.fullName.trim(),
      phone: payload.customer.phone,
      email: payload.customer.email,
      address: payload.customer.address,
      area: payload.customer.area,
    },
  }));
});

function renderCheckout() {
  return render(
    <MemoryRouter>
      <CartProvider>
        <Routes>
          <Route element={<StorefrontLayout />}>
            <Route path="*" element={<StorefrontCheckoutPage />} />
            <Route
              path="/order-confirmation"
              element={<h1>Order confirmed</h1>}
            />
          </Route>
        </Routes>
      </CartProvider>
    </MemoryRouter>
  );
}

async function fillCustomer() {
  renderCheckout();
  await screen.findByRole("heading", { name: "Customer" });
  const user = userEvent.setup();
  for (const [label, value] of [
    [/Full Name/, "Luna Moon"],
    [/WhatsApp Number/, "70123456"],
    [/Email/, "luna@example.test"],
    [/Delivery Address/, "Main Street 10"],
    [/Area\/Region/, "Beirut"],
  ]) {
    await user.clear(screen.getByLabelText(label));
    await user.type(screen.getByLabelText(label), value);
  }
  await user.click(screen.getByRole("radio", { name: /Inside Beirut/ }));
  return user;
}

describe("checkout without policy consent", () => {
  it("still validates customer fields on submission without a consent gate", async () => {
    storefrontApi.validateCheckout.mockImplementation(async (payload) => ({
      ...shell,
      items: [row],
      allPurchasable: true,
      customer: payload.customer,
      fieldErrors: { fullName: "Enter your full name." },
      readyToPlace: false,
    }));
    renderCheckout();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Place Order" })).toBeEnabled()
    );
    await userEvent.click(screen.getByRole("button", { name: "Place Order" }));
    const name = screen.getByLabelText(/Full Name/);
    await waitFor(() =>
      expect(name).toHaveAttribute("aria-describedby", "checkout-name-error")
    );
    await waitFor(() => expect(name).toHaveFocus());
    expect(storefrontApi.placeOrder).not.toHaveBeenCalled();
  });
  it.each(["unavailable", "unpublished", "loading"])(
    "places guest COD without consent even when policies are %s",
    async (state) => {
      storefrontApi.getPolicyContent.mockImplementation(() =>
        state === "loading"
          ? new Promise(() => {})
          : Promise.reject(
              Object.assign(new Error("Policy unavailable"), {
                code: "CONTENT_POLICY_UNPUBLISHED",
              })
            )
      );
      storefrontApi.getLanding.mockResolvedValue({
        ...shell,
        publishedPolicySlugs: [],
      });
      storefrontApi.placeOrder.mockResolvedValue({
        order: {
          trackingId: "CB-0123456789ABCDEFGHJK",
          status: "placed",
          paymentMethod: "cash_on_delivery",
          paymentStatus: "pending",
          placedAt: "2026-09-01",
          items: [],
          subtotalCents: 2500,
          deliveryFeeCents: 500,
          totalCents: 3000,
        },
      });
      const user = await fillCustomer();
      const form = screen.getByLabelText(/Full Name/).closest("form");
      expect(within(form).queryByRole("checkbox")).toBeNull();
      expect(
        within(form).queryByText(
          /I agree|Load policies again|Checkout policies/i
        )
      ).toBeNull();
      expect(
        within(form).queryByRole("link", { name: /Terms|Privacy|Cancellation/ })
      ).toBeNull();
      expect(within(form).getByText("Cash on Delivery")).toBeVisible();
      expect(screen.queryByLabelText(/Delivery Notes/)).toBeNull();
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Place Order" })
        ).toBeEnabled()
      );
      await user.click(screen.getByRole("button", { name: "Place Order" }));
      expect(
        await screen.findByRole("heading", { name: "Order confirmed" })
      ).toBeVisible();
      expect(storefrontApi.getPolicyContent).not.toHaveBeenCalled();
      expect(storefrontApi.placeOrder).toHaveBeenCalledTimes(1);
      const [intent, key] = storefrontApi.placeOrder.mock.calls[0];
      expect(intent.paymentMethod).toBe("cash_on_delivery");
      expect(key).toMatch(/^[a-f0-9-]{36}$/);
      for (const payload of [
        intent,
        ...storefrontApi.validateCheckout.mock.calls.map(
          ([payload]) => payload
        ),
      ]) {
        expect(payload).not.toHaveProperty("acceptedPolicies");
        expect(payload).not.toHaveProperty("acceptedPolicyVersions");
        expect(payload.customer).not.toHaveProperty("notes");
      }
    }
  );
});

describe("pinned policy reading", () => {
  it("sends the pinned version to the public policy API", async () => {
    const { getPolicyContent } = await vi.importActual(
      "../services/storefrontApi.js"
    );
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => policyResponse("terms", 7),
    });
    try {
      await expect(getPolicyContent("terms", "7")).resolves.toEqual(
        policyResponse("terms", 7)
      );
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(
          /\/api\/storefront\/content\/policies\/terms\?version=7$/
        ),
        expect.objectContaining({ method: "GET" })
      );
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("loads the version from a public policy link and never falls back to current text", async () => {
    storefrontApi.getPolicyContent.mockImplementation(async (slug, version) =>
      policyResponse(slug, version)
    );
    render(
      <MemoryRouter initialEntries={["/terms?version=7"]}>
        <StorefrontPolicyPage slug="terms" fallbackTitle="Terms" />
        <Link to="/terms?version=8">Read another version</Link>
      </MemoryRouter>
    );
    expect(await screen.findByText("terms version 7")).toBeVisible();
    expect(storefrontApi.getPolicyContent).toHaveBeenCalledExactlyOnceWith(
      "terms",
      "7"
    );
    let reject;
    storefrontApi.getPolicyContent.mockImplementation(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        })
    );
    await userEvent
      .setup()
      .click(screen.getByRole("link", { name: "Read another version" }));
    expect(screen.queryByText("terms version 7")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Loading policy");
    reject(new Error("Version unavailable"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Version unavailable"
    );
    expect(screen.queryByText("terms version 7")).not.toBeInTheDocument();
    expect(storefrontApi.getPolicyContent).toHaveBeenLastCalledWith(
      "terms",
      "8"
    );
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Try again" }));
    expect(storefrontApi.getPolicyContent).toHaveBeenLastCalledWith(
      "terms",
      "8"
    );
  });
});

describe("delivery notes withdrawal", () => {
  it("offers no Delivery Notes field anywhere on the Checkout", async () => {
    renderCheckout();
    await screen.findByRole("heading", { name: "Customer" });
    expect(screen.queryByLabelText(/Delivery Notes/i)).toBeNull();
    // The Delivery Address field it used to sit beside is untouched.
    expect(screen.getByLabelText(/Delivery Address/)).toBeInTheDocument();
  });

  it("never sends notes on the validate-as-you-type request either", async () => {
    await fillCustomer();
    await waitFor(() =>
      expect(storefrontApi.validateCheckout).toHaveBeenCalled()
    );
    for (const [payload] of storefrontApi.validateCheckout.mock.calls) {
      expect(payload.customer).not.toHaveProperty("notes");
      expect(payload).not.toHaveProperty("acceptedPolicies");
      expect(payload).not.toHaveProperty("acceptedPolicyVersions");
    }
  });
});
