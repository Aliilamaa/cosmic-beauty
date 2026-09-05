import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext } from "../hooks/useAuth.js";
import AdminOverviewPage from "../pages/AdminOverviewPage.jsx";
import * as overviewApi from "../services/adminOverviewApi.js";

vi.mock("../services/adminOverviewApi.js");

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const PRODUCT_ID = "33333333-3333-4333-8333-333333333333";

const staffPayload = () => ({
  role: "staff",
  generatedAt: "2026-09-01T12:00:00.000Z",
  orders: {
    needsConfirmation: 3,
    confirmed: 2,
    outForDelivery: 1,
    placedToday: 4,
    deliveredThisMonth: 12,
  },
  pendingCod: { orderCount: 4 },
  recentOrders: [
    {
      id: ORDER_ID,
      trackingId: "CB-0123456789ABCDEFGHJK",
      customerName: "Maya Rose",
      placedAt: "2026-09-01T10:00:00.000Z",
      totalCents: 3000,
      status: "delivered",
      paymentStatus: "pending",
    },
  ],
  inventory: {
    lowStockCount: 6,
    outOfStockCount: 2,
    lowStock: [
      {
        sellableId: "22222222-2222-4222-8222-222222222222",
        productId: PRODUCT_ID,
        productName: "Moon Serum",
        sku: "MOON-1",
        availableQuantity: 2,
        threshold: 5,
      },
    ],
  },
  capabilities: {
    orders: true,
    inventory: true,
    products: true,
    revenue: false,
    users: false,
  },
  unavailable: [],
});

const adminPayload = (overrides = {}) => ({
  ...staffPayload(),
  role: "admin",
  revenue: {
    month: "2026-09",
    timeZone: "Asia/Beirut",
    revenueCents: "5500",
    currency: "USD",
  },
  pendingCod: { orderCount: 4, amountCents: "24000" },
  capabilities: {
    orders: true,
    inventory: true,
    products: true,
    revenue: true,
    users: true,
  },
  ...overrides,
});

function renderOverview(role = "admin") {
  return render(
    <AuthContext.Provider
      value={{ user: { name: "Owner", role }, loading: false }}
    >
      <MemoryRouter>
        <AdminOverviewPage />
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

describe("Admin Overview dashboard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    overviewApi.getOverview.mockResolvedValue(adminPayload());
  });

  it("replaces the placeholder with real operational sections", async () => {
    renderOverview("admin");
    expect(screen.getByText("Loading Overview…")).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "Recent Orders" })
    ).toBeInTheDocument();

    // The old placeholder copy is gone.
    expect(
      screen.queryByText(/Operational information will appear/i)
    ).toBeNull();
    for (const name of [
      "Revenue this month",
      "Needs confirmation",
      "Pending COD payments",
      /* Split from the old combined "Low stock / sold out" card. */
      "Low stock",
      "Restock needed",
      "Inventory alerts",
    ])
      expect(screen.getByRole("heading", { name })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Quick actions" })).toBeNull();
    expect(overviewApi.getOverview).toHaveBeenCalledTimes(1);
  });

  it("renders Admin financial figures exactly as the server sent them", async () => {
    renderOverview("admin");
    await screen.findByRole("heading", { name: "Recent Orders" });

    const revenueCard = screen
      .getByRole("heading", { name: "Revenue this month" })
      .closest("section");
    expect(within(revenueCard).getByText("USD 55.00")).toBeInTheDocument();
    expect(
      within(revenueCard).getByText(/delivery fees excluded/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/USD 240\.00 awaiting collection/)).toBeVisible();
  });

  it("shows Staff an operational dashboard with no financial data", async () => {
    overviewApi.getOverview.mockResolvedValue(staffPayload());
    renderOverview("staff");
    await screen.findByRole("heading", { name: "Recent Orders" });

    // Absent because the server never sent them, not because React hid them.
    expect(
      screen.queryByRole("heading", { name: "Revenue this month" })
    ).toBeNull();
    expect(screen.queryByText("USD 55.00")).toBeNull();
    expect(screen.queryByText(/awaiting collection/i)).toBeNull();

    // The operational sections Staff are entitled to remain.
    expect(
      screen.getByRole("heading", { name: "Pending COD payments" })
    ).toBeInTheDocument();
    expect(screen.getByText("Delivered, awaiting Mark Paid")).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Needs confirmation" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Restock needed" })
    ).toBeInTheDocument();
  });

  it("links recent Orders and low stock to their canonical pages", async () => {
    renderOverview("admin");
    await screen.findByRole("heading", { name: "Recent Orders" });

    expect(
      screen.getByRole("link", { name: "CB-0123456789ABCDEFGHJK" })
    ).toHaveAttribute("href", `/admin/orders/${ORDER_ID}`);
    expect(screen.getByRole("link", { name: "Moon Serum" })).toHaveAttribute(
      "href",
      `/admin/products/${PRODUCT_ID}`
    );
    expect(screen.getByText("USD 30.00")).toBeInTheDocument();
    // Statuses are words, never colour alone.
    expect(screen.getByText("Delivered")).toBeInTheDocument();
    expect(screen.getByText("Pending")).toBeInTheDocument();
    // The raw Order id is never shown as text.
    expect(screen.queryByText(ORDER_ID)).toBeNull();
  });

  it("renders bigint Revenue beyond Number.MAX_SAFE_INTEGER exactly", async () => {
    overviewApi.getOverview.mockResolvedValue(
      adminPayload({
        revenue: {
          month: "2026-09",
          timeZone: "Asia/Beirut",
          revenueCents: "9007199254740993",
          currency: "USD",
        },
      })
    );
    renderOverview("admin");
    await screen.findByRole("heading", { name: "Recent Orders" });
    expect(screen.getByText("USD 90071992547409.93")).toBeInTheDocument();
    expect(screen.queryByText("USD")).toBeNull();
  });

  it("degrades a single unavailable section without failing the page", async () => {
    overviewApi.getOverview.mockResolvedValue(
      adminPayload({ revenue: null, unavailable: ["revenue"] })
    );
    renderOverview("admin");
    await screen.findByRole("heading", { name: "Recent Orders" });

    expect(
      screen.queryByRole("heading", { name: "Revenue this month" })
    ).toBeNull();
    expect(
      screen.getByText(/Some sections could not be loaded right now/)
    ).toBeVisible();
    // No error state, and the rest of the dashboard still works.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Needs confirmation" })
    ).toBeInTheDocument();
  });

  it("treats a brand new store as empty rather than broken", async () => {
    overviewApi.getOverview.mockResolvedValue(
      adminPayload({
        orders: {
          needsConfirmation: 0,
          confirmed: 0,
          outForDelivery: 0,
          placedToday: 0,
          deliveredThisMonth: 0,
        },
        pendingCod: { orderCount: 0, amountCents: "0" },
        recentOrders: [],
        inventory: { lowStockCount: 0, outOfStockCount: 0, lowStock: [] },
      })
    );
    renderOverview("admin");
    expect(await screen.findByText("No Orders yet.")).toBeVisible();
    expect(screen.getByText("Nothing is running low.")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("surfaces a failure accessibly and recovers on retry", async () => {
    const user = userEvent.setup();
    overviewApi.getOverview.mockRejectedValueOnce(
      new Error("The Overview is unavailable")
    );
    renderOverview("admin");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The Overview is unavailable");
    await waitFor(() => expect(alert).toHaveFocus(), { timeout: 3000 });

    overviewApi.getOverview.mockResolvedValue(adminPayload());
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("heading", { name: "Recent Orders" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refreshes manually and never polls on its own", async () => {
    vi.useFakeTimers();
    try {
      renderOverview("admin");
      await vi.advanceTimersByTimeAsync(120_000);
      // Manual refresh only: two minutes pass with no extra request.
      expect(overviewApi.getOverview).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cannot start a duplicate refresh while one is in flight", async () => {
    const user = userEvent.setup();
    renderOverview("admin");
    await screen.findByRole("heading", { name: "Recent Orders" });

    const pending = deferred();
    overviewApi.getOverview.mockReturnValueOnce(pending.promise);
    await user.click(screen.getByRole("button", { name: "Refresh" }));

    // The control disables itself for the duration, so a second request can
    // never be started by clicking again.
    const refreshing = screen.getByRole("button", { name: "Refreshing…" });
    expect(refreshing).toBeDisabled();
    await user.click(refreshing);
    expect(overviewApi.getOverview).toHaveBeenCalledTimes(2);

    pending.resolve(
      adminPayload({
        revenue: {
          month: "2026-09",
          timeZone: "Asia/Beirut",
          revenueCents: "9900",
          currency: "USD",
        },
      })
    );
    await screen.findByText("USD 99.00");
    expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
    expect(overviewApi.getOverview).toHaveBeenCalledTimes(2);
  });

  it("keeps the approved scope: no Recent Activity and no charts", async () => {
    renderOverview("admin");
    await screen.findByRole("heading", { name: "Recent Orders" });
    expect(
      screen.queryByRole("heading", { name: /Recent Activity/i })
    ).toBeNull();
    expect(screen.queryByText(/audit/i)).toBeNull();
    expect(document.querySelector("canvas")).toBeNull();
    expect(document.querySelector("svg[data-chart]")).toBeNull();
    // No fabricated trend indicators.
    expect(document.body.textContent).not.toMatch(/[+-]\d+%/);
  });

  it("uses semantic headings, named regions and accessible tables", async () => {
    renderOverview("admin");
    await screen.findByRole("heading", { name: "Recent Orders" });

    for (const name of [
      "Revenue this month",
      "Pending COD payments",
      "Low stock",
      "Restock needed",
    ])
      expect(screen.getByRole("region", { name })).toBeInTheDocument();

    const live = screen.getByRole("status");
    expect(live).toHaveAttribute("aria-live", "polite");
    // The status region is for the loading announcement only now; nothing
    // narrates a successful load once the dashboard has rendered.
    await waitFor(() => expect(live).toHaveTextContent(""));

    for (const cell of screen.getAllByRole("columnheader"))
      expect(cell).toHaveAttribute("scope", "col");
    expect(screen.getByRole("table").closest(".table-wrap")).not.toBeNull();
    expect(document.body.textContent).not.toMatch(
      /out_for_delivery|cash_on_delivery/
    );
  });
});
