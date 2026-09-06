import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import BrandLogoGrid from "../components/BrandLogoGrid.jsx";
import { UNUSABLE_LOGOS, brandLogoUrl } from "../utils/brandLogos.js";

/* Real slugs whose committed asset is dark enough to read on cream. */
const DARK_LOGOS = [
  { slug: "the-ordinary", name: "The Ordinary" },
  { slug: "olaplex", name: "Olaplex" },
  { slug: "rare-beauty", name: "Rare Beauty" },
  { slug: "milk-makeup", name: "Milk Makeup" },
  { slug: "hourglass", name: "Hourglass" },
];

/* The relative path goes through a variable on purpose: Vite rewrites a
   literal `new URL("...", import.meta.url)` into an asset URL, which is
   not a file: URL and cannot be read from disk. */
const read = (relative) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const STOREFRONT = read("../styles/storefront.css");

function rule(selector) {
  const start = STOREFRONT.indexOf(`\n${selector} {`);
  expect(start, `missing rule: ${selector}`).toBeGreaterThan(-1);
  const open = STOREFRONT.indexOf("{", start);
  return STOREFRONT.slice(open + 1, STOREFRONT.indexOf("}", open));
}

describe("UI-3 brands — logos only", () => {
  it("reserves a box for each logo so the row does not reflow on load", () => {
    render(
      <MemoryRouter>
        <BrandLogoGrid
          brands={[{ slug: "the-ordinary", name: "The Ordinary" }]}
        />
      </MemoryRouter>
    );
    const logo = screen
      .getByRole("link", { name: "Shop The Ordinary" })
      .querySelector("img");
    expect(logo).toHaveAttribute("width", "120");
    expect(logo).toHaveAttribute("height", "30");
    expect(logo).toHaveAttribute("loading", "lazy");
  });

  it("has retired the written name-tile grid altogether", () => {
    expect(STOREFRONT).not.toContain(".storefront-brand-grid");
  });

  it("centres a short row instead of leaving empty grid cells", () => {
    for (const count of [1, 2, 3, 4]) {
      const { container, unmount } = render(
        <MemoryRouter>
          <BrandLogoGrid brands={DARK_LOGOS.slice(0, count)} />
        </MemoryRouter>
      );
      const list = container.querySelector(".storefront-brand-logos");
      expect(list).toHaveClass("is-compact-row");
      expect(list.querySelectorAll("li")).toHaveLength(count);
      unmount();
    }
  });

  it("keeps the responsive grid once there are more than four", () => {
    const { container } = render(
      <MemoryRouter>
        <BrandLogoGrid brands={DARK_LOGOS} />
      </MemoryRouter>
    );
    const list = container.querySelector(".storefront-brand-logos");
    expect(list).not.toHaveClass("is-compact-row");
    expect(list.querySelectorAll("li")).toHaveLength(DARK_LOGOS.length);
  });

  it("draws no plate behind a mark", () => {
    expect(rule(".storefront-brand-tile a:hover")).toMatch(
      /background:\s*none/
    );
    expect(rule(".storefront-brand-logos.is-compact-row")).toMatch(
      /justify-content:\s*center/
    );
  });

  it("withholds logos that cannot be read on ivory or are cut off", () => {
    // Established by rendering all 64 committed files on the row's own
    // cream, and by opening the doubtful ones at natural size.
    expect(brandLogoUrl("too-faced")).toBeNull(); // white mark
    expect(brandLogoUrl("maybelline")).toBeNull(); // white mark
    expect(brandLogoUrl("cosrx")).toBeNull(); // file ends at "COSR"
    expect(brandLogoUrl("natures-truth")).toBeNull(); // ends at "NATURE'S TRU"
    // Everything sound still resolves.
    expect(brandLogoUrl("the-ordinary")).toBeTruthy();
    expect(brandLogoUrl("olaplex")).toBeTruthy();
    // And an excluded brand is still reachable through the Shop filter.
    expect(UNUSABLE_LOGOS.has("too-faced")).toBe(true);
  });
});

describe("UI-4 shop", () => {
  it("announces the result count without painting it", () => {
    // The class keeps no box of its own; .storefront-sr-only does the hiding.
    const start = STOREFRONT.indexOf("\n.storefront-shop-count {");
    expect(start).toBe(-1);
  });

  it("keeps one product-image ratio across every surface", () => {
    expect(rule(".storefront-product-media")).toMatch(/aspect-ratio:\s*0\.86/);
    // The square override that made Shop disagree with Landing is gone.
    expect(STOREFRONT).not.toContain(
      ".storefront-shop-grid .storefront-product-media {"
    );
  });
});

describe("UI-6 checkout — Cash on Delivery is a statement", () => {
  it("drops the pointer cursor and hover response it inherited", () => {
    const single = rule(".storefront-choice-single");
    expect(single).toMatch(/cursor:\s*default/);
    const hover = rule(".storefront-choice-single:hover");
    expect(hover).toMatch(/background:\s*none/);
    // It must still sit later than the interactive rule it overrides.
    expect(
      STOREFRONT.indexOf(".storefront-choice-single:hover")
    ).toBeGreaterThan(STOREFRONT.indexOf(".storefront-choice:hover"));
  });

  it("styles the payment heading that actually exists", () => {
    expect(STOREFRONT).not.toContain(".storefront-checkout-payment legend");
    expect(rule(".storefront-checkout-payment h3")).toMatch(
      /font-weight:\s*700/
    );
  });
});

describe("Cross-phase token cleanup", () => {
  it("resolves the storefront plum to the approved lighter value only", () => {
    // The literal shadow that shipped a second plum is gone.
    expect(STOREFRONT).not.toMatch(/--storefront-plum:\s*#4a1539/);
    const tokens = read("../styles/tokens.css");
    expect(tokens).toContain("--action: #6f3155");
    expect(tokens).toContain("--storefront-plum: var(--action)");
  });

  it("leaves no stray pink literal and no hard-coded display font", () => {
    expect(STOREFRONT).not.toMatch(/#c271a2/i);
    expect(STOREFRONT).not.toMatch(/#9b5a8b/i);
    expect(STOREFRONT).not.toMatch(/Georgia,\s*serif/);
  });

  it("keeps the storefront free of decorative gradients and glass", () => {
    // One exception, and it is functional rather than decorative: the hero
    // wash that makes white copy legible over an arbitrary photograph. It
    // lives on .storefront-hero::before and nowhere else.
    const heroWashStart = STOREFRONT.indexOf(".storefront-hero::before");
    const mobileHero = STOREFRONT.indexOf("@media (max-width: 767px)");
    const allowed = (index) =>
      (index > heroWashStart && index < heroWashStart + 700) ||
      (index > mobileHero && index < mobileHero + 900);

    const stray = [];
    const pattern = /gradient\(/g;
    let match;
    while ((match = pattern.exec(STOREFRONT)))
      if (!allowed(match.index))
        stray.push(STOREFRONT.slice(match.index - 60, match.index + 20));
    expect(stray).toEqual([]);
    expect(STOREFRONT).not.toMatch(/backdrop-filter/);
  });
});
