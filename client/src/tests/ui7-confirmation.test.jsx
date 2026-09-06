import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import StorefrontOrderConfirmationPage from "../pages/StorefrontOrderConfirmationPage.jsx";
import { CartProvider } from "../context/CartContext.jsx";
import * as storefrontApi from "../services/storefrontApi.js";
import { saveConfirmation } from "../utils/orderSession.js";

/* The relative path goes through a variable on purpose: Vite rewrites a
   literal `new URL("...", import.meta.url)` into an asset URL, which is
   not a file: URL and cannot be read from disk. */
const read = (relative) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

vi.mock("../services/storefrontApi.js");

const STOREFRONT = read("../styles/storefront.css");

const TRACKING_ID = "CB-0123456789ABCDEFGHJK";

function renderConfirmation() {
  return render(
    <CartProvider>
      <MemoryRouter>
        <StorefrontOrderConfirmationPage />
      </MemoryRouter>
    </CartProvider>
  );
}

describe("UI-7 Order Confirmation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    storefrontApi.getLanding.mockResolvedValue({
      categories: [],
      brands: [],
      storeDetails: {},
    });
    saveConfirmation({
      trackingId: TRACKING_ID,
      status: "placed",
      paymentMethod: "cash_on_delivery",
      paymentStatus: "pending",
      placedAt: "2026-02-01T10:00:00.000Z",
      deliveryArea: "beirut",
      deliveryFeeCents: 300,
      subtotalCents: 2500,
      totalCents: 2800,
      items: [
        {
          name: "Moon Serum",
          selections: [],
          unitPriceCents: 2500,
          quantity: 1,
          lineTotalCents: 2500,
        },
      ],
    });
  });

  it("offers Track Order as the primary action and Continue Shopping as the quiet one", async () => {
    renderConfirmation();
    const track = await screen.findByRole("link", { name: "Track Order" });
    expect(track).toHaveAttribute("href", "/track-order");
    expect(track).toHaveClass("storefront-primary-action");

    const keepShopping = screen.getByRole("link", {
      name: "Continue Shopping",
    });
    expect(keepShopping).toHaveAttribute("href", "/shop");
    expect(keepShopping).toHaveClass("storefront-secondary-action");
  });

  it("draws a success check that is decorative rather than announced", async () => {
    const { container } = renderConfirmation();
    await screen.findByText(TRACKING_ID);
    const check = container.querySelector(".storefront-success-check");
    expect(check).not.toBeNull();
    expect(check).toHaveAttribute("aria-hidden", "true");
    // The success is carried by text, never by the mark alone.
    expect(screen.getByText("Order placed successfully")).toBeInTheDocument();
  });

  it("no longer renders the stray decorative bar that produced the pink line", async () => {
    const { container } = renderConfirmation();
    await screen.findByText(TRACKING_ID);
    expect(container.querySelector(".storefront-state-mark")).toBeNull();
  });

  it("plays the check once and lands on the drawn state under reduced motion", () => {
    // Reduced motion is handled centrally in base.css, which collapses
    // duration and pins iteration-count. That only produces a finished check
    // if the animation ends drawn and holds -- hence forwards, no repeat,
    // and no animation-delay for the reduced-motion rule to miss.
    const block = STOREFRONT.slice(
      STOREFRONT.indexOf(".storefront-success-check circle {")
    ).slice(0, 900);
    expect(block).toMatch(/animation:[^;]*forwards/);
    expect(block).not.toMatch(/infinite|alternate/);
    expect(block).not.toMatch(/animation-delay/);
    expect(STOREFRONT).toMatch(
      /@keyframes storefront-success-tick \{[^}]*\}[\s\S]{0,120}stroke-dashoffset: 0;/
    );
  });

  it("states what happens next without promising contact or a delivery date", async () => {
    renderConfirmation();
    await screen.findByText(TRACKING_ID);
    expect(
      screen.getByRole("heading", { name: "What happens next" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Keep your Tracking ID to check your Order status\./)
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /You can track your Order at any time from Track Order\./
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Payment will be collected on delivery\./)
    ).toBeInTheDocument();
    // Nothing the shop has not committed to.
    expect(document.body.textContent).not.toMatch(
      /WhatsApp|call you|within \d|business day|estimated delivery/i
    );
  });

  it("keeps internal identifiers off the page", async () => {
    renderConfirmation();
    await screen.findByText(TRACKING_ID);
    expect(document.body.textContent).not.toMatch(
      /cash_on_delivery|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i
    );
    expect(document.body.textContent).not.toMatch(/\bSKU\b/);
  });
});
