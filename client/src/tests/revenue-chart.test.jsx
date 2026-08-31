import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext } from "../hooks/useAuth.js";
import AdminRevenuePage from "../pages/AdminRevenuePage.jsx";
import * as revenueApi from "../services/adminRevenueApi.js";

vi.mock("../services/adminRevenueApi.js");

const ORDER_ID = "11111111-1111-4111-8111-111111111111";

const response = ({
  revenueCents = "5500",
  deliveryFeeCents = "500",
  amountReceivedCents = "6000",
  entries,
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
  breakdown: [],
  entries: entries ?? [
    {
      orderId: ORDER_ID,
      trackingId: "CB-0123456789ABCDEFGHJK",
      occurredAt: "2026-08-14T12:04:11.000Z",
      paymentMethod: "cash_on_delivery",
      amountReceivedCents,
      deliveryFeeCents,
      revenueCents,
    },
  ],
  pagination: { page: 1, limit: 25, total: 1 },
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

const chart = () =>
  screen
    .getByRole("heading", { name: "Revenue composition" })
    .closest(".admin-revenue-chart");

const bar = () => chart().querySelector(".admin-revenue-bar");
const segment = (kind) =>
  chart().querySelector(`.admin-revenue-bar-segment.is-${kind}`);

describe("Revenue composition chart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    revenueApi.getMonthlyRevenue.mockResolvedValue(response());
  });

  it("sits between the summary cards and the payment method breakdown", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Revenue composition" });

    const headings = screen
      .getAllByRole("heading", { level: 3 })
      .map((node) => node.textContent);
    expect(headings).toContain("Revenue composition");
    expect(headings.indexOf("Revenue composition")).toBeGreaterThan(
      headings.indexOf("Revenue")
    );
    expect(headings.indexOf("Revenue composition")).toBeLessThan(
      headings.indexOf("Payment method breakdown")
    );
  });

  it("renders a green Revenue segment and a red delivery-fee segment", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Revenue composition" });

    // 5500 of 6000 is 91.66..%, 500 of 6000 is 8.33..%.
    expect(segment("revenue")).toHaveStyle({ width: "91.66%" });
    expect(segment("delivery")).toHaveStyle({ width: "8.33%" });
    expect(bar()).toContainElement(segment("revenue"));
    expect(bar()).toContainElement(segment("delivery"));
  });

  it("hides the bar from assistive tech and names both parts in text", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Revenue composition" });

    expect(bar()).toHaveAttribute("aria-hidden", "true");
    // Identity never rests on colour: every part is named, valued and shared.
    const legend = within(chart());
    expect(legend.getByText("Revenue")).toBeInTheDocument();
    expect(legend.getByText("Delivery fees excluded")).toBeInTheDocument();
    expect(legend.getByText("Amount received")).toBeInTheDocument();
    expect(legend.getByText("USD 55.00")).toBeInTheDocument();
    expect(legend.getByText("USD 5.00")).toBeInTheDocument();
    expect(legend.getByText("USD 60.00")).toBeInTheDocument();
    expect(legend.getByText("92%")).toBeInTheDocument();
    expect(legend.getByText("8%")).toBeInTheDocument();
    expect(legend.getByText("100%")).toBeInTheDocument();

    // Revenue is the primary figure of the three and is given precedence by
    // weight alone -- the row is marked, and the emphasis applies to the
    // amount rather than recolouring any text.
    const primary = chart().querySelector(".admin-revenue-legend-primary");
    expect(primary).not.toBeNull();
    expect(within(primary).getByText("Revenue")).toBeInTheDocument();
    expect(within(primary).getByText("USD 55.00")).toHaveClass(
      "admin-revenue-amount"
    );
    // Only the Revenue row carries it; the fee and total rows stay unemphasised.
    expect(
      chart().querySelectorAll(".admin-revenue-legend-primary")
    ).toHaveLength(1);
    // The swatches are decorative; the text carries the meaning.
    for (const swatch of chart().querySelectorAll(".admin-revenue-swatch"))
      expect(swatch).toHaveAttribute("aria-hidden", "true");
  });

  it("adds no table or landmark that could disturb the rest of the page", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Revenue composition" });
    expect(chart().querySelector("table")).toBeNull();
    expect(chart().querySelector("dl")).not.toBeNull();
    expect(
      screen.queryByRole("region", { name: "Revenue composition" })
    ).toBeNull();
  });

  it("keeps every currency value exactly as the server sent it", async () => {
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({
        revenueCents: "123456789",
        deliveryFeeCents: "1000",
        amountReceivedCents: "123457789",
      })
    );
    renderPage();
    await screen.findByRole("heading", { name: "Revenue composition" });

    const legend = within(chart());
    // Rendered straight from the server strings, grouped but never recomputed.
    expect(legend.getByText("USD 1,234,567.89")).toBeInTheDocument();
    expect(legend.getByText("USD 10.00")).toBeInTheDocument();
    expect(legend.getByText("USD 1,234,577.89")).toBeInTheDocument();
    // Revenue is never derived from amount received minus the delivery fee.
    expect(
      legend.getByText("USD 1,234,567.89").textContent.replace(/[^\d]/g, "")
    ).toBe("123456789");
  });

  it("stays exact for bigint values beyond Number.MAX_SAFE_INTEGER", async () => {
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({
        revenueCents: "9007199254740993",
        deliveryFeeCents: "1000000000000000",
        amountReceivedCents: "10007199254740993",
      })
    );
    renderPage();
    await screen.findByRole("heading", { name: "Revenue composition" });

    const legend = within(chart());
    const revenue = legend.getByText("USD 90,071,992,547,409.93");
    expect(revenue.textContent.replace(/[^\d]/g, "")).toBe("9007199254740993");
    // The ratio is exact BigInt arithmetic, so the share is still sane.
    expect(legend.getByText("90%")).toBeInTheDocument();
    expect(legend.getByText("10%")).toBeInTheDocument();
    // Exact integer basis points: 9007199254740993/10007199254740993 -> 9000bp.
    expect(segment("revenue")).toHaveStyle({ width: "90%" });
    expect(segment("delivery")).toHaveStyle({ width: "9.99%" });
  });

  it("renders an empty month without NaN or a divide-by-zero", async () => {
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({
        revenueCents: "0",
        deliveryFeeCents: "0",
        amountReceivedCents: "0",
        entries: [],
      })
    );
    renderPage();
    await screen.findByRole("heading", { name: "Revenue composition" });

    // No segments at all, and the track is left visibly unfilled.
    expect(segment("revenue")).toBeNull();
    expect(segment("delivery")).toBeNull();
    expect(bar()).toBeInTheDocument();
    expect(chart().textContent).not.toMatch(/NaN|Infinity|undefined/);
    expect(within(chart()).getAllByText("USD 0.00")).toHaveLength(3);
    expect(within(chart()).getAllByText("—")).toHaveLength(3);
  });

  it("renders a single full segment when there is no delivery fee", async () => {
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({
        revenueCents: "6000",
        deliveryFeeCents: "0",
        amountReceivedCents: "6000",
      })
    );
    renderPage();
    await screen.findByRole("heading", { name: "Revenue composition" });

    expect(segment("revenue")).toHaveStyle({ width: "100%" });
    expect(segment("delivery")).toBeNull();
    expect(within(chart()).getByText("0%")).toBeInTheDocument();
  });

  it("keeps a tiny non-zero fee visible", async () => {
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({
        revenueCents: "99999900",
        deliveryFeeCents: "100",
        amountReceivedCents: "100000000",
      })
    );
    renderPage();
    await screen.findByRole("heading", { name: "Revenue composition" });

    // 0.0001% would vanish, so the segment is still rendered and CSS floors its
    // width; the exact value stays available as text.
    expect(segment("delivery")).not.toBeNull();
    expect(within(chart()).getByText("USD 1.00")).toBeInTheDocument();
    // A real amount is never labelled 0%: it rounds to "<1%" instead.
    expect(within(chart()).getByText("<1%")).toBeInTheDocument();
    expect(within(chart()).queryByText("0%")).toBeNull();
  });

  it("leaves the remainder unfilled when parts do not sum to the whole", async () => {
    revenueApi.getMonthlyRevenue.mockResolvedValue(
      response({
        revenueCents: "5000",
        deliveryFeeCents: "500",
        amountReceivedCents: "10000",
      })
    );
    renderPage();
    await screen.findByRole("heading", { name: "Revenue composition" });

    // Segments stay truthful at 50% and 5% rather than being stretched to fill.
    expect(segment("revenue")).toHaveStyle({ width: "50%" });
    expect(segment("delivery")).toHaveStyle({ width: "5%" });
  });

  it("does not disturb the summary or breakdown around it", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Revenue composition" });

    // The summary cards remain the authoritative named regions.
    for (const name of [
      "Revenue total",
      "Amount received",
      "Delivery fees excluded",
      "Revenue-generating payments",
    ])
      expect(screen.getByRole("region", { name })).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Payment method breakdown" })
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(
      /cash_on_delivery|subtotal_cents/
    );
  });
});
