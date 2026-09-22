import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import StorefrontAboutPage from "../pages/StorefrontAboutPage.jsx";
import StorefrontPolicyPage from "../pages/StorefrontPolicyPage.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

vi.mock("../services/storefrontApi.js", () => ({
  getAboutContent: vi.fn(),
  getPolicyContent: vi.fn(),
}));

const read = (relative) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
const BASE = read("../styles/base.css");
const STOREFRONT = read("../styles/storefront.css");

function rule(css, selector) {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, `missing rule: ${selector}`).toBeGreaterThan(-1);
  const open = css.indexOf("{", start);
  return css.slice(open + 1, css.indexOf("}", open));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("storefront policy dates", () => {
  it.each(["delivery", "cancellation-refund", "terms"])(
    "hides the publication date for %s",
    async (slug) => {
      storefrontApi.getPolicyContent.mockResolvedValue({
        policy: {
          slug,
          title: "Policy",
          body: "Policy body",
          createdAt: "2026-08-31T00:00:00.000Z",
        },
      });
      const { container } = render(
        <MemoryRouter>
          <StorefrontPolicyPage slug={slug} fallbackTitle="Policy" />
        </MemoryRouter>
      );

      await screen.findByRole("heading", { name: "Policy" });
      expect(container.querySelector(".storefront-policy-date")).toBeNull();
    }
  );

  it("keeps the publication date on Privacy Policy", async () => {
    storefrontApi.getPolicyContent.mockResolvedValue({
      policy: {
        slug: "privacy",
        title: "Privacy Policy",
        body: "Policy body",
        createdAt: "2026-08-31T00:00:00.000Z",
      },
    });
    const { container } = render(
      <MemoryRouter>
        <StorefrontPolicyPage slug="privacy" fallbackTitle="Privacy Policy" />
      </MemoryRouter>
    );

    await screen.findByRole("heading", { name: "Privacy Policy" });
    const date = container.querySelector(".storefront-policy-date");
    expect(date).toHaveTextContent("Last updated");
    expect(date.querySelector("time")).toHaveAttribute(
      "datetime",
      "2026-08-31T00:00:00.000Z"
    );
  });
});

describe("storefront state actions", () => {
  it("keeps the About CTA quiet and ordinary state buttons primary", async () => {
    storefrontApi.getAboutContent.mockResolvedValue({ about: null });
    render(
      <MemoryRouter>
        <StorefrontAboutPage />
      </MemoryRouter>
    );

    expect(
      await screen.findByRole("button", { name: "Continue Shopping" })
    ).toHaveClass("storefront-secondary-action");
    expect(STOREFRONT).not.toMatch(/\.storefront-state button\s*\{/);
    expect(rule(STOREFRONT, ".storefront-secondary-action")).toMatch(
      /color:\s*var\(--action\);[\s\S]*background:\s*var\(--action-quiet-surface\);/
    );
    expect(
      rule(STOREFRONT, ".storefront-secondary-action:hover:not(:disabled)")
    ).toMatch(/background:\s*var\(--plum-100\);/);
    expect(rule(BASE, "button")).toMatch(
      /color:\s*var\(--action-text\);[\s\S]*background:\s*var\(--action\);/
    );
    expect(
      rule(
        BASE,
        ":where(a, button, input, select, textarea, summary, [tabindex]):focus-visible"
      )
    ).toMatch(/outline:\s*3px solid var\(--focus-ring\);/);
  });
});
