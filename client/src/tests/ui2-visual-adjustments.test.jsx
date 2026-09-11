import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CartProvider } from "../context/CartContext.jsx";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import StorefrontLayout from "../layouts/StorefrontLayout.jsx";
import StorefrontShopPage from "../pages/StorefrontShopPage.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

/**
 * Storefront visual adjustments: the script Shop title, Track Order moved
 * into the navbar action cluster, and the plum navbar.
 *
 * CSS is asserted as file text, the convention this repository already uses
 * for the design system, because jsdom does not apply the imported sheets.
 */

vi.mock("../services/storefrontApi.js", () => ({
  getLanding: vi.fn(),
  getProducts: vi.fn(),
  validateCart: vi.fn(),
  storefrontImageUrl: (id, rendition, version) =>
    `/images/${id}/${rendition}?v=${version}`,
}));

const read = (relative) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
const TOKENS = read("../styles/tokens.css").replaceAll("\r\n", "\n");
const STOREFRONT = read("../styles/storefront.css").replaceAll("\r\n", "\n");
const CONTRAST = read("../../scripts/checkContrast.js");

function rule(css, selector) {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, `missing rule: ${selector}`).toBeGreaterThan(-1);
  const open = css.indexOf("{", start);
  return css.slice(open + 1, css.indexOf("}", open));
}

const SHELL = {
  categories: [],
  brands: [],
  storeDetails: { instagramUrl: "https://instagram.com/example" },
  publishedPolicySlugs: ["delivery"],
};

const SHOP_RESPONSE = {
  products: [],
  pagination: { total: 0, page: 1, limit: 24, totalPages: 0 },
  filters: { categories: [], brands: [], priceRange: {} },
  appliedFilters: {
    q: "",
    category: null,
    brand: null,
    minPrice: "",
    maxPrice: "",
    sort: "recommended",
  },
  notice: null,
  storeDetails: null,
  publishedPolicySlugs: [],
};

function renderShop() {
  return render(
    <MemoryRouter initialEntries={["/shop"]}>
      <CartProvider>
        <Routes>
          <Route element={<StorefrontLayout />}>
            <Route path="/shop" element={<StorefrontShopPage />} />
          </Route>
        </Routes>
      </CartProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  storefrontApi.getLanding.mockResolvedValue(SHELL);
  storefrontApi.getProducts.mockResolvedValue(SHOP_RESPONSE);
  storefrontApi.validateCart.mockResolvedValue({
    items: [],
    subtotalCents: 0,
    allPurchasable: true,
  });
});

describe("Shop page script title", () => {
  it("shows only Cosmic Beauty while the heading still names the page", async () => {
    renderShop();
    const heading = await screen.findByRole("heading", { level: 1 });

    // Visible text is the brand alone.
    const visible = heading.querySelector(".storefront-shop-script");
    expect(visible).toHaveTextContent("Cosmic Beauty");
    expect(visible.textContent).not.toMatch(/SHOP/);
    // "Shop" is carried by the shared sr-only utility, never shown.
    const hidden = heading.querySelector(".storefront-sr-only");
    expect(hidden).toHaveTextContent("Shop");
    expect(heading.textContent.replace(/\s+/g, " ")).toBe(
      "Shop — Cosmic Beauty"
    );
    expect(screen.queryByRole("heading", { name: "SHOP" })).toBeNull();
  });

  it("keeps the kicker and the document title", async () => {
    renderShop();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.getByText("THE COLLECTION")).toBeVisible();
    expect(document.title).toBe("Shop · Cosmic Beauty");
  });

  it("styles the script within the constraints that keep it legible", () => {
    const script = rule(STOREFRONT, ".storefront-shop-script");
    expect(script).toMatch(/font-family:\s*var\(--font-script\)/);
    // Capitals and positive tracking both break a connected script.
    expect(script).toMatch(/text-transform:\s*none/);
    expect(script).toMatch(/letter-spacing:\s*var\(--tracking-normal\)/);
    // Room for the descenders, and a solid approved plum.
    expect(script).toMatch(/line-height:\s*1\.25/);
    expect(script).toMatch(/color:\s*var\(--action\)/);
    // Non-animated, and no effect that would make it read as a template.
    for (const banned of [
      /animation/,
      /transition/,
      /text-shadow/,
      /gradient/,
      /text-stroke/,
    ])
      expect(script).not.toMatch(banned);
  });

  it("uses the script face on that one line and nowhere else", () => {
    expect([...STOREFRONT.matchAll(/--font-script/g)]).toHaveLength(1);
    for (const [, block] of STOREFRONT.matchAll(
      /([^{}]*)\{[^{}]*--font-script[^{}]*\}/g
    ))
      expect(block).toContain(".storefront-shop-script");
  });
});

describe("Track Order in the navbar", () => {
  it("sits between Instagram and the cart, with the cart last", async () => {
    renderShop();
    await screen.findByRole("navigation", { name: "Main" });
    const actions = document.querySelector(".storefront-header-actions");

    const order = [...actions.children].map((node) => {
      if (node.classList.contains("storefront-track-link")) return "track";
      if (node.classList.contains("storefront-instagram-link"))
        return "instagram";
      if (node.classList.contains("storefront-cart-link")) return "cart";
      return "search";
    });
    /* No header search on Shop: the page has its own field, and two search
       affordances on one screen is one too many. The rest of the cluster
       keeps its order, with the cart last. */
    expect(order).toEqual(["instagram", "track", "cart"]);

    expect(
      within(actions).getByRole("button", { name: "Track Order" })
    ).toBeVisible();
  });

  it("drops Instagram before Track Order under horizontal pressure", () => {
    // The stated priority, made deterministic: Instagram yields at <=1023,
    // Track Order only below 768, where the drawer and footer carry it.
    // Anchored inside the shell section: an unrelated 767px block for the
    // editorial pages appears earlier in the file.
    const shell = STOREFRONT.indexOf("shell responsive ranges");
    expect(shell).toBeGreaterThan(-1);
    const tablet = STOREFRONT.indexOf("@media (max-width: 1023px)", shell);
    const mobile = STOREFRONT.indexOf("@media (max-width: 767px)", shell);
    expect(tablet).toBeGreaterThan(-1);
    expect(mobile).toBeGreaterThan(tablet);
    const tabletBlock = STOREFRONT.slice(tablet, mobile);
    expect(tabletBlock).toMatch(/\.storefront-instagram-link/);
    expect(tabletBlock).not.toMatch(/\.storefront-track-link/);
    expect(STOREFRONT.slice(mobile)).toMatch(/\.storefront-track-link/);
  });
});

describe("utility row", () => {
  it("does not render when no announcement content exists", async () => {
    renderShop();
    await screen.findByRole("navigation", { name: "Main" });
    expect(document.querySelector(".storefront-utility")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Utility" })).toBeNull();
  });

  it("renders when configured announcement content is supplied", () => {
    render(
      <MemoryRouter>
        <CartProvider>
          <div className="storefront-page">
            <StorefrontHeader announcement="Configured announcement" />
          </div>
        </CartProvider>
      </MemoryRouter>
    );
    expect(screen.getByText("Configured announcement")).toBeVisible();
    expect(document.querySelector(".storefront-utility")).not.toBeNull();
  });
});

describe("plum navbar", () => {
  it("declares the navbar role set in the storefront scope only", () => {
    const storefrontBlock = TOKENS.slice(TOKENS.indexOf("\n.storefront-page"));
    for (const token of [
      "--nav-surface",
      "--nav-text",
      "--nav-text-muted",
      "--nav-border",
      "--nav-hover-surface",
      "--nav-focus-ring",
    ]) {
      expect(storefrontBlock).toContain(token);
      // Declared once, and never at :root, so Admin inherits no plum bar.
      expect([...TOKENS.matchAll(new RegExp(`${token}:`, "g"))]).toHaveLength(
        1
      );
    }
    // The bar and the primary actions resolve to the same brand plum.
    expect(storefrontBlock).toContain("--nav-surface: var(--action)");
    expect(storefrontBlock).toContain("--action: #6f3155");
  });

  it("dresses the bar from those roles rather than literal colours", () => {
    const header = rule(STOREFRONT, ".storefront-header");
    expect(header).toMatch(/background:\s*var\(--nav-surface\)/);
    expect(header).toMatch(/border-bottom:\s*1px solid var\(--nav-border\)/);
    // Restrained: no gradient, no glass.
    expect(header).not.toMatch(/gradient/);
    expect(header).not.toMatch(/backdrop-filter/);
    expect(rule(STOREFRONT, ".storefront-wordmark")).toMatch(
      /color:\s*var\(--nav-text\)/
    );
    expect(rule(STOREFRONT, ".storefront-icon-button")).toMatch(
      /color:\s*var\(--nav-text\)/
    );
  });

  it("keeps the active state readable by more than colour", () => {
    const active = rule(STOREFRONT, ".storefront-nav-link.active");
    expect(active).toMatch(/font-weight:\s*var\(--weight-semibold\)/);
    expect(active).toMatch(/box-shadow:\s*inset 0 -2px 0 var\(--nav-text\)/);
  });

  it("gives the header its own high-contrast focus ring", () => {
    // --focus-ring is plum-500: 1.94:1 on the plum bar. Scoped override only,
    // so the rest of the application keeps the single shared ring.
    const focus = rule(
      STOREFRONT,
      ".storefront-header :focus-visible,\n.storefront-skip-link:focus-visible"
    );
    expect(focus).toMatch(/outline:\s*3px solid var\(--nav-focus-ring\)/);
  });

  it("keeps the skip link legible against the plum bar", () => {
    const skip = rule(STOREFRONT, ".storefront-skip-link");
    expect(skip).toMatch(/background:\s*var\(--cream-200\)/);
    expect(skip).toMatch(/color:\s*var\(--plum-900\)/);
  });

  it("inverts the cart badge so the count stays visible", () => {
    const badge = rule(STOREFRONT, ".storefront-cart-badge");
    expect(badge).toMatch(/background:\s*var\(--nav-badge-surface\)/);
    expect(badge).toMatch(/color:\s*var\(--nav-badge-text\)/);
  });

  it("leaves the dropdown and search panels on a light surface", () => {
    for (const selector of [
      ".storefront-nav-panel",
      ".storefront-search-panel",
    ])
      expect(rule(STOREFRONT, selector)).toMatch(
        /background:\s*var\(--surface\)/
      );
  });

  it("enforces the navbar pairs in the contrast checker", () => {
    for (const token of [
      "--nav-text",
      "--nav-text-muted",
      "--nav-focus-ring",
      "--nav-badge-text",
    ])
      expect(CONTRAST).toContain(token);
  });
});

describe("shell guarantees preserved", () => {
  it("keeps About Us, the cart and no account surface", async () => {
    renderShop();
    await screen.findByRole("navigation", { name: "Main" });
    for (const link of screen.getAllByRole("link", { name: "About Us" }))
      expect(link).toHaveAttribute("href", "/about");
    expect(screen.getByRole("button", { name: /^Cart, / })).toBeVisible();
    expect(document.body.textContent).not.toMatch(
      /log ?in|sign ?in|my account|order history/i
    );
  });
});
