import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext } from "../hooks/useAuth.js";
import AdminRevenuePage from "../pages/AdminRevenuePage.jsx";
import * as revenueApi from "../services/adminRevenueApi.js";

vi.mock("../services/adminRevenueApi.js");

const ORDER_ID = "11111111-1111-4111-8111-111111111111";

const response = ({
  tracking = "CB-PAGE1000000000000000",
  page = 1,
  total = 80,
  revenueCents = "5500",
  deliveryFeeCents = "500",
  amountReceivedCents = "6000",
} = {}) => ({
  period: {
    month: "2026-08",
    timeZone: "Asia/Beirut",
    startsAt: "2026-07-31T21:00:00.000Z",
    endsAt: "2026-08-31T21:00:00.000Z",
  },
  summary: {
    revenueCents,
    deliveryFeeCents,
    amountReceivedCents,
    transactionCount: 1,
    orderCount: 1,
    currency: "USD",
  },
  breakdown: [
    {
      paymentMethod: "cash_on_delivery",
      revenueCents,
      amountReceivedCents,
      deliveryFeeCents,
      transactionCount: 1,
      orderCount: 1,
    },
  ],
  entries: [
    {
      orderId: ORDER_ID,
      trackingId: tracking,
      occurredAt: "2026-08-14T12:04:11.000Z",
      paymentMethod: "cash_on_delivery",
      amountReceivedCents,
      deliveryFeeCents,
      revenueCents,
    },
  ],
  pagination: { page, limit: 25, total },
});

function renderPage() {
  return render(
    <AuthContext.Provider value={{ user: { role: "admin" }, loading: false }}>
      <MemoryRouter>
        <AdminRevenuePage />
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

const deferred = () => {
  let settle;
  const promise = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  return { promise, ...settle };
};

const chart = () =>
  screen
    .getByRole("heading", { name: "Revenue composition" })
    .closest(".admin-revenue-chart");

describe("Revenue Gate 4 — rapid pagination stale requests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    revenueApi.getMonthlyRevenue.mockResolvedValue(response());
  });

  it("discards a late success from an abandoned page request", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("CB-PAGE1000000000000000");

    const stale = deferred();
    const fresh = deferred();
    revenueApi.getMonthlyRevenue
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(fresh.promise);

    const next = screen.getByRole("button", { name: "Next page" });
    await user.click(next); // page 2 -> stale
    await user.click(next); // page 3 -> fresh

    fresh.resolve(
      response({ tracking: "CB-PAGE3000000000000000", page: 3, total: 80 })
    );
    await screen.findByText("CB-PAGE3000000000000000");

    // The abandoned page 2 answers last and must change nothing.
    stale.resolve(
      response({ tracking: "CB-PAGE2000000000000000", page: 2, total: 80 })
    );
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "August 2026: showing 51–75 of 80 contributing payments."
      )
    );
    expect(screen.queryByText("CB-PAGE2000000000000000")).toBeNull();
    expect(screen.getByText("CB-PAGE3000000000000000")).toBeInTheDocument();
    expect(screen.getByText("Page 3 of 4")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("discards a late failure from an abandoned page request", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("CB-PAGE1000000000000000");

    const stale = deferred();
    const fresh = deferred();
    revenueApi.getMonthlyRevenue
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(fresh.promise);

    const next = screen.getByRole("button", { name: "Next page" });
    await user.click(next);
    await user.click(next);

    fresh.resolve(
      response({ tracking: "CB-PAGE3000000000000000", page: 3, total: 80 })
    );
    await screen.findByText("CB-PAGE3000000000000000");
    const activeBefore = document.activeElement;

    stale.reject(new Error("Abandoned page failed"));

    // A superseded failure must not surface, steal focus, clear the newer
    // loading state, or disturb pagination.
    await waitFor(() =>
      expect(screen.queryByText("Abandoned page failed")).toBeNull()
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByText("CB-PAGE3000000000000000")).toBeInTheDocument();
    expect(screen.getByText("Page 3 of 4")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "August 2026: showing 51–75 of 80 contributing payments."
    );
    expect(document.activeElement).toBe(activeBefore);
  });
});

describe("Revenue Gate 4 — loading state and busy semantics", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    revenueApi.getMonthlyRevenue.mockResolvedValue(response());
  });

  it("announces loading while the result regions are absent, then settles busy false", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("CB-PAGE1000000000000000");

    const pending = deferred();
    revenueApi.getMonthlyRevenue.mockReturnValueOnce(pending.promise);
    await user.click(screen.getByRole("button", { name: "Next page" }));

    // A new page must never sit under the previous page's figures, so the
    // result regions are removed entirely and the live region carries the
    // loading state instead.
    expect(screen.getByRole("status")).toHaveTextContent("Loading Revenue…");
    expect(
      screen.queryByRole("region", { name: "Payment method breakdown" })
    ).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Contributing payments" })
    ).toBeNull();

    pending.resolve(
      response({ tracking: "CB-PAGE2000000000000000", page: 2, total: 80 })
    );
    await screen.findByText("CB-PAGE2000000000000000");
    for (const name of ["Payment method breakdown", "Contributing payments"])
      expect(screen.getByRole("region", { name })).toHaveAttribute(
        "aria-busy",
        "false"
      );
  });
});

describe("Revenue Gate 4 — share labels never misstate an amount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows <1% for a real but tiny delivery fee, never 0%", async () => {
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({
        revenueCents: "99999900",
        deliveryFeeCents: "100",
        amountReceivedCents: "100000000",
        total: 1,
      })
    );
    renderPage();
    await screen.findByRole("heading", { name: "Revenue composition" });

    /* Scoped to the list: the donut centre repeats the received total. */
    const legend = within(chart().querySelector(".admin-revenue-legend"));
    // USD 1.00 is not nothing, and 99.9999% is not the whole.
    expect(legend.getByText("<1%")).toBeInTheDocument();
    expect(legend.getByText(">99%")).toBeInTheDocument();
    expect(legend.queryByText("0%")).toBeNull();
    // The exact amounts are unchanged and still server-authoritative.
    expect(legend.getByText("USD 1.00")).toBeInTheDocument();
    expect(legend.getByText("USD 999,999.00")).toBeInTheDocument();
    expect(legend.getByText("USD 1,000,000.00")).toBeInTheDocument();
  });

  it("keeps an exact zero at 0% and an exact whole at 100%", async () => {
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({
        revenueCents: "6000",
        deliveryFeeCents: "0",
        amountReceivedCents: "6000",
        total: 1,
      })
    );
    renderPage();
    await screen.findByRole("heading", { name: "Revenue composition" });

    /* Scoped to the list: the donut centre repeats the received total. */
    const legend = within(chart().querySelector(".admin-revenue-legend"));
    expect(legend.getByText("0%")).toBeInTheDocument();
    expect(legend.getAllByText("100%")).toHaveLength(2);
    expect(legend.queryByText("<1%")).toBeNull();
    expect(legend.queryByText(">99%")).toBeNull();
  });

  it("rounds ordinary shares normally", async () => {
    revenueApi.getMonthlyRevenue.mockResolvedValue(response({ total: 1 }));
    renderPage();
    await screen.findByRole("heading", { name: "Revenue composition" });

    /* Scoped to the list: the donut centre repeats the received total. */
    const legend = within(chart().querySelector(".admin-revenue-legend"));
    // 5500/6000 = 91.66% and 500/6000 = 8.33%.
    expect(legend.getByText("92%")).toBeInTheDocument();
    expect(legend.getByText("8%")).toBeInTheDocument();
    expect(legend.queryByText("<1%")).toBeNull();
    expect(legend.queryByText(">99%")).toBeNull();
  });
});
