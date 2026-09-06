import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import HeroCarousel from "../components/HeroCarousel.jsx";
import { MAX_INLINE_ROOTS } from "../utils/storefrontNavigation.js";

/* The relative path goes through a variable on purpose: Vite rewrites a
   literal `new URL("...", import.meta.url)` into an asset URL, which is
   not a file: URL and cannot be read from disk. */
const read = (relative) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

vi.mock("../services/storefrontApi.js", () => ({
  contentImageUrl: (id, rendition, version) =>
    `/content/${id}/${rendition}?v=${version}`,
  storefrontImageUrl: (id, rendition, version) =>
    `/images/${id}/${rendition}?v=${version}`,
}));

const STOREFRONT = read("../styles/storefront.css").replaceAll("\r\n", "\n");

/** The declaration body of a rule, matched on its exact selector text. */
function rule(selector) {
  const start = STOREFRONT.indexOf(`\n${selector} {`);
  expect(start, `missing rule: ${selector}`).toBeGreaterThan(-1);
  const open = STOREFRONT.indexOf("{", start);
  return STOREFRONT.slice(open + 1, STOREFRONT.indexOf("}", open));
}

const slide = (index) => ({
  slug: `product-${index}`,
  name: `Product ${index}`,
  primaryImage: {
    id: `image-${index}`,
    version: 1,
    altText: `Product ${index} bottle`,
  },
});

function renderHero(props) {
  return render(
    <MemoryRouter>
      <HeroCarousel {...props} />
    </MemoryRouter>
  );
}

describe("UI-3 hero — one full-width image", () => {
  it("carries a wash dense enough for white copy on any photograph", () => {
    const wash = rule(".storefront-hero::before");
    expect(wash).toMatch(/position:\s*absolute/);
    expect(wash).toMatch(/inset:\s*0/);
    // It must never eat a click meant for the CTA behind it.
    expect(wash).toMatch(/pointer-events:\s*none/);
    // Over the hardest possible ground -- a white photograph -- white text
    // reaches 4.5:1 at 60% opacity. Every stop covering the copy column is
    // at or above that.
    const stops = [...wash.matchAll(/rgb\(35 16 39 \/ (\d+)%\)\s+(\d+)%/g)].map(
      (m) => [Number(m[1]), Number(m[2])]
    );
    const overCopy = stops.filter(([, position]) => position <= 48);
    expect(overCopy.length).toBeGreaterThan(1);
    for (const [opacity] of overCopy)
      expect(opacity).toBeGreaterThanOrEqual(60);
  });

  it("sets the copy in light ink, since it sits on the photograph", () => {
    expect(rule(".storefront-hero-content h1")).toMatch(
      /color:\s*var\(--nav-text\)/
    );
    expect(rule(".storefront-hero-content .storefront-kicker")).toMatch(
      /color:\s*var\(--cream-300\)/
    );
  });

  it("fills the hero with the image rather than fitting it into a column", () => {
    const art = rule(".storefront-hero-image");
    expect(art).toMatch(/object-fit:\s*cover/);
    // Slightly above centre, where a beauty photograph puts its subject.
    expect(art).toMatch(/object-position:\s*center 40%/);
    const box = rule(".storefront-hero-image,\n.storefront-hero-placeholder");
    expect(box).toMatch(/position:\s*absolute/);
    expect(box).toMatch(/inset:\s*0/);
  });

  it("lands the copy on the shared content container, not a hero-only inset", () => {
    const content = rule(".storefront-hero-content");
    expect(content).toMatch(/width:\s*min\(var\(--width-content\), 100%\)/);
    expect(content).toMatch(/margin-inline:\s*auto/);
  });

  it("has no rotation machinery left anywhere", () => {
    for (const gone of [
      "storefront-hero-carousel",
      "storefront-hero-viewport",
      "storefront-hero-track",
      "storefront-hero-slide",
      "storefront-hero-controls",
      "storefront-hero-indicators",
      "storefront-hero-pause",
    ])
      expect(STOREFRONT).not.toContain(gone);
  });

  it("stays one overlaid image at phone widths rather than stacking", () => {
    const mobile = STOREFRONT.slice(
      STOREFRONT.indexOf("@media (max-width: 767px)")
    );
    const hero = mobile.slice(
      mobile.indexOf(".storefront-hero {"),
      mobile.indexOf("}", mobile.indexOf(".storefront-hero {"))
    );
    // A stacked block was the phone treatment and is not wanted anywhere.
    expect(hero).not.toMatch(/grid-template-rows/);
    expect(hero).toMatch(/min-height/);
    // The wash turns vertical so it sits under centred copy.
    expect(mobile).toMatch(/linear-gradient\(\s*180deg/);
  });
});

describe("UI-3 hero — rendering", () => {
  it("renders one static image and no carousel controls", () => {
    renderHero({ slides: [slide(1), slide(2), slide(3)] });
    expect(document.querySelectorAll(".storefront-hero-image")).toHaveLength(1);
    for (const name of [
      /previous hero slide/i,
      /next hero slide/i,
      /show hero slide/i,
      /hero carousel/i,
    ])
      expect(screen.queryByRole("button", { name })).toBeNull();
    expect(
      document.querySelector("[aria-roledescription='carousel']")
    ).toBeNull();
  });

  it("treats the artwork as decorative beside the naming heading", () => {
    const { container } = renderHero({ slides: [slide(1)] });
    expect(container.querySelector(".storefront-hero-image")).toHaveAttribute(
      "alt",
      ""
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "COSMIC BEAUTY" })
    ).toBeInTheDocument();
  });

  it("uses the first hero product when no homepage image is configured", () => {
    const { container } = renderHero({ slides: [slide(7), slide(8)] });
    expect(container.querySelector(".storefront-hero-image")).toHaveAttribute(
      "src",
      "/images/image-7/main?v=1"
    );
  });

  it("falls back to a placeholder when there is no artwork at all", () => {
    const { container } = renderHero({ slides: [] });
    expect(container.querySelector(".storefront-hero-image")).toBeNull();
    expect(
      container.querySelector(".storefront-hero-placeholder")
    ).not.toBeNull();
    // The copy still stands on its own.
    expect(screen.getByRole("link", { name: "SHOP NOW" })).toHaveAttribute(
      "href",
      "/shop"
    );
  });
});

describe("UI-3 hero — managed mode", () => {
  it("prefers the configured image and survives a half-filled record", () => {
    const { container } = renderHero({
      slides: [slide(1)],
      homepage: {
        heroImage: { id: "hero-1", altText: "Spring edit" },
        version: 3,
        heading: "",
        ctaPath: "",
        ctaLabel: "",
      },
    });
    expect(container.querySelector(".storefront-managed-hero")).not.toBeNull();
    expect(container.querySelector(".storefront-hero-image")).toHaveAttribute(
      "src",
      "/content/hero-1/main?v=3"
    );
    // A record saved without a destination must not link to `undefined`.
    const cta = screen.getByRole("link");
    expect(cta).toHaveAttribute("href", "/shop");
    expect(cta).toHaveTextContent("SHOP NOW");
    expect(
      screen.getByRole("heading", { level: 1, name: "COSMIC BEAUTY" })
    ).toBeInTheDocument();
  });
});

describe("UI-3 header — the wordmark keeps its own space", () => {
  it("gives the two flanking tracks an equal, shrinkable share", () => {
    const inner = rule(".storefront-header-inner");
    // A bare `1fr` floors at its content, so a wide bar pushed the centre
    // track right and ran the last link through the wordmark.
    expect(inner).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\)/
    );
    expect(inner).not.toMatch(/grid-template-columns:\s*1fr auto 1fr/);
  });

  it("hands the middle range to the compact disclosure rather than squeezing", () => {
    // Measured against the longest configured root names, the full bar had
    // ~16px of clearance at 1280 and ~71px at the 1440 cap.
    expect(STOREFRONT).toContain("@media (max-width: 1439px)");
    expect(STOREFRONT).not.toContain("@media (max-width: 1279px)");
  });

  it("keeps the inline root budget at three", () => {
    expect(MAX_INLINE_ROOTS).toBe(3);
  });
});
