import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import HeroCarousel from "../components/HeroCarousel.jsx";
import StorefrontFooter from "../components/StorefrontFooter.jsx";
import AdminWebsiteContentPage from "../pages/AdminWebsiteContentPage.jsx";
import StorefrontAboutPage from "../pages/StorefrontAboutPage.jsx";
import StorefrontPolicyPage from "../pages/StorefrontPolicyPage.jsx";
import * as adminContentApi from "../services/adminContentApi.js";
import * as storefrontApi from "../services/storefrontApi.js";

vi.mock("../services/adminContentApi.js", () => ({
  getHomepage: vi.fn(),
  saveHomepage: vi.fn(),
  getAbout: vi.fn(),
  saveAbout: vi.fn(),
  getPolicies: vi.fn(),
  getPolicy: vi.fn(),
  getPolicyVersion: vi.fn(),
  publishPolicy: vi.fn(),
  uploadContentImage: vi.fn(),
  removeContentImage: vi.fn(),
}));

vi.mock("../services/storefrontApi.js", () => ({
  getLanding: vi.fn(),
  getAboutContent: vi.fn(),
  getPolicyContent: vi.fn(),
  contentImageUrl: vi.fn((id, rendition) => `/content/${id}/${rendition}`),
  storefrontImageUrl: vi.fn((id, rendition) => `/catalog/${id}/${rendition}`),
}));

const shell = {
  categories: [],
  brands: [],
  storeDetails: null,
  publishedPolicySlugs: [],
};

describe("Website Content Gate 2–4 client behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storefrontApi.getLanding.mockResolvedValue(shell);
    adminContentApi.getHomepage.mockResolvedValue({ homepage: null });
    adminContentApi.getAbout.mockResolvedValue({ about: null });
    adminContentApi.getPolicy.mockImplementation((slug) =>
      Promise.resolve({ current: null, versions: [], slug })
    );
  });

  it("prefills unpublished Admin drafts without creating server content", async () => {
    render(<AdminWebsiteContentPage />);
    expect(await screen.findByDisplayValue("COSMIC BEAUTY")).toBeVisible();
    const panel = screen.getByRole("tabpanel", { name: "Homepage" });
    expect(screen.getByDisplayValue("SHOP NOW")).toBeVisible();
    expect(within(panel).getByText("Not published")).toBeVisible();
    expect(
      within(panel).getByRole("group", { name: "Homepage hero image" })
    ).toBeDisabled();
    expect(adminContentApi.saveHomepage).not.toHaveBeenCalled();
  });

  it("supports keyboard tabs while preserving dirty drafts", async () => {
    render(<AdminWebsiteContentPage />);
    const homepageTab = await screen.findByRole("tab", { name: "Homepage" });
    const panel = screen.getByRole("tabpanel", { name: "Homepage" });
    fireEvent.change(within(panel).getByLabelText(/Heading \(required\)/), {
      target: { value: "A local draft" },
    });
    fireEvent.keyDown(homepageTab, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "About" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    fireEvent.keyDown(screen.getByRole("tab", { name: "About" }), {
      key: "ArrowLeft",
    });
    expect(screen.getByDisplayValue("A local draft")).toBeVisible();
    expect(screen.getByText("Unsaved changes")).toBeVisible();
  });

  it("renders managed hero content without carousel semantics or controls", () => {
    render(
      <MemoryRouter>
        <HeroCarousel
          slides={[
            {
              slug: "catalog-product",
              name: "Product",
              primaryImage: { id: "catalog", version: 1, altText: "Catalog" },
            },
          ]}
          homepage={{
            kicker: "Curated",
            heading: "Managed heading",
            supportingText: "Managed copy",
            ctaLabel: "Learn more",
            ctaPath: "/about",
            version: 2,
            heroImage: { id: "content", altText: "Editorial beauty display" },
          }}
        />
      </MemoryRouter>
    );
    expect(
      screen.getByRole("heading", { name: "Managed heading" })
    ).toBeVisible();
    expect(
      screen.queryByRole("region", { roledescription: "carousel" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /hero slide/i })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Editorial beauty display" })
    ).toHaveAttribute("src", "/content/content/main");
  });

  it("keeps the exact intentional About fallback distinct from network failure", async () => {
    storefrontApi.getAboutContent.mockResolvedValue({ about: null });
    render(
      <MemoryRouter>
        <StorefrontAboutPage />
      </MemoryRouter>
    );
    expect(
      await screen.findByRole("heading", { name: "About Cosmic Beauty" })
    ).toBeVisible();
    expect(screen.getByText("Our story is coming soon.")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Continue Shopping" })
    ).toHaveAttribute("href", "/shop");
  });

  it("renders markup-looking policy bodies as text and never executable DOM", async () => {
    const body =
      '<script>window.hacked=true</script>\n<img src=x onerror="bad()">';
    storefrontApi.getPolicyContent.mockResolvedValue({
      policy: {
        slug: "privacy",
        version: 1,
        title: "Privacy Policy",
        body,
        createdAt: "2026-08-31T00:00:00.000Z",
      },
    });
    const { container } = render(
      <MemoryRouter>
        <StorefrontPolicyPage slug="privacy" fallbackTitle="Privacy Policy" />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(screen.getByText(/window\.hacked=true/)).toBeVisible()
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img[src='x']")).toBeNull();
    expect(screen.getByText(/<img src=x onerror=/)).toBeVisible();
  });

  it("shows only allow-listed published policy links supplied by the API", () => {
    render(
      <MemoryRouter>
        <StorefrontFooter
          publishedPolicySlugs={["delivery", "privacy"]}
          storeDetails={null}
        />
      </MemoryRouter>
    );
    expect(
      screen.getByRole("navigation", { name: "Legal policies" })
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Delivery" })).toHaveAttribute(
      "href",
      "/delivery-policy"
    );
    expect(screen.getByRole("link", { name: "Privacy" })).toHaveAttribute(
      "href",
      "/privacy-policy"
    );
    expect(
      screen.queryByRole("link", { name: "Terms" })
    ).not.toBeInTheDocument();
  });
});
