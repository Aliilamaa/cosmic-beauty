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
import { saveConfirmation } from "../utils/orderSession.js";

vi.mock("../services/adminOrdersApi.js");
vi.mock("../services/storefrontApi.js");

const order = {
  id: "11111111-1111-4111-8111-111111111111",
  trackingId: "CB-0123456789ABCDEFGHJK",
  status: "placed",
  paymentMethod: "cash_on_delivery",
  paymentStatus: "pending",
  inventoryStatus: "deducted",
  customer: {
    fullName: "Maya Rose",
    email: "maya@example.com",
    phone: "+96170123456",
    address: "12 Cedar Street",
    area: "Beirut",
    notes: "Call on arrival",
  },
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
      total_quantity: 1,
    },
  ],
  history: [
    {
      id: "history-1",
      event_type: "order_status",
      from_value: null,
      to_value: "placed",
      occurred_at: "2026-08-30T10:00:00.000Z",
    },
  ],
};

function renderDetail(role = "admin", override = null) {
  if (override) ordersApi.getOrder.mockResolvedValue(override);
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

describe("Orders list and detail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ordersApi.listOrders.mockResolvedValue({
      orders: [order],
      pagination: { page: 1, limit: 25, total: 26 },
    });
    ordersApi.getOrder.mockResolvedValue(detail);
    ordersApi.updateOrderStatus.mockResolvedValue({ order });
    ordersApi.updateOrderPayment.mockResolvedValue({ order });
  });

  it("loads Orders, applies backend filters, paginates, and links to detail", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <AdminOrdersPage />
      </MemoryRouter>
    );

    expect(screen.getByText(/Loading Orders/i)).toBeInTheDocument();
    expect(await screen.findByText(order.trackingId)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: order.trackingId })
    ).toHaveAttribute("href", `/admin/orders/${order.id}`);
    await user.type(screen.getByLabelText("Search"), "Maya");
    await user.selectOptions(screen.getByLabelText("Order status"), "placed");
    await user.selectOptions(
      screen.getByLabelText("Payment status"),
      "pending"
    );
    await waitFor(() =>
      expect(ordersApi.listOrders).toHaveBeenLastCalledWith({
        q: "Maya",
        status: "placed",
        paymentStatus: "pending",
        page: 1,
        limit: 10,
      })
    );
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(ordersApi.listOrders).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2 })
      )
    );
  });

  it("shows list error/retry and empty states", async () => {
    const user = userEvent.setup();
    ordersApi.listOrders
      .mockRejectedValueOnce(new Error("Orders unavailable"))
      .mockResolvedValueOnce({ orders: [], pagination: { total: 0 } });
    render(
      <MemoryRouter>
        <AdminOrdersPage />
      </MemoryRouter>
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Orders unavailable"
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No matching Orders.")).toBeInTheDocument();
  });

  it("renders immutable snapshots and Custom Set components, and lets Staff fulfil but not touch money", async () => {
    // Staff now drive fulfilment (Confirm/Cancel/dispatch/delivery); only
    // Mark Paid and Refund stay Admin-only. The fixture Order is `placed`,
    // where Staff should see both Confirm and Cancel and nothing
    // money-related -- Cancel is reachable from Placed as well as Confirmed.
    renderDetail("staff");
    expect(await screen.findByText("Moon Serum")).toBeInTheDocument();
    expect(screen.getByText("Size: 100 ml")).toBeInTheDocument();
    expect(screen.getByText(/Gift Pouch/)).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "History" })
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Confirm" })
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Cancel Order" })
    ).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Mark Paid" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Refund/i })).toBeNull();
    expect(screen.queryByText(/Read-only access/i)).toBeNull();
  });

  it("submits Admin transitions with expectedVersion", async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByText("Moon Serum");
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(ordersApi.updateOrderStatus).toHaveBeenCalledWith(order.id, {
        expectedVersion: 3,
        status: "confirmed",
      })
    );
  });

  it("offers Cancel Order once confirmed, and submits an optional trimmed reason", async () => {
    const user = userEvent.setup();
    renderDetail("admin", {
      ...detail,
      order: { ...order, status: "confirmed" },
    });
    await screen.findByText("Moon Serum");
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Cancel Order" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(
      "Cancelling returns its stock to inventory."
    );
    await user.type(
      within(dialog).getByLabelText("Reason (optional)"),
      "  Customer changed their mind  "
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Cancel Order" })
    );
    await waitFor(() =>
      expect(ordersApi.updateOrderStatus).toHaveBeenCalledWith(order.id, {
        expectedVersion: 3,
        status: "cancelled",
        reason: "Customer changed their mind",
      })
    );
  });

  it("cancels with a blank reason as null, and the mutation still succeeds", async () => {
    const user = userEvent.setup();
    renderDetail("admin", {
      ...detail,
      order: { ...order, status: "confirmed" },
    });
    await user.click(
      await screen.findByRole("button", { name: "Cancel Order" })
    );
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Cancel Order" })
    );
    await waitFor(() =>
      expect(ordersApi.updateOrderStatus).toHaveBeenCalledWith(order.id, {
        expectedVersion: 3,
        status: "cancelled",
      })
    );
  });

  it("marks eligible delivered COD paid with the current version", async () => {
    const user = userEvent.setup();
    ordersApi.getOrder.mockResolvedValue({
      ...detail,
      order: { ...order, status: "delivered" },
    });
    renderDetail();
    await user.click(await screen.findByRole("button", { name: "Mark Paid" }));
    await waitFor(() =>
      expect(ordersApi.updateOrderPayment).toHaveBeenCalledWith(order.id, {
        expectedVersion: 3,
        status: "paid",
      })
    );
  });

  it("refreshes stale detail without retrying the mutation", async () => {
    const user = userEvent.setup();
    ordersApi.getOrder.mockResolvedValue({
      ...detail,
      order: { ...order, status: "confirmed", version: 4 },
    });
    ordersApi.updateOrderStatus.mockRejectedValueOnce(
      Object.assign(new Error("conflict"), {
        code: "ORDER_CONFLICT",
        status: 409,
      })
    );
    renderDetail();
    await user.click(
      await screen.findByRole("button", { name: /Out for delivery/i })
    );
    expect(
      await screen.findByText(/changed.*review its current state/i)
    ).toBeInTheDocument();
    expect(ordersApi.updateOrderStatus).toHaveBeenCalledTimes(1);
    expect(ordersApi.getOrder).toHaveBeenCalledTimes(2);
  });
});

describe("Order confirmation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    storefrontApi.getLanding.mockResolvedValue({
      categories: [],
      brands: [],
      storeDetails: {},
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  function renderConfirmation() {
    return render(
      <CartProvider>
        <MemoryRouter initialEntries={["/order-confirmation"]}>
          <Routes>
            <Route
              path="/order-confirmation"
              element={<StorefrontOrderConfirmationPage />}
            />
            <Route path="/shop" element={<p>Shop fallback</p>} />
            <Route path="/checkout" element={<p>Checkout fallback</p>} />
          </Routes>
        </MemoryRouter>
      </CartProvider>
    );
  }

  it("persists and renders only sanitized customer confirmation data across reload", async () => {
    saveConfirmation({
      ...order,
      internalId: order.id,
      items: [
        {
          name: "Moon Serum",
          sku: "PRIVATE-SKU",
          selections: [{ optionName: "Size", value: "100 ml" }],
          quantity: 1,
          unitPriceCents: 2500,
          lineTotalCents: 2500,
        },
      ],
    });
    const first = renderConfirmation();
    expect(await screen.findByText(order.trackingId)).toBeInTheDocument();
    expect(screen.getByText("Moon Serum")).toBeInTheDocument();
    expect(screen.queryByText("PRIVATE-SKU")).toBeNull();
    expect(screen.queryByText(order.id)).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Copy tracking ID" })
    );
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      order.trackingId
    );
    expect(screen.getByRole("status")).toHaveTextContent("Tracking ID copied.");
    first.unmount();
    renderConfirmation();
    expect(await screen.findByText(order.trackingId)).toBeInTheDocument();
  });

  it("redirects missing confirmation to Shop when the Cart is empty", async () => {
    renderConfirmation();
    expect(await screen.findByText("Shop fallback")).toBeInTheDocument();
  });
});
