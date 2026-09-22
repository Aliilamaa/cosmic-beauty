import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { AuthContext } from "../hooks/useAuth.js";
import { ToastContext } from "../hooks/useToast.js";
import { CartProvider } from "../context/CartContext.jsx";
import AdminOrderDetailPage from "../pages/AdminOrderDetailPage.jsx";
import AdminOrdersPage from "../pages/AdminOrdersPage.jsx";
import AdminUsersPage from "../pages/AdminUsersPage.jsx";
import StorefrontCartPage from "../pages/StorefrontCartPage.jsx";
import { AdminCategoryPicker } from "../components/CatalogFilters.jsx";
import * as orders from "../services/adminOrdersApi.js";
import * as users from "../services/adminUsersApi.js";
import * as storefront from "../services/storefrontApi.js";

vi.mock("../services/adminOrdersApi.js");
vi.mock("../services/adminUsersApi.js");
vi.mock("../services/storefrontApi.js");
const showToast = vi.fn();
const person = {
  id: "staff",
  name: "Test Staff",
  username: "test.staff",
  email: "staff@example.test",
  role: "staff",
  isActive: true,
  passwordSetAt: "2026-09-01",
  createdAt: "2026-09-01",
};
const order = {
  id: "order",
  trackingId: "CB-TEST",
  status: "placed",
  paymentMethod: "cash_on_delivery",
  paymentStatus: "pending",
  inventoryStatus: "deducted",
  customer: { fullName: "Test Buyer" },
  totalCents: 1000,
  subtotalCents: 1000,
  deliveryFeeCents: 0,
  placedAt: "2026-09-01",
  version: 1,
};
function mount(component, path = "/") {
  return render(
    <AuthContext.Provider value={{ user: { id: "actor", role: "admin" } }}>
      <ToastContext.Provider value={{ showToast }}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="*" element={component} />
            <Route
              path="/admin/orders/:id"
              element={<AdminOrderDetailPage />}
            />
          </Routes>
        </MemoryRouter>
      </ToastContext.Provider>
    </AuthContext.Provider>
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  users.getUsers.mockResolvedValue({ users: [person] });
  orders.getOrder.mockResolvedValue({ order, items: [], history: [] });
  orders.listOrders.mockResolvedValue({
    orders: [],
    pagination: { page: 1, limit: 25, total: 0 },
  });
});

it("labels returned-stock history as internal inventory", async () => {
  orders.getOrder.mockResolvedValue({
    order,
    history: [
      {
        id: "event",
        event_type: "inventory_status",
        from_value: "deducted",
        to_value: "restocked",
        occurred_at: "2026-09-01",
      },
    ],
  });
  mount(null, "/admin/orders/order");
  const label = await screen.findByText("Inventory (internal)");
  expect(label.parentElement).toHaveTextContent(
    "Stock deducted → Stock returned"
  );
});

it.each([
  ["confirmed", "pending", "Mark Out for delivery", "updateOrderStatus"],
  ["out_for_delivery", "pending", "Mark Delivered", "updateOrderStatus"],
  ["out_for_delivery", "pending", "Delivery Failed", "updateOrderStatus"],
  [
    "delivery_failed",
    "pending",
    "Confirm Returned Stock",
    "confirmReturnedStock",
  ],
  ["delivered", "pending", "Mark Paid", "updateOrderPayment"],
  ["placed", "pending", "Cancel Order", "updateOrderStatus"],
  ["delivered", "paid", "Refund", "refundOrder"],
])(
  "confirms %s / %s action %s and blocks repeated submission",
  async (status, paymentStatus, label, api) => {
    const user = userEvent.setup();
    orders.getOrder.mockResolvedValue({
      order: { ...order, status, paymentStatus },
    });
    let finish;
    orders[api].mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    mount(null, "/admin/orders/order");
    await user.click(
      await screen.findByRole("button", { name: label, exact: true })
    );
    const dialog = screen.getByRole("dialog");
    expect(orders[api]).not.toHaveBeenCalled();
    const confirm = within(dialog)
      .getAllByRole("button")
      .find(
        (button) =>
          !["Cancel", "Close"].includes(button.textContent) &&
          button.getAttribute("aria-label") !== "Close"
      );
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(orders[api]).toHaveBeenCalledTimes(1);
    expect(confirm).toBeDisabled();
    finish({});
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }
);

it("keeps normal Confirm immediate", async () => {
  mount(null, "/admin/orders/order");
  await userEvent.click(
    await screen.findByRole("button", { name: "Confirm", exact: true })
  );
  expect(orders.updateOrderStatus).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("removes Refunded only from fulfilment choices", async () => {
  mount(<AdminOrdersPage />);
  const filter = screen.getByRole("combobox", { name: "Order status" });
  expect(within(filter).queryByRole("option", { name: "Refunded" })).toBeNull();
  expect(
    within(screen.getByRole("combobox", { name: "Payment status" })).getByRole(
      "option",
      { name: "Refunded" }
    )
  ).toBeInTheDocument();
  await waitFor(() => expect(orders.listOrders).toHaveBeenCalled());
});

async function openMenu() {
  await userEvent.click(
    await screen.findByRole("button", { name: "Actions for Test Staff" })
  );
  return screen.getByRole("menu");
}
it("confirms deactivation and guards pending reactivation", async () => {
  mount(<AdminUsersPage />);
  await openMenu();
  await userEvent.click(screen.getByRole("menuitem", { name: "Deactivate" }));
  expect(users.deactivateUser).not.toHaveBeenCalled();
  let finish;
  users.deactivateUser.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const confirm = within(screen.getByRole("dialog")).getByRole("button", {
    name: "Deactivate",
  });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(users.deactivateUser).toHaveBeenCalledTimes(1);
  users.getUsers.mockResolvedValue({ users: [{ ...person, isActive: false }] });
  finish({ message: "Deactivated." });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await openMenu();
  users.reactivateUser.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  await userEvent.click(screen.getByRole("menuitem", { name: "Reactivate" }));
  await openMenu();
  expect(
    screen.getByRole("menuitem", { name: "Reactivating…" })
  ).toBeDisabled();
  expect(users.reactivateUser).toHaveBeenCalledTimes(1);
  finish({});
});

it("moves and restores menu focus with keyboard navigation", async () => {
  mount(<AdminUsersPage />);
  await openMenu();
  expect(screen.getByRole("menuitem", { name: "Edit" })).toHaveFocus();
  await userEvent.keyboard("{End}");
  expect(screen.getByRole("menuitem", { name: "Deactivate" })).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "Edit" })).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  expect(
    screen.getByRole("menuitem", { name: "Send reset email" })
  ).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  expect(
    screen.getByRole("button", { name: "Actions for Test Staff" })
  ).toHaveFocus();
});

async function createForm() {
  await userEvent.click(screen.getByRole("button", { name: "Create Staff" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Name"), {
    target: { value: "Test Person" },
  });
  fireEvent.change(dialog.getByLabelText("Email"), {
    target: { value: "test@example.test" },
  });
  fireEvent.change(dialog.getByLabelText("Username"), {
    target: { value: "test.person" },
  });
  return dialog;
}
it.each([
  ["EMAIL_CONFLICT", "email"],
  ["EMAIL_UNAVAILABLE", "general"],
  ["VALIDATION_ERROR", "general"],
])(
  "keeps %s errors inside the create modal without blaming Username",
  async (code, field) => {
    mount(<AdminUsersPage />);
    const dialog = await createForm();
    users.createUser.mockRejectedValue(
      Object.assign(new Error("Request needs correction"), { code })
    );
    await userEvent.click(dialog.getByRole("button", { name: "Create Staff" }));
    expect(await dialog.findByText("Request needs correction")).toBeVisible();
    expect(dialog.getByLabelText("Username")).not.toHaveAttribute(
      "aria-invalid",
      "true"
    );
    if (field === "email")
      expect(dialog.getByRole("textbox", { name: /^Email/ })).toHaveAttribute(
        "aria-invalid",
        "true"
      );
  }
);

it("validates Name and Email at their own fields", async () => {
  mount(<AdminUsersPage />);
  const dialog = await createForm();
  fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "" } });
  fireEvent.change(dialog.getByLabelText("Email"), {
    target: { value: "invalid" },
  });
  await userEvent.click(dialog.getByRole("button", { name: "Create Staff" }));
  expect(dialog.getByRole("textbox", { name: /^Name/ })).toHaveAttribute(
    "aria-invalid",
    "true"
  );
  expect(dialog.getByRole("textbox", { name: /^Email/ })).toHaveAttribute(
    "aria-invalid",
    "true"
  );
  expect(users.createUser).not.toHaveBeenCalled();
});

it("names setup email correctly and warns after a failed mutation refresh", async () => {
  users.getUsers.mockResolvedValueOnce({
    users: [
      {
        ...person,
        passwordSetAt: null,
        latestPasswordEmail: {
          purpose: "setup",
          status: "queued",
          updatedAt: "2026-09-01",
        },
      },
    ],
  });
  mount(<AdminUsersPage />);
  expect(await screen.findByText("Setup email: Queued")).toBeVisible();
  await openMenu();
  users.getUsers.mockRejectedValue(new Error("Refresh unavailable"));
  users.sendResetEmail.mockResolvedValue({ message: "Setup email queued." });
  await userEvent.click(
    screen.getByRole("menuitem", { name: "Resend setup email" })
  );
  await waitFor(() =>
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "warning",
        message: expect.stringContaining("latest data couldn't be loaded"),
      })
    )
  );
});

it("warns when creating succeeds but the list refresh fails", async () => {
  mount(<AdminUsersPage />);
  const dialog = await createForm();
  users.createUser.mockResolvedValue({ message: "Account created." });
  users.getUsers.mockRejectedValue(new Error("Refresh unavailable"));
  await userEvent.click(dialog.getByRole("button", { name: "Create Staff" }));
  await waitFor(() =>
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ tone: "warning" })
    )
  );
});

it("preserves blank quantity edits, commits valid edits, and removes explicitly", async () => {
  localStorage.setItem(
    "cosmicBeauty.guestCart.v1",
    JSON.stringify([{ slug: "serum", quantity: 2, selections: [] }])
  );
  storefront.validateCart.mockImplementation(async (items) => ({
    allPurchasable: true,
    subtotalCents: 1000,
    items: items.map((reference, index) => ({
      reference,
      index,
      status: "valid",
      product: { name: "Serum" },
      effectiveQuantity: reference.quantity,
      canIncrement: true,
      unitPriceCents: 500,
      lineTotalCents: reference.quantity * 500,
    })),
  }));
  mount(
    <CartProvider>
      <StorefrontCartPage />
    </CartProvider>
  );
  const input = await screen.findByRole("textbox", {
    name: "Quantity for Serum",
  });
  await userEvent.clear(input);
  expect(input).toHaveValue("");
  expect(screen.getByRole("heading", { name: "Serum" })).toBeVisible();
  await userEvent.tab();
  expect(input).toHaveValue("2");
  await userEvent.clear(input);
  await userEvent.type(input, "3{Enter}");
  await waitFor(() =>
    expect(storefront.validateCart).toHaveBeenLastCalledWith(
      expect.arrayContaining([expect.objectContaining({ quantity: 3 })])
    )
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Remove Serum from cart", exact: true })
  );
  expect(screen.getByText("Your cart is empty")).toBeVisible();
});

it.each([320, 375, 768, 1440])(
  "bounds the category picker above and below at %ipx (mocked geometry)",
  async (width) => {
    const previousWidth = window.innerWidth;
    window.innerWidth = width;
    try {
      mount(
        <AdminCategoryPicker
          categoryId=""
          onCategory={vi.fn()}
          categories={[]}
        />
      );
      const trigger = screen.getByRole("button", {
        name: "Category All categories",
      });
      vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
        top: window.innerHeight - 70,
        bottom: window.innerHeight - 30,
        left: 10,
        width: width - 20,
      });
      await userEvent.click(trigger);
      const panel = screen.getByText("All categories", {
        selector: ".catalog-category-all",
      }).parentElement;
      expect(panel.style.transform).toBe("translateY(-100%)");
      expect(parseFloat(panel.style.maxHeight)).toBeLessThanOrEqual(
        window.innerHeight - 82
      );
      trigger.getBoundingClientRect.mockReturnValue({
        top: 20,
        bottom: 60,
        left: 10,
        width: width - 20,
      });
      fireEvent.resize(window);
      expect(panel.style.transform).toBe("");
      expect(panel.style.top).toBe("64px");
      expect(parseFloat(panel.style.maxHeight)).toBeLessThanOrEqual(
        window.innerHeight - 72
      );
    } finally {
      window.innerWidth = previousWidth;
    }
  }
);
