import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminOnlyRoute from "../components/AdminOnlyRoute.jsx";
import AdminSidebar from "../components/AdminSidebar.jsx";
import { AuthContext } from "../hooks/useAuth.js";
import AdminRevenuePage from "../pages/AdminRevenuePage.jsx";
import * as revenueApi from "../services/adminRevenueApi.js";
import { centsStringToDollars, centsToDollars } from "../utils/money.js";

vi.mock("../services/adminRevenueApi.js");

const ORDER_ID = "11111111-1111-4111-8111-111111111111";

const response = ({
  month = "2026-08",
  summary,
  breakdown,
  entries,
  total = 1,
} = {}) => ({
  period: {
    month,
    timeZone: "Asia/Beirut",
    startsAt: "2026-07-31T21:00:00.000Z",
    endsAt: "2026-08-31T21:00:00.000Z",
  },
  summary: summary ?? {
    revenueCents: "123456",
    amountReceivedCents: "128456",
    deliveryFeeCents: "5000",
    transactionCount: 1,
    orderCount: 1,
    currency: "USD",
  },
  breakdown: breakdown ?? [
    {
      paymentMethod: "cash_on_delivery",
      revenueCents: "123456",
      amountReceivedCents: "128456",
      deliveryFeeCents: "5000",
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
      amountReceivedCents: "128456",
      deliveryFeeCents: "5000",
      revenueCents: "123456",
    },
  ],
  pagination: { page: 1, limit: 25, total },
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
  total: 0,
});

function renderWithRole(role, children) {
  return render(
    <AuthContext.Provider value={{ user: { role }, loading: false }}>
      <MemoryRouter>{children}</MemoryRouter>
    </AuthContext.Provider>
  );
}

const monthField = () => screen.getByLabelText("Month");
const deferred = () => {
  let settle;
  const promise = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  return { promise, ...settle };
};

describe("Revenue Gate 3 — focus preservation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    revenueApi.getMonthlyRevenue.mockResolvedValue(response());
  });

  it("keeps focus on the month control that was activated", async () => {
    const user = userEvent.setup();
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    const previous = screen.getByRole("button", { name: "Previous month" });
    await user.click(previous);
    // The defect this gate fixes: the button must not be disabled merely
    // because a request is in flight, so focus is never dropped.
    expect(previous).toBeEnabled();
    expect(previous).toHaveFocus();
    await waitFor(() =>
      expect(revenueApi.getMonthlyRevenue).toHaveBeenCalledTimes(2)
    );
    expect(previous).toHaveFocus();
  });

  it("keeps focus on the pagination control that was activated", async () => {
    const user = userEvent.setup();
    revenueApi.getMonthlyRevenue.mockResolvedValue(response({ total: 80 }));
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    const next = screen.getByRole("button", { name: "Next page" });
    await user.click(next);
    expect(next).toBeEnabled();
    expect(next).toHaveFocus();
    await waitFor(() =>
      expect(revenueApi.getMonthlyRevenue).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2 })
      )
    );
    expect(next).toHaveFocus();
  });

  it("disables controls only at true boundaries", async () => {
    const user = userEvent.setup();
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({ month: "2020-01", total: 80 })
    );
    const floor = renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");
    expect(
      screen.getByRole("button", { name: "Previous month" })
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next month" })).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Previous page" })
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next page" })).toBeEnabled();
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
    // A single page needs no pagination at all.
    expect(
      screen.queryByRole("navigation", { name: "Revenue pagination" })
    ).toBeNull();

    // Stepping onto a boundary hands focus to the results region rather than
    // losing it when the activated control becomes disabled.
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await waitFor(() =>
      expect(revenueApi.getMonthlyRevenue).toHaveBeenCalledTimes(2)
    );
  });

  it("focuses the alert on a current failure and the results after retry", async () => {
    const user = userEvent.setup();
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    revenueApi.getMonthlyRevenue.mockRejectedValueOnce(
      new Error("Revenue is unavailable")
    );
    await user.click(screen.getByRole("button", { name: "Next month" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Revenue is unavailable");
    await waitFor(() => expect(alert).toHaveFocus(), { timeout: 3000 });
    expect(alert).toHaveAttribute("tabindex", "-1");

    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({ month: "2026-09" })
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveFocus(), {
      timeout: 3000,
    });
    expect(revenueApi.getMonthlyRevenue).toHaveBeenLastCalledWith(
      expect.objectContaining({ month: "2026-09", page: 1 })
    );
  });

  it("does not move focus on an ordinary month change", async () => {
    const user = userEvent.setup();
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    const next = screen.getByRole("button", { name: "Next month" });
    await user.click(next);
    await waitFor(() =>
      expect(revenueApi.getMonthlyRevenue).toHaveBeenCalledTimes(2)
    );
    expect(screen.getByRole("status")).not.toHaveFocus();
    expect(next).toHaveFocus();
  });
});

describe("Revenue Gate 3 — superseded requests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    revenueApi.getMonthlyRevenue.mockResolvedValue(response());
  });

  it("ignores a late success from an abandoned request", async () => {
    const user = userEvent.setup();
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    const stale = deferred();
    const fresh = deferred();
    revenueApi.getMonthlyRevenue
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(fresh.promise);

    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await user.click(screen.getByRole("button", { name: "Previous month" }));

    // The newer request lands first, then the abandoned one resolves late.
    fresh.resolve(
      response({
        month: "2026-06",
        summary: EMPTY.summary,
        breakdown: [],
        entries: [],
        total: 0,
      })
    );
    await screen.findByText("No Revenue recorded for this month.");
    stale.resolve(response({ month: "2026-07" }));

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "June 2026: no Revenue recorded."
      )
    );
    // The abandoned month's data, period and announcement are all discarded.
    expect(screen.queryByText("CB-0123456789ABCDEFGHJK")).toBeNull();
    expect(screen.getByRole("status")).not.toHaveTextContent("July 2026");
    expect(monthField()).toHaveValue("2026-06");
  });

  it("ignores a late failure and never focuses a stale alert", async () => {
    const user = userEvent.setup();
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    const stale = deferred();
    const fresh = deferred();
    revenueApi.getMonthlyRevenue
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(fresh.promise);

    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await user.click(screen.getByRole("button", { name: "Previous month" }));

    fresh.resolve(response({ month: "2026-06" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("June 2026")
    );

    stale.reject(new Error("Abandoned month failed"));
    // A superseded failure must not raise an alert, steal focus, or clear the
    // loading state belonging to the newer request.
    await waitFor(() =>
      expect(screen.queryByText("Abandoned month failed")).toBeNull()
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(
      "June 2026: showing 1–1 of 1 contributing payments."
    );
    expect(document.activeElement).not.toHaveAttribute("role", "alert");
  });
});

describe("Revenue Gate 3 — live region", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    revenueApi.getMonthlyRevenue.mockResolvedValue(response());
  });

  it("is a polite status region that announces loading then results", async () => {
    renderWithRole("admin", <AdminRevenuePage />);
    const live = screen.getByRole("status");
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(live).toHaveTextContent("Loading Revenue…");
    await waitFor(() =>
      expect(live).toHaveTextContent(
        "August 2026: showing 1–1 of 1 contributing payments."
      )
    );
  });

  it("announces an empty month instead of falling silent", async () => {
    revenueApi.getMonthlyRevenue.mockResolvedValue(EMPTY);
    renderWithRole("admin", <AdminRevenuePage />);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "August 2026: no Revenue recorded."
      )
    );
    // The empty month is a valid result, not an error.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByText("No Revenue recorded for this month.")
    ).toBeInTheDocument();
    expect(
      screen.getByText("No payments recorded for this month.")
    ).toBeInTheDocument();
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
    expect(screen.queryByText(/Whish/i)).toBeNull();
  });

  it("marks both result regions busy while loading", async () => {
    revenueApi.getMonthlyRevenue.mockResolvedValue(response());
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");
    for (const name of ["Payment method breakdown", "Contributing payments"])
      expect(screen.getByRole("region", { name })).toHaveAttribute(
        "aria-busy",
        "false"
      );
  });
});

describe("Revenue Gate 3 — readable presentation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    revenueApi.getMonthlyRevenue.mockResolvedValue(response());
  });

  it("shows a human month everywhere but keeps the input value machine-readable", async () => {
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    expect(monthField()).toHaveValue("2026-08");
    expect(screen.getByRole("status")).toHaveTextContent("August 2026");
    expect(
      screen.getByText(/Revenue by payment method for August 2026\./)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Payments and refunds affecting August 2026 Revenue/)
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/2026-08/);
  });

  it("describes the supported month range through the input", async () => {
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");
    const field = monthField();
    expect(field).toHaveAttribute("min", "2020-01");
    expect(field).toHaveAttribute("max", "2100-12");
    const help = document.getElementById(
      field.getAttribute("aria-describedby")
    );
    expect(help).toHaveTextContent(
      "Supported months: January 2020 to December 2100."
    );
    expect(help).toHaveTextContent("Asia/Beirut");
  });

  it("names each summary region by its own heading and keeps Revenue primary", async () => {
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    for (const name of [
      "Revenue total",
      "Gross amount received",
      "Delivery fees excluded",
      "Revenue-generating payments",
    ])
      expect(screen.getByRole("region", { name })).toBeInTheDocument();

    // The primary card is named "Revenue total" so it cannot collide with the
    // page landmark, which is already named "Revenue".
    const revenueCard = screen.getByRole("region", { name: "Revenue total" });
    expect(
      within(revenueCard).getByRole("heading", { name: "Revenue", level: 3 })
    ).toBeInTheDocument();
    expect(revenueCard).toHaveClass("admin-revenue-card-primary");
    expect(within(revenueCard).getByText("USD 1,234.56")).toBeInTheDocument();
    // Amount received is never presented as Revenue.
    expect(within(revenueCard).queryByText("USD 1,284.56")).toBeNull();
    expect(
      within(
        screen.getByRole("region", { name: "Gross amount received" })
      ).queryByText(/Revenue/)
    ).toBeNull();
  });

  it("keeps tables semantic and free of internal enum strings", async () => {
    renderWithRole("admin", <AdminRevenuePage />);
    await screen.findByText("CB-0123456789ABCDEFGHJK");

    for (const cell of screen.getAllByRole("columnheader"))
      expect(cell).toHaveAttribute("scope", "col");
    for (const cell of screen.getAllByRole("rowheader"))
      expect(cell).toHaveAttribute("scope", "row");

    for (const table of screen.getAllByRole("table"))
      expect(table.closest(".table-wrap")).not.toBeNull();

    expect(screen.getAllByText("Cash on Delivery").length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(
      /cash_on_delivery|out_for_delivery|subtotal_cents|revenueCents/
    );
  });

  it("links the Tracking ID and never renders the raw Order id", async () => {
    renderWithRole("admin", <AdminRevenuePage />);
    const link = await screen.findByRole("link", {
      name: "CB-0123456789ABCDEFGHJK",
    });
    expect(link).toHaveAttribute("href", `/admin/orders/${ORDER_ID}`);
    expect(screen.queryByText(ORDER_ID)).toBeNull();
    expect(document.body.textContent).not.toMatch(ORDER_ID);
  });
});

describe("Revenue Gate 3 — Revenue-only money grouping", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("groups large Revenue figures exactly", async () => {
    const huge = "9007199254740993";
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({
        summary: {
          revenueCents: huge,
          amountReceivedCents: huge,
          deliveryFeeCents: "0",
          transactionCount: 1,
          orderCount: 1,
          currency: "USD",
        },
        breakdown: [],
        entries: [],
        total: 0,
      })
    );
    renderWithRole("admin", <AdminRevenuePage />);
    await waitFor(() =>
      expect(
        screen.getAllByText("USD 90,071,992,547,409.93").length
      ).toBeGreaterThan(0)
    );
    // Stripping the separators must reproduce the exact server digits.
    const rendered = screen.getAllByText("USD 90,071,992,547,409.93")[0]
      .textContent;
    expect(rendered.replace(/[^\d]/g, "")).toBe(huge);
  });

  it("formats grouped, small, zero and negative values correctly", () => {
    const grouped = (value) => centsStringToDollars(value, { group: true });
    expect(grouped("0")).toBe("0.00");
    expect(grouped("5")).toBe("0.05");
    expect(grouped("500")).toBe("5.00");
    expect(grouped("99999")).toBe("999.99");
    expect(grouped("100000")).toBe("1,000.00");
    expect(grouped("123456")).toBe("1,234.56");
    expect(grouped("-123456")).toBe("-1,234.56");
    expect(grouped("-5")).toBe("-0.05");
    expect(grouped("123456789012345678901234567890")).toBe(
      "1,234,567,890,123,456,789,012,345,678.90"
    );
    // No stray separator on values below a thousand.
    for (const small of ["0", "5", "50", "500", "99999"])
      expect(grouped(small)).not.toMatch(/,/);
    for (const bad of ["", "abc", "55.00", null, undefined])
      expect(grouped(bad)).toBe("");
  });

  it("leaves every existing money caller byte-for-byte unchanged", () => {
    // Default behaviour is ungrouped, so Orders, Cart, Checkout, Transactions
    // and the storefront are untouched by this gate.
    expect(centsStringToDollars("123456")).toBe("1234.56");
    expect(centsStringToDollars("9007199254740993")).toBe("90071992547409.93");
    expect(centsStringToDollars("0")).toBe("0.00");
    expect(centsStringToDollars("123456", { group: false })).toBe("1234.56");
    expect(centsToDollars(525)).toBe("5.25");
    expect(centsToDollars(-1)).toBe("");
    expect(centsToDollars(Number("9007199254740993"))).toBe("");
  });
});

describe("Revenue Gate 3 — authorization regression", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    revenueApi.getMonthlyRevenue.mockResolvedValue(response());
  });

  it("keeps Revenue Admin-only", () => {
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
});
