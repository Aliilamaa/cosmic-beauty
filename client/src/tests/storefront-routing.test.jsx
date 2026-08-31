import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

vi.mock("../services/storefrontApi.js", () => ({
  getLanding: vi.fn(),
  getAboutContent: vi.fn(),
  getPolicyContent: vi.fn(),
  validateCart: vi.fn(),
  getProducts: vi.fn(),
  storefrontImageUrl: vi.fn(),
}));

const shell = {
  categories: [{ name: "Makeup", slug: "makeup", parentSlug: null }],
  brands: [{ name: "Moon", slug: "moon" }],
  storeDetails: { supportEmail: "help@example.test" },
};

describe("public storefront route boundaries", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    storefrontApi.getLanding.mockResolvedValue(shell);
    storefrontApi.getAboutContent.mockResolvedValue({ about: null });
  });

  it.each([
    ["/about", "About Cosmic Beauty", "Our story is coming soon."],
    [
      "/missing-public-page",
      "Page not found",
      "The page you requested does not exist.",
    ],
  ])(
    "renders the intentional public contract for %s",
    async (path, title, message) => {
      render(
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      );
      expect(await screen.findByRole("heading", { name: title })).toBeVisible();
      expect(screen.getByText(message)).toBeVisible();
      expect(
        screen.getByRole("link", { name: "Continue Shopping" })
      ).toHaveAttribute("href", "/shop");
      expect(await screen.findByText("help@example.test")).toBeVisible();
    }
  );

  it("renders the real public Track Order route", async () => {
    render(
      <MemoryRouter initialEntries={["/track-order"]}>
        <App />
      </MemoryRouter>
    );
    expect(
      await screen.findByRole("heading", { name: "Track Your Order" })
    ).toBeVisible();
    expect(screen.getByLabelText("Tracking ID")).toBeRequired();
    expect(screen.getByLabelText("Phone number")).toBeRequired();
  });
});
