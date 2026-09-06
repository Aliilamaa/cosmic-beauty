import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminOrderDetailPage from "../pages/AdminOrderDetailPage.jsx";
import AdminOrdersPage from "../pages/AdminOrdersPage.jsx";
import StorefrontOrderConfirmationPage from "../pages/StorefrontOrderConfirmationPage.jsx";
import { CartProvider } from "../context/CartContext.jsx";
import { AuthContext } from "../hooks/useAuth.js";
import * as ordersApi from "../services/adminOrdersApi.js";
import * as storefrontApi from "../services/storefrontApi.js";
import {
  deliveryAreaLabel,
  inventoryStatusLabel,
  orderStatusLabel,
  paymentStatusLabel,
} from "../utils/orderLabels.js";
import { saveConfirmation } from "../utils/orderSession.js";

vi.mock("../services/adminOrdersApi.js");
vi.mock("../services/storefrontApi.js");

const order = {
  id: "11111111-1111-4111-8111-111111111111",
  trackingId: "CB-0123456789ABCDEFGHJK",
  status: "out_for_delivery",
  paymentMethod: "cash_on_delivery",
  paymentStatus: "pending",
  inventoryStatus: "deducted",
  customer: {
    fullName: "Maya Rose",
    email: "maya@example.com",
    phone: "+96170123456",
    address: "12 Cedar Street",
    area: "Beirut",
    notes: "",
  },
  deliveryArea: "beirut",
  deliveryFeeCents: 500,
  subtotalCents: 2500,
  totalCents: 3000,
  placedAt: "2026-08-30T10:00:00.000Z",
  updatedAt: "2026-08-30T10:00:00.000Z",
  version: 3,
};

const detail = {
  order,
  items: [
    {
      id: "item-1",
      product_name_snapshot: "Moon Serum",
      selected_options_snapshot: [{ optionName: "Size", value: "100 ml" }],
      quantity: 1,
      unit_price_cents: 2500,
      line_total_cents: 2500,
    },
  ],
  components: [
    {
      id: "component-1",
      order_item_id: "item-1",
      product_name_snapshot: "Gift Pouch",
      total_quantity: 2,
    },
  ],
  history: [
    {
      id: "history-1",
      event_type: "order_status",
      from_value: "confirmed",
      to_value: "out_for_delivery",
      occurred_at: "2026-08-30T10:00:00.000Z",
    },
  ],
};

function renderDetail(role = "admin", override = detail) {
  ordersApi.getOrder.mockResolvedValue(override);
  return render(
    <AuthContext.Provider value={{ user: { role }, loading: false }}>
      <MemoryRouter initialEntries={[`/admin/orders/${order.id}`]}>
        <Routes>
          <Route path="/admin/orders/:id" element={<AdminOrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

describe("Orders Gate 3 — labels and badges", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ordersApi.listOrders.mockResolvedValue({
      orders: [order],
      pagination: { page: 1, limit: 25, total: 1 },
    });
    ordersApi.updateOrderStatus.mockResolvedValue({ order });
    ordersApi.updateOrderPayment.mockResolvedValue({ order });
  });

  it("maps every Order and payment value to human-readable text", () => {
    expect(orderStatusLabel("out_for_delivery")).toBe("Out for delivery");
    expect(orderStatusLabel("placed")).toBe("Placed");
    expect(orderStatusLabel("denied")).toBe("Denied");
    expect(orderStatusLabel("cancelled")).toBe("Cancelled");
    expect(paymentStatusLabel("pending")).toBe("Pending");
    expect(paymentStatusLabel("paid")).toBe("Paid");
    expect(deliveryAreaLabel("outside_beirut")).toBe("Outside Beirut");
    expect(inventoryStatusLabel("deducted")).toBe("Stock deducted");
    expect(inventoryStatusLabel("consumed")).toBe("Stock finalized");
    expect(inventoryStatusLabel("restocked")).toBe("Stock returned");
  });

  it("renders list badges as readable text with no underscore labels", async () => {
    render(
      <MemoryRouter>
        <AdminOrdersPage />
      </MemoryRouter>
    );
    const table = await screen.findByRole("table");
    expect(within(table).getByText("Out for delivery")).toBeInTheDocument();
    expect(within(table).getByText("Pending")).toBeInTheDocument();
    expect(within(table).getByText("Cash on Delivery")).toBeInTheDocument();
    expect(table.textContent).not.toMatch(/out_for_delivery|cash_on_delivery/);
  });

  it("shows a result count and keeps the table horizontally scrollable", async () => {
    render(
      <MemoryRouter>
        <AdminOrdersPage />
      </MemoryRouter>
    );
    expect(await screen.findByText(/Showing 1–1 of 1 Order\./)).toBeVisible();
    const table = screen.getByRole("table");
    expect(table).toHaveClass("admin-orders-table");
    expect(table.closest(".table-wrap")).not.toBeNull();
  });

  it("announces the result count in a polite live region", async () => {
    render(
      <MemoryRouter>
        <AdminOrdersPage />
      </MemoryRouter>
    );
    const live = await screen.findByRole("status");
    expect(live).toHaveAttribute("aria-live", "polite");
    await waitFor(() => expect(live).toHaveTextContent(/Showing 1–1 of 1/));
  });
});

describe("Orders Gate 3 — Order detail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ordersApi.updateOrderStatus.mockResolvedValue({ order });
    ordersApi.updateOrderPayment.mockResolvedValue({ order });
  });

  it("presents inventory status in plain language without internals", async () => {
    renderDetail("admin");
    expect(await screen.findByText("Stock deducted")).toBeInTheDocument();
    expect(screen.queryByText("deducted")).toBeNull();
    expect(screen.queryByText(/allocation/i)).toBeNull();
    expect(document.body.textContent).not.toMatch(
      /restocked|placement_history/
    );
  });

  it("renders operational sections, delivery fee, and Custom Set components", async () => {
    renderDetail("admin");
    for (const heading of ["Order", "Customer", "Delivery", "Items", "History"])
      expect(
        await screen.findByRole("heading", { name: heading })
      ).toBeInTheDocument();
    expect(screen.getByText("Inside Beirut")).toBeInTheDocument();
    expect(screen.getByText(/Includes:/)).toHaveTextContent("Gift Pouch × 2");
    expect(
      screen.getAllByRole("columnheader").map((cell) => cell.textContent)
    ).toEqual(["Item", "Quantity", "Unit price", "Total"]);
    for (const cell of screen.getAllByRole("columnheader"))
      expect(cell).toHaveAttribute("scope", "col");
  });

  it("gives Admin the single primary transition, with no Cancel outside Confirmed", async () => {
    // Fixture Order is out_for_delivery: Cancel Order is retired here (it is
    // reachable only from confirmed), so the only action is Mark Delivered.
    renderDetail("admin");
    expect(
      await screen.findByRole("button", { name: "Mark Delivered" })
    ).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Cancel Order" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Deny" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Refund/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Whish/i })).toBeNull();
  });

  it("offers Cancel Order from Confirmed, to both Admin and Staff", async () => {
    for (const role of ["admin", "staff"]) {
      const view = renderDetail(role, {
        ...detail,
        order: { ...order, status: "confirmed" },
      });
      const cancel = await screen.findByRole("button", {
        name: "Cancel Order",
      });
      expect(cancel).toHaveClass("danger");
      expect(
        screen.getByRole("button", { name: /Out for delivery/i })
      ).toBeEnabled();
      expect(screen.queryByRole("button", { name: "Deny" })).toBeNull();
      view.unmount();
    }
  });

  it("gives Staff fulfilment but never Mark Paid or Refund", async () => {
    // Fixture Order is out_for_delivery: Staff should see the same single
    // fulfilment transition Admin gets, and nothing money-related.
    renderDetail("staff");
    expect(
      await screen.findByRole("button", { name: "Mark Delivered" })
    ).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Mark Paid" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Refund/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "Deny" })).toBeNull();
    expect(screen.queryByText(/Read-only access/i)).toBeNull();
  });

  it("tells Staff plainly when a terminal Order has nothing left to do", async () => {
    // Delivered, unpaid: Staff has no fulfilment step and no money action.
    renderDetail("staff", {
      ...detail,
      order: { ...order, status: "delivered" },
    });
    expect(
      await screen.findByText(/No further action is available/i)
    ).toBeInTheDocument();
    for (const name of ["Deny", "Cancel Order", "Mark Delivered", "Mark Paid", "Confirm"])
      expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("offers Mark Paid only for delivered Cash on Delivery Orders", async () => {
    renderDetail("admin", {
      ...detail,
      order: { ...order, status: "delivered" },
    });
    expect(
      await screen.findByRole("button", { name: "Mark Paid" })
    ).toHaveClass("secondary");
    expect(screen.queryByRole("button", { name: /Mark Delivered/ })).toBeNull();
  });
});

/* Refunds. The control moves real money, so what it must never do matters as
   much as what it does: never appear for Staff, never appear for Whish, never
   offer an amount, and never reach the endpoint as a status edit. */
describe("Orders Gate 3 — COD Refund action", () => {
  const paidOrder = (overrides = {}) => ({
    ...detail,
    order: {
      ...order,
      status: "delivered",
      paymentStatus: "paid",
      ...overrides,
    },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    ordersApi.updateOrderStatus.mockResolvedValue({ order });
    ordersApi.updateOrderPayment.mockResolvedValue({ order });
    ordersApi.refundOrder.mockResolvedValue({ order });
  });

  it("offers Refund only where the payment can actually be reversed", async () => {
    // Every state the server would accept.
    for (const status of ["delivered", "denied"]) {
      const view = renderDetail("admin", paidOrder({ status }));
      expect(
        await screen.findByRole("button", { name: "Refund" })
      ).toHaveClass("secondary");
      view.unmount();
    }

    // Every state it would refuse, including the two that matter most: an
    // unpaid Order has nothing to reverse, and Whish has no provider to
    // reverse it through.
    const refused = [
      { paymentStatus: "pending" },
      { paymentStatus: "refunded" },
      { paymentMethod: "whish" },
      { status: "out_for_delivery" },
      { status: "confirmed" },
    ];
    for (const overrides of refused) {
      const view = renderDetail("admin", paidOrder(overrides));
      await screen.findByRole("heading", { name: "Order" });
      expect(
        screen.queryByRole("button", { name: /Refund/i }),
        `${JSON.stringify(overrides)} must not offer a Refund`
      ).toBeNull();
      view.unmount();
    }
  });

  it("never offers Refund to Staff", async () => {
    renderDetail("staff", paidOrder());
    expect(
      await screen.findByText(/No further action is available/i)
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Refund/i })).toBeNull();
  });

  it("confirms a full refund, states the amount, and offers no amount input", async () => {
    const user = userEvent.setup();
    renderDetail("admin", paidOrder());
    await user.click(await screen.findByRole("button", { name: "Refund" }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/refunds the full USD 30\.00 payment/i);
    expect(dialog).toHaveTextContent(order.trackingId);
    expect(dialog).toHaveTextContent(/cannot be undone/i);
    // Nothing about the money is the Admin's to choose.
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(within(dialog).queryByRole("spinbutton")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Refund Order" })).toHaveClass(
      "danger"
    );

    // Cancelling must leave the payment exactly as it was.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(ordersApi.refundOrder).not.toHaveBeenCalled();
  });

  it("refunds through its own endpoint with the version alone, then reloads", async () => {
    const user = userEvent.setup();
    const refunded = {
      ...detail,
      order: {
        ...order,
        status: "refunded",
        paymentStatus: "refunded",
        version: 4,
      },
    };
    ordersApi.getOrder
      .mockResolvedValueOnce(paidOrder())
      .mockResolvedValue(refunded);
    render(
      <AuthContext.Provider value={{ user: { role: "admin" }, loading: false }}>
        <MemoryRouter initialEntries={[`/admin/orders/${order.id}`]}>
          <Routes>
            <Route
              path="/admin/orders/:id"
              element={<AdminOrderDetailPage />}
            />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    );

    await user.click(await screen.findByRole("button", { name: "Refund" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Refund Order",
      })
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Its own endpoint, carrying the version and nothing else -- a refund is
    // never expressible as a payment or status edit.
    expect(ordersApi.refundOrder).toHaveBeenCalledWith(order.id, {
      expectedVersion: 3,
    });
    expect(ordersApi.updateOrderStatus).not.toHaveBeenCalled();
    expect(ordersApi.updateOrderPayment).not.toHaveBeenCalled();

    // The refunded state is read back from the server, never assumed.
    expect(ordersApi.getOrder).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Order refunded."
    );
    expect(screen.getAllByText("Refunded").length).toBeGreaterThan(0);
    // And the action is gone, because the Order can only be refunded once.
    expect(screen.queryByRole("button", { name: "Refund" })).toBeNull();
  });

  it("surfaces a refused refund as an accessible alert", async () => {
    const user = userEvent.setup();
    ordersApi.refundOrder.mockRejectedValue(
      Object.assign(new Error("This Order was already refunded."), {
        code: "ORDER_ALREADY_REFUNDED",
        status: 409,
      })
    );
    renderDetail("admin", paidOrder());
    await user.click(await screen.findByRole("button", { name: "Refund" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Refund Order",
      })
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("This Order was already refunded.");
    // Focus moves inside requestAnimationFrame, matching the Deny alert below.
    await waitFor(() => expect(alert).toHaveFocus(), { timeout: 3000 });
  });
});

describe("Orders Gate 3 — Cancel Order dialog pending behavior", () => {
  const confirmedOrder = { ...detail, order: { ...order, status: "confirmed" } };

  beforeEach(() => {
    vi.clearAllMocks();
    ordersApi.updateOrderPayment.mockResolvedValue({ order });
  });

  it("keeps the dialog open and disables controls while Cancel is in flight", async () => {
    const user = userEvent.setup();
    let release;
    ordersApi.updateOrderStatus.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve({ order })))
    );
    renderDetail("admin", confirmedOrder);
    await user.click(
      await screen.findByRole("button", { name: "Cancel Order" })
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/returns its stock to inventory/i);
    await user.click(
      within(dialog).getByRole("button", { name: "Cancel Order" })
    );

    await waitFor(() =>
      expect(screen.getByRole("dialog")).toHaveAttribute("aria-busy", "true")
    );
    const pendingDialog = screen.getByRole("dialog");
    expect(
      within(pendingDialog).getByRole("button", { name: "Cancelling…" })
    ).toBeDisabled();
    expect(
      within(pendingDialog).getByRole("button", { name: "Cancel" })
    ).toBeDisabled();
    expect(ordersApi.updateOrderStatus).toHaveBeenCalledTimes(1);

    release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(ordersApi.updateOrderStatus).toHaveBeenCalledWith(order.id, {
      expectedVersion: 3,
      status: "cancelled",
    });
  });

  it("surfaces a Cancel failure as an accessible alert and closes the dialog", async () => {
    const user = userEvent.setup();
    const failure = Object.assign(new Error("The Order changed."), {
      code: "ORDER_CONFLICT",
    });
    ordersApi.updateOrderStatus.mockRejectedValue(failure);
    renderDetail("admin", confirmedOrder);
    await user.click(
      await screen.findByRole("button", { name: "Cancel Order" })
    );
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Cancel Order",
      })
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/This Order changed/i);
    await waitFor(() => expect(alert).toHaveFocus(), { timeout: 3000 });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Orders Gate 3 — confirmation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    storefrontApi.getLanding.mockResolvedValue({
      categories: [],
      brands: [],
      storeDetails: {},
    });
    saveConfirmation({
      trackingId: order.trackingId,
      status: "placed",
      paymentMethod: "cash_on_delivery",
      paymentStatus: "pending",
      placedAt: order.placedAt,
      deliveryArea: "outside_beirut",
      deliveryFeeCents: 500,
      subtotalCents: 2500,
      totalCents: 3000,
      items: [
        {
          name: "Moon Serum",
          selections: [{ optionName: "Size", value: "100 ml" }],
          unitPriceCents: 2500,
          quantity: 1,
          lineTotalCents: 2500,
        },
      ],
    });
  });

  it("renders the delivery area, readable statuses, and a labelled copy control", async () => {
    render(
      <CartProvider>
        <MemoryRouter>
          <StorefrontOrderConfirmationPage />
        </MemoryRouter>
      </CartProvider>
    );
    expect(await screen.findByText(order.trackingId)).toBeInTheDocument();
    expect(screen.getByText("Outside Beirut")).toBeInTheDocument();
    expect(screen.getAllByText("Placed").length).toBeGreaterThan(0);
    expect(screen.getByText(/Cash on Delivery · Pending/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Copy tracking ID" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /Continue Shopping/i })
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(
      /cash_on_delivery|outside_beirut/
    );
  });
});
