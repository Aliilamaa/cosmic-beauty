import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminOnlyRoute from "../components/AdminOnlyRoute.jsx";
import AdminSidebar from "../components/AdminSidebar.jsx";
import { AuthContext } from "../hooks/useAuth.js";
import AdminRevenuePage from "../pages/AdminRevenuePage.jsx";
import * as revenueApi from "../services/adminRevenueApi.js";

vi.mock("../services/adminRevenueApi.js");

const ORDER_ID = "11111111-1111-4111-8111-111111111111";

const response = ({
  month = "2026-08",
  summary,
  breakdown,
  entries,
  pagination,
} = {}) => ({
  period: {
    month,
    timeZone: "Asia/Beirut",
    startsAt: "2026-07-31T21:00:00.000Z",
    endsAt: "2026-08-31T21:00:00.000Z",
  },
  summary: summary ?? {
    revenueCents: "5500",
    amountReceivedCents: "6000",
    deliveryFeeCents: "500",
    transactionCount: 1,
    orderCount: 1,
    currency: "USD",
  },
  breakdown: breakdown ?? [
    {
      paymentMethod: "cash_on_delivery",
      revenueCents: "5500",
      amountReceivedCents: "6000",
      deliveryFeeCents: "500",
      transactionCount: 1,
      orderCount: 1,
    },
  ],
  entries: entries ?? [
    {
      orderId: ORDER_ID,
      trackingId: "CB-0123456789ABCDEFGHJK",
      occurredAt: "2026-08-14T12:04:11.000Z",
      paymentMethod: "cash_on_delivery",
      amountReceivedCents: "6000",
      deliveryFeeCents: "500",
      revenueCents: "5500",
    },
  ],
  pagination: pagination ?? { page: 1, limit: 25, total: 1 },
});

const EMPTY = response({
  summary: {
    revenueCents: "0",
    amountReceivedCents: "0",
    deliveryFeeCents: "0",
    transactionCount: 0,
    orderCount: 0,
    currency: "USD",
  },
  breakdown: [],
  entries: [],
  pagination: { page: 1, limit: 25, total: 0 },
});

function renderWithRole(role, children) {
  return render(
    <AuthContext.Provider value={{ user: { role }, loading: false }}>
      <MemoryRouter>{children}</MemoryRouter>
    </AuthContext.Provider>
  );
}

const monthField = () => screen.getByLabelText("Month");

describe("Admin Revenue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    revenueApi.getMonthlyRevenue.mockResolvedValue(response());
  });

  it("shows navigation only to Admin and blocks Staff direct routes", () => {
    const admin = renderWithRole(
      "admin",
      <AdminSidebar open onNavigate={vi.fn()} onLogout={vi.fn()} />
    );
    expect(screen.getByRole("link", { name: "Revenue" })).toHaveAttribute(
      "href",
      "/admin/revenue"
    );
    admin.unmount();

    renderWithRole(
      "staff",
      <Routes>
        <Route element={<AdminOnlyRoute />}>
          <Route path="/" element={<AdminRevenuePage />} />
        </Route>
        <Route path="/admin/forbidden" element={<p>Forbidden screen</p>} />
      </Routes>
    );
    expect(screen.queryByRole("link", { name: "Revenue" })).toBeNull();
    expect(screen.getByText("Forbidden screen")).toBeInTheDocument();
    expect(revenueApi.getMonthlyRevenue).not.toHaveBeenCalled();
  });

  it("makes exactly one initial request that omits month", async () => {
    renderWithRole("admin", <AdminRevenuePage />);
    expect(screen.getByText("Loading Revenue…")).toBeInTheDocument();
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    expect(revenueApi.getMonthlyRevenue).toHaveBeenCalledTimes(1);
    const [request] = revenueApi.getMonthlyRevenue.mock.calls[0];
    expect(request.month).toBeUndefined();
    expect(request).toMatchObject({ page: 1, limit: 10 });

    // The server's authoritative month is displayed without being fed back in
    // as a second request.
    expect(monthField()).toHaveValue("2026-08");
    await waitFor(() =>
      expect(revenueApi.getMonthlyRevenue).toHaveBeenCalledTimes(1)
    );
  });

  it("never sends a timezone or period boundary", async () => {
    const user = userEvent.setup();
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await waitFor(() =>
      expect(revenueApi.getMonthlyRevenue).toHaveBeenCalledTimes(2)
    );

    for (const [request] of revenueApi.getMonthlyRevenue.mock.calls) {
      expect(Object.keys(request).sort()).toEqual(["limit", "month", "page"]);
      const serialized = JSON.stringify(request);
      expect(serialized).not.toMatch(/startsAt|endsAt|timeZone|Beirut|UTC|Z"/);
    }
  });

  it("steps months as strings across both year boundaries", async () => {
    const user = userEvent.setup();
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({ month: "2026-12" })
    );
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    // December -> January rolls the year forward.
    await user.click(screen.getByRole("button", { name: "Next month" }));
    await waitFor(() =>
      expect(revenueApi.getMonthlyRevenue).toHaveBeenLastCalledWith(
        expect.objectContaining({ month: "2027-01" })
      )
    );
    expect(monthField()).toHaveValue("2027-01");

    // January -> December rolls it back.
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await waitFor(() =>
      expect(revenueApi.getMonthlyRevenue).toHaveBeenLastCalledWith(
        expect.objectContaining({ month: "2026-12" })
      )
    );
    expect(monthField()).toHaveValue("2026-12");
  });

  it("sends an explicitly chosen month and resets to page 1", async () => {
    const user = userEvent.setup();
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({ pagination: { page: 1, limit: 25, total: 60 } })
    );
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    await user.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() =>
      expect(revenueApi.getMonthlyRevenue).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, limit: 10 })
      )
    );

    await user.clear(monthField());
    await user.type(monthField(), "2026-05");
    await waitFor(() =>
      expect(revenueApi.getMonthlyRevenue).toHaveBeenLastCalledWith({
        month: "2026-05",
        page: 1,
        limit: 10,
      })
    );
  });

  it("respects the supported 2020-01 to 2100-12 range", async () => {
    const user = userEvent.setup();
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({ month: "2020-01" })
    );
    const floor = renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");
    expect(monthField()).toHaveAttribute("min", "2020-01");
    expect(monthField()).toHaveAttribute("max", "2100-12");
    expect(
      screen.getByRole("button", { name: "Previous month" })
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next month" })).toBeEnabled();
    floor.unmount();

    vi.clearAllMocks();
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({ month: "2100-12" })
    );
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");
    expect(screen.getByRole("button", { name: "Next month" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Previous month" })
    ).toBeEnabled();

    // A month past the supported range never reaches the API: the input's own
    // max rejects it, and the service guard refuses it regardless.
    await user.clear(monthField());
    await user.type(monthField(), "2101-01");
    expect(revenueApi.getMonthlyRevenue).toHaveBeenCalledTimes(1);
    for (const [request] of revenueApi.getMonthlyRevenue.mock.calls) {
      if (!request.month) continue;
      expect(request.month >= "2020-01").toBe(true);
      expect(request.month <= "2100-12").toBe(true);
    }
  });

  it("renders server-authoritative money without deriving Revenue", async () => {
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    const revenueCard = screen
      .getByRole("heading", { name: "Revenue", level: 3 })
      .closest("section");
    expect(within(revenueCard).getByText("USD 55.00")).toBeInTheDocument();
    // The amount received must never appear inside the Revenue card.
    expect(within(revenueCard).queryByText("USD 60.00")).toBeNull();

    const received = screen
      .getByRole("heading", { name: "Gross amount received", level: 3 })
      .closest("section");
    expect(within(received).getByText("USD 60.00")).toBeInTheDocument();
    expect(within(received).queryByText(/Revenue/)).toBeNull();

    const excluded = screen
      .getByRole("heading", { name: "Delivery fees excluded", level: 3 })
      .closest("section");
    expect(within(excluded).getByText("USD 5.00")).toBeInTheDocument();

    const counts = screen
      .getByRole("heading", { name: "Revenue-generating payments", level: 3 })
      .closest("section");
    expect(within(counts).getByText("1")).toBeInTheDocument();
    expect(within(counts).getByText("From 1 Orders.")).toBeInTheDocument();
  });

  it("formats bigint money beyond Number.MAX_SAFE_INTEGER exactly", async () => {
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({
        summary: {
          revenueCents: "9007199254740993",
          amountReceivedCents: "9007199254741493",
          deliveryFeeCents: "500",
          transactionCount: 1,
          orderCount: 1,
          currency: "USD",
        },
        breakdown: [],
        entries: [
          {
            orderId: ORDER_ID,
            trackingId: "CB-0123456789ABCDEFGHJK",
            occurredAt: "2026-08-14T12:04:11.000Z",
            paymentMethod: "cash_on_delivery",
            amountReceivedCents: "9007199254741493",
            deliveryFeeCents: "500",
            revenueCents: "9007199254740993",
          },
        ],
      })
    );
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    expect(
      screen.getAllByText("USD 90,071,992,547,409.93").length
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByText("USD 90,071,992,547,414.93").length
    ).toBeGreaterThan(0);
    // A blank amount would be the symptom of the unsafe Number() path.
    expect(screen.queryByText("USD")).toBeNull();
  });

  it("renders only the payment methods the server returned", async () => {
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    expect(screen.getAllByText("Cash on Delivery").length).toBeGreaterThan(0);
    // No Whish row is ever fabricated for a method with no rows.
    expect(screen.queryByText(/Whish/i)).toBeNull();
  });

  it("links the Tracking ID to the Order without showing the raw id", async () => {
    renderWithRole("admin", <AdminRevenuePage />);
    const link = await screen.findByRole("link", {
      name: "CB-0123456789ABCDEFGHJK",
    });
    expect(link).toHaveAttribute("href", `/admin/orders/${ORDER_ID}`);
    expect(screen.queryByText(ORDER_ID)).toBeNull();

    const drilldown = within(
      screen.getByRole("region", { name: "Contributing payments" })
    );
    for (const column of [
      "Timestamp",
      "Order",
      "Payment method",
      "Amount received",
      "Delivery fee",
      "Revenue contribution",
    ])
      expect(
        drilldown.getByRole("columnheader", { name: column })
      ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "View all Transactions" })
    ).toHaveAttribute("href", "/admin/transactions");
  });

  it("treats an empty month as zero Revenue, not an error", async () => {
    revenueApi.getMonthlyRevenue.mockResolvedValue(EMPTY);
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("No Revenue recorded for this month.");

    // Scoped to the summary cards: the composition chart legend now repeats
    // these same three figures below them.
    for (const name of [
      "Revenue total",
      "Gross amount received",
      "Delivery fees excluded",
    ])
      expect(
        within(screen.getByRole("region", { name })).getByText("USD 0.00")
      ).toBeInTheDocument();
    expect(
      screen.getByText("No payments recorded for this month.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      screen.queryByRole("navigation", { name: "Revenue pagination" })
    ).toBeNull();
  });

  it("never shows one month's figures under another month", async () => {
    const user = userEvent.setup();
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findAllByText("USD 55.00");

    let release;
    revenueApi.getMonthlyRevenue.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      })
    );
    await user.click(screen.getByRole("button", { name: "Previous month" }));

    // While the new month is in flight the previous month's totals are gone.
    expect(monthField()).toHaveValue("2026-07");
    expect(screen.queryAllByText("USD 55.00")).toHaveLength(0);
    expect(screen.queryByText("CB-0123456789ABCDEFGHJK")).toBeNull();
    expect(screen.getByText("Loading Revenue…")).toBeInTheDocument();

    release(EMPTY);
    await screen.findByText("No Revenue recorded for this month.");
  });

  it("keeps the selected month on failure and retries the same request", async () => {
    const user = userEvent.setup();
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findAllByText("USD 55.00");

    revenueApi.getMonthlyRevenue.mockRejectedValueOnce(
      new Error("Revenue is unavailable")
    );
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Revenue is unavailable"
    );
    // The failed month stays selected, and no stale totals sit under it.
    expect(monthField()).toHaveValue("2026-07");
    expect(screen.queryAllByText("USD 55.00")).toHaveLength(0);

    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({ month: "2026-07" })
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findAllByText("USD 55.00");
    expect(revenueApi.getMonthlyRevenue).toHaveBeenLastCalledWith(
      expect.objectContaining({ month: "2026-07", page: 1 })
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("paginates from the server's own totals", async () => {
    const user = userEvent.setup();
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({ pagination: { page: 1, limit: 25, total: 60 } })
    );
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    expect(screen.getByRole("status")).toHaveTextContent(
      "August 2026: showing 1–10 of 60 contributing payments."
    );
    expect(screen.getByText("Page 1 of 6")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Previous page" })
    ).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() =>
      expect(revenueApi.getMonthlyRevenue).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, limit: 10 })
      )
    );
  });
});
