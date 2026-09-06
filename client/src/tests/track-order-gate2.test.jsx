import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CartProvider } from "../context/CartContext.jsx";
import StorefrontTrackOrderPage from "../pages/StorefrontTrackOrderPage.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

vi.mock("../services/storefrontApi.js", () => ({
  getLanding: vi.fn(),
  trackOrder: vi.fn(),
  validateCart: vi.fn(),
  getProducts: vi.fn(),
  storefrontImageUrl: vi.fn(),
}));

const trackedOrder = {
  trackingId: "CB-0123456789ABCDEFGHJK",
  placedAt: "2026-08-30T10:00:00.000Z",
  status: "out_for_delivery",
  statusLabel: "Out for delivery",
  paymentMethod: "cash_on_delivery",
  paymentMethodLabel: "Cash on Delivery",
  paymentStatus: "pending",
  paymentStatusLabel: "Pending",
  currency: "USD",
  subtotalCents: "4000",
  deliveryFeeCents: 500,
  totalCents: "4500",
  items: [
    {
      name: "Moon Set",
      selections: [{ optionName: "Size", value: "Large" }],
      quantity: 1,
      unitPriceCents: 4000,
      lineTotalCents: "4000",
      components: [
        {
          name: "Rose Serum",
          selections: [{ optionName: "Shade", value: "Blush" }],
          quantity: 2,
        },
      ],
    },
  ],
  timeline: [
    {
      step: "placed",
      label: "Placed",
      state: "complete",
      occurredAt: "2026-08-30T10:00:00.000Z",
    },
    {
      step: "confirmed",
      label: "Confirmed",
      state: "complete",
      occurredAt: "2026-08-30T11:00:00.000Z",
    },
    {
      step: "out_for_delivery",
      label: "Out for delivery",
      state: "current",
      occurredAt: "2026-08-30T12:00:00.000Z",
    },
    {
      step: "delivered",
      label: "Delivered",
      state: "upcoming",
      occurredAt: null,
    },
  ],
  customerName: "PRIVATE CUSTOMER",
  sku: "PRIVATE-SKU",
  internalId: "11111111-1111-4111-8111-111111111111",
};

function renderPage() {
  return render(
    <CartProvider>
      <MemoryRouter>
        <StorefrontTrackOrderPage />
      </MemoryRouter>
    </CartProvider>
  );
}

async function enterLookup(user) {
  await user.type(
    screen.getByLabelText("Tracking ID"),
    trackedOrder.trackingId
  );
  await user.type(screen.getByLabelText("Phone number"), "70 123 456");
}

describe("public Track Order", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    storefrontApi.getLanding.mockResolvedValue({
      categories: [],
      brands: [],
      storeDetails: {},
    });
    storefrontApi.trackOrder.mockResolvedValue({ order: trackedOrder });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  it("requires both private fields and submits the exact POST intent without persistence", async () => {
    const user = userEvent.setup();
    renderPage();
    const tracking = screen.getByLabelText("Tracking ID");
    const phone = screen.getByLabelText("Phone number");
    expect(tracking).toBeRequired();
    expect(phone).toBeRequired();
    expect(tracking).toHaveAccessibleDescription(
      /reference beginning with CB-/i
    );
    expect(phone).toHaveAccessibleDescription(/same Lebanon phone number/i);
    await enterLookup(user);
    await user.click(screen.getByRole("button", { name: "Track Order" }));
    await waitFor(() =>
      expect(storefrontApi.trackOrder).toHaveBeenCalledWith({
        trackingId: trackedOrder.trackingId,
        phone: "70 123 456",
      })
    );
    expect(window.location.search).toBe("");
    expect(JSON.stringify(localStorage)).not.toContain("70 123 456");
    expect(JSON.stringify(sessionStorage)).not.toContain("70 123 456");
  });

  it("locks duplicate submission while pending", async () => {
    let resolve;
    storefrontApi.trackOrder.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      })
    );
    const user = userEvent.setup();
    renderPage();
    await enterLookup(user);
    const submit = screen.getByRole("button", { name: "Track Order" });
    await user.click(submit);
    expect(screen.getByRole("button", { name: "Tracking…" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Tracking…" }));
    expect(storefrontApi.trackOrder).toHaveBeenCalledOnce();
    resolve({ order: trackedOrder });
    expect(await screen.findByText("Moon Set")).toBeInTheDocument();
  });

  it("preserves fields and uses generic lookup, throttle, and network failures", async () => {
    const user = userEvent.setup();
    storefrontApi.trackOrder.mockRejectedValueOnce(
      Object.assign(new Error("miss"), { code: "ORDER_NOT_FOUND", status: 404 })
    );
    renderPage();
    await enterLookup(user);
    await user.click(screen.getByRole("button", { name: "Track Order" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "couldn't find an Order matching those details"
    );
    await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());
    expect(screen.getByLabelText("Tracking ID")).toHaveValue(
      trackedOrder.trackingId
    );
    expect(screen.getByLabelText("Phone number")).toHaveValue("70 123 456");

    storefrontApi.trackOrder.mockRejectedValueOnce(
      Object.assign(new Error("rate"), {
        code: "TRACK_ORDER_THROTTLED",
        status: 429,
      })
    );
    await user.click(screen.getByRole("button", { name: "Try Again" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many tracking attempts"
    );

    storefrontApi.trackOrder.mockRejectedValueOnce(new TypeError("network"));
    await user.click(screen.getByRole("button", { name: "Try Again" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "couldn't track your Order right now"
    );
  });

  it("renders safe receipt snapshots, string cents, payment, and server timeline only", async () => {
    const user = userEvent.setup();
    renderPage();
    await enterLookup(user);
    await user.click(screen.getByRole("button", { name: "Track Order" }));
    expect(
      await screen.findByRole("heading", { name: "Out for delivery" })
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Out for delivery" })
      ).toHaveFocus()
    );
    expect(screen.getByText("Size: Large")).toBeInTheDocument();
    expect(screen.getByText(/Rose Serum × 2/)).toBeInTheDocument();
    expect(screen.getByText("Shade: Blush")).toBeInTheDocument();
    expect(screen.getAllByText("USD 40.00").length).toBeGreaterThan(1);
    expect(screen.getByText("USD 5.00")).toBeInTheDocument();
    expect(screen.getByText("USD 45.00")).toBeInTheDocument();
    expect(screen.getByText("Cash on Delivery")).toBeInTheDocument();
    expect(screen.getByText("Pending")).toBeInTheDocument();
    expect(screen.getByText("Delivered").closest("li")).not.toHaveTextContent(
      /\d{4}/
    );
    expect(
      within(screen.getByRole("list", { name: "Order progress" }))
        .getByText("Out for delivery")
        .closest("li")
    ).toHaveAttribute("aria-current", "step");
    expect(screen.getByText("Current status")).toBeInTheDocument();
    expect(screen.queryByText("PRIVATE CUSTOMER")).toBeNull();
    expect(screen.queryByText("PRIVATE-SKU")).toBeNull();
    expect(screen.queryByText(trackedOrder.internalId)).toBeNull();
  });

  it("copies the Tracking ID and reports clipboard failure without clearing the result", async () => {
    const user = userEvent.setup();
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });
    renderPage();
    await enterLookup(user);
    await user.click(screen.getByRole("button", { name: "Track Order" }));
    const copy = await screen.findByRole("button", {
      name: "Copy Tracking ID",
    });
    await user.click(copy);
    expect(clipboard.writeText).toHaveBeenCalledWith(trackedOrder.trackingId);
    expect(screen.getByText("Tracking ID copied.")).toBeInTheDocument();

    clipboard.writeText.mockRejectedValueOnce(new Error("blocked"));
    await user.click(copy);
    expect(screen.getByText(/Copy failed/i)).toBeInTheDocument();
    expect(screen.getByText(trackedOrder.trackingId)).toBeInTheDocument();
  });

  it("uses the terminal Cancelled timeline and Track another clears/focuses the form", async () => {
    const user = userEvent.setup();
    storefrontApi.trackOrder.mockResolvedValue({
      order: {
        ...trackedOrder,
        status: "denied",
        statusLabel: "Cancelled",
        timeline: [
          trackedOrder.timeline[0],
          {
            step: "denied",
            label: "Cancelled",
            state: "complete",
            occurredAt: "2026-08-30T11:00:00.000Z",
          },
        ],
      },
    });
    renderPage();
    await enterLookup(user);
    await user.click(screen.getByRole("button", { name: "Track Order" }));
    expect(
      await screen.findByRole("heading", { name: "Cancelled" })
    ).toBeInTheDocument();
    expect(screen.queryByText("Delivered")).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Track another Order" })
    );
    const tracking = screen.getByLabelText("Tracking ID");
    expect(tracking).toHaveValue("");
    expect(screen.getByLabelText("Phone number")).toHaveValue("");
    await waitFor(() => expect(tracking).toHaveFocus());
  });

  it("uses the terminal Cancelled timeline for the new cancelled status", async () => {
    // Distinct from the legacy denied case above: this is a genuinely
    // cancelled Order (server value "cancelled"), which must read exactly
    // the same to the customer -- one word, terminal, no further steps.
    const user = userEvent.setup();
    storefrontApi.trackOrder.mockResolvedValue({
      order: {
        ...trackedOrder,
        status: "cancelled",
        statusLabel: "Cancelled",
        timeline: [
          trackedOrder.timeline[0],
          {
            step: "cancelled",
            label: "Cancelled",
            state: "complete",
            occurredAt: "2026-08-30T11:00:00.000Z",
          },
        ],
      },
    });
    renderPage();
    await enterLookup(user);
    await user.click(screen.getByRole("button", { name: "Track Order" }));
    expect(
      await screen.findByRole("heading", { name: "Cancelled" })
    ).toBeInTheDocument();
    expect(screen.queryByText("Delivered")).toBeNull();
    expect(screen.queryByText("Out for delivery")).toBeNull();
  });
});
