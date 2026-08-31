import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminOnlyRoute from "../components/AdminOnlyRoute.jsx";
import AdminSidebar from "../components/AdminSidebar.jsx";
import { AuthContext } from "../hooks/useAuth.js";
import AdminTransactionDetailPage from "../pages/AdminTransactionDetailPage.jsx";
import AdminTransactionsPage from "../pages/AdminTransactionsPage.jsx";
import * as transactionsApi from "../services/adminTransactionsApi.js";

vi.mock("../services/adminTransactionsApi.js");

const transaction = {
  id: "22222222-2222-4222-8222-222222222222",
  orderId: "11111111-1111-4111-8111-111111111111",
  trackingId: "CB-0123456789ABCDEFGHJK",
  type: "payment",
  paymentMethod: "cash_on_delivery",
  amountCents: 4500,
  subtotalCents: 4000,
  deliveryFeeCents: 500,
  currency: "USD",
  source: "admin_cod_remittance",
  externalReference: "PROVIDER-REFERENCE",
  relatedTransactionId: "33333333-3333-4333-8333-333333333333",
  actorUserId: "44444444-4444-4444-8444-444444444444",
  occurredAt: "2026-08-31T10:00:00.000Z",
};

function renderWithRole(role, children) {
  return render(
    <AuthContext.Provider value={{ user: { role }, loading: false }}>
      <MemoryRouter>{children}</MemoryRouter>
    </AuthContext.Provider>
  );
}

describe("Admin Transactions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transactionsApi.listTransactions.mockResolvedValue({
      transactions: [transaction],
      pagination: { page: 1, limit: 25, total: 26 },
    });
    transactionsApi.getTransaction.mockResolvedValue({ transaction });
  });

  it("shows navigation only to Admin and blocks Staff direct routes", () => {
    const admin = renderWithRole(
      "admin",
      <AdminSidebar open onNavigate={vi.fn()} onLogout={vi.fn()} />
    );
    expect(screen.getByRole("link", { name: "Transactions" })).toHaveAttribute(
      "href",
      "/admin/transactions"
    );
    admin.unmount();
    renderWithRole(
      "staff",
      <Routes>
        <Route element={<AdminOnlyRoute />}>
          <Route path="/" element={<AdminTransactionsPage />} />
        </Route>
        <Route path="/admin/forbidden" element={<p>Forbidden screen</p>} />
      </Routes>
    );
    expect(screen.queryByRole("link", { name: "Transactions" })).toBeNull();
    expect(screen.getByText("Forbidden screen")).toBeInTheDocument();
  });

  it("loads immutable financial events and paginates server-side", async () => {
    const user = userEvent.setup();
    renderWithRole("admin", <AdminTransactionsPage />);
    expect(screen.getByText("Loading Transactions…")).toBeInTheDocument();
    expect(await screen.findByText(transaction.trackingId)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Showing 1–25 of 26 Transactions."
    );
    expect(
      screen.getByRole("columnheader", { name: "Amount received" })
    ).toBeInTheDocument();
    expect(screen.queryByText("Revenue")).toBeNull();
    expect(screen.getByText("USD 40.00")).toBeInTheDocument();
    expect(screen.getByText("USD 5.00")).toBeInTheDocument();
    expect(screen.getByText("USD 45.00")).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: /Transactions table/i })
    ).toHaveAttribute("tabindex", "0");
    await user.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() =>
      expect(transactionsApi.listTransactions).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, limit: 25 })
      )
    );
  });

  it("preserves an invalid date range and sends no invalid request", async () => {
    renderWithRole("admin", <AdminTransactionsPage />);
    await screen.findByText(transaction.trackingId);
    const callsBefore = transactionsApi.listTransactions.mock.calls.length;
    fireEvent.change(screen.getByLabelText("From"), {
      target: { value: "2026-09-01" },
    });
    fireEvent.change(screen.getByLabelText("To"), {
      target: { value: "2026-08-01" },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "From date must be on or before To date."
    );
    expect(screen.getByLabelText("From")).toHaveAttribute(
      "aria-invalid",
      "true"
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(transactionsApi.listTransactions).toHaveBeenCalledTimes(callsBefore);
    expect(screen.getByLabelText("From")).toHaveValue("2026-09-01");
    expect(screen.getByLabelText("To")).toHaveValue("2026-08-01");
  });

  it("sends supported filters, local date boundaries, and resets pagination", async () => {
    const user = userEvent.setup();
    renderWithRole("admin", <AdminTransactionsPage />);
    await screen.findByText(transaction.trackingId);
    await user.type(screen.getByLabelText("Search Tracking ID"), "CB-0123");
    await user.selectOptions(screen.getByLabelText("Type"), "payment");
    await user.selectOptions(
      screen.getByLabelText("Payment method"),
      "cash_on_delivery"
    );
    await user.type(screen.getByLabelText("From"), "2026-08-01");
    await user.type(screen.getByLabelText("To"), "2026-08-31");
    const from = new Date(2026, 7, 1, 0, 0, 0, 0).toISOString();
    const to = new Date(2026, 7, 31, 23, 59, 59, 999).toISOString();
    await waitFor(() =>
      expect(transactionsApi.listTransactions).toHaveBeenLastCalledWith({
        q: "CB-0123",
        type: "payment",
        paymentMethod: "cash_on_delivery",
        from,
        to,
        page: 1,
        limit: 25,
      })
    );
    expect(
      screen.getByRole("button", { name: "Clear filters" })
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByLabelText("Search Tracking ID")).toHaveValue("");
    expect(screen.getByLabelText("Type")).toHaveValue("");
  });

  it("supports error/retry and filtered empty states", async () => {
    const user = userEvent.setup();
    transactionsApi.listTransactions
      .mockRejectedValueOnce(new Error("Ledger unavailable"))
      .mockResolvedValueOnce({ transactions: [], pagination: { total: 0 } });
    renderWithRole("admin", <AdminTransactionsPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Ledger unavailable"
    );
    await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByText("No Transactions recorded yet.")
    ).toBeInTheDocument();
    transactionsApi.listTransactions.mockResolvedValue({
      transactions: [],
      pagination: { total: 0 },
    });
    await user.type(screen.getByLabelText("Search Tracking ID"), "CB-NONE");
    expect(
      await screen.findByText("No Transactions match these filters.")
    ).toBeInTheDocument();
  });

  it("shows useful detail and related Order navigation without raw relationships or mutations", async () => {
    renderWithRole(
      "admin",
      <Routes>
        <Route path="/" element={<AdminTransactionDetailPage />} />
      </Routes>
    );
    expect(
      await screen.findByRole("heading", { name: "Payment Transaction" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: transaction.trackingId })
    ).toHaveAttribute("href", `/admin/orders/${transaction.orderId}`);
    expect(screen.getByText("PROVIDER-REFERENCE")).toBeInTheDocument();
    expect(screen.queryByText(transaction.relatedTransactionId)).toBeNull();
    expect(screen.queryByText(transaction.actorUserId)).toBeNull();
    expect(
      screen.queryByRole("button", { name: /edit|delete|create/i })
    ).toBeNull();
  });

  it("renders bigint ledger money exactly above Number.MAX_SAFE_INTEGER", async () => {
    // The ledger is bigint and the API returns exact decimal strings. Routing
    // them through Number() used to render a bare "USD " with no amount.
    const huge = {
      ...transaction,
      amountCents: "9007199254740993",
      subtotalCents: "9007199254740000",
      deliveryFeeCents: "993",
    };
    transactionsApi.listTransactions.mockResolvedValue({
      transactions: [huge],
      pagination: { page: 1, limit: 25, total: 1 },
    });
    transactionsApi.getTransaction.mockResolvedValue({ transaction: huge });

    const list = renderWithRole("admin", <AdminTransactionsPage />);
    expect(await screen.findByText(huge.trackingId)).toBeInTheDocument();
    expect(screen.getByText("USD 90071992547409.93")).toBeInTheDocument();
    expect(screen.getByText("USD 90071992547400.00")).toBeInTheDocument();
    // A bare currency prefix is the symptom of the unsafe Number() path.
    expect(screen.queryByText("USD")).toBeNull();
    // Every digit the server sent survives the round trip.
    expect(
      screen.getByText("USD 90071992547409.93").textContent.replace(/\D/g, "")
    ).toBe(huge.amountCents);
    list.unmount();

    renderWithRole(
      "admin",
      <Routes>
        <Route path="/" element={<AdminTransactionDetailPage />} />
      </Routes>
    );
    expect(
      await screen.findByRole("heading", { name: "Payment Transaction" })
    ).toBeInTheDocument();
    expect(screen.getByText("USD 90071992547409.93")).toBeInTheDocument();
    expect(screen.queryByText("USD")).toBeNull();
  });
});
