import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import StorefrontLayout from "../layouts/StorefrontLayout.jsx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HeroCarousel from "../components/HeroCarousel.jsx";
import StorefrontLandingPage from "../pages/StorefrontLandingPage.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

vi.mock("../services/storefrontApi.js", () => ({
  getLanding: vi.fn(),
  storefrontImageUrl: vi.fn(
    (id, rendition, version) =>
      `/api/storefront/images/${id}/${rendition}?v=${version}`
  ),
}));

const product = (index, overrides = {}) => ({
  slug: `product-${index}`,
  name: `Product ${index}`,
  brand: { name: "Moon Brand", slug: "moon-brand" },
  sellableMode: "simple",
  setType: "none",
  actionType: "add_to_cart",
  minimumRegularPriceCents: 3000,
  maximumRegularPriceCents: 3000,
  minimumPriceCents: 2500,
  maximumPriceCents: 2500,
  onSale: true,
  primaryImage: {
    id: `image-${index}`,
    version: 2,
    altText: `Product ${index}`,
  },
  ...overrides,
});

const landing = () => {
  const categories = [
    "Makeup",
    "Skincare",
    "Haircare",
    "Supplements",
    "Body Care",
  ].map((name, index) => ({
    name,
    slug: name.toLowerCase().replace(" ", "-"),
    parentSlug: null,
    displayOrder: index,
    representativeImage: {
      id: `category-${index}`,
      version: 1,
      altText: name,
    },
  }));
  categories.push({
    name: "Face",
    slug: "makeup-face",
    parentSlug: "makeup",
    displayOrder: 0,
    representativeImage: null,
  });
  const featuredProducts = Array.from({ length: 5 }, (_, index) =>
    product(index, index === 1 ? { actionType: "choose_options" } : {})
  );
  return {
    categories,
    brands: [{ name: "Moon Brand", slug: "moon-brand" }],
    featuredProducts,
    discoveryProducts: Array.from({ length: 10 }, (_, index) =>
      product(index + 10)
    ),
    heroSlides: Array.from({ length: 3 }, (_, index) => {
      const heroProduct = product(index + 20);
      return {
        slug: heroProduct.slug,
        name: heroProduct.name,
        primaryImage: heroProduct.primaryImage,
      };
    }),
    storeDetails: {
      supportEmail: "hello@example.test",
      businessPhone: "+9611000000",
      instagramUrl: "https://instagram.com/cosmic",
    },
  };
};

function renderLanding() {
  return render(
    <MemoryRouter>
      <Routes>
        <Route element={<StorefrontLayout />}>
          <Route path="/" element={<StorefrontLandingPage />} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  Element.prototype.scrollBy = vi.fn();
  storefrontApi.getLanding.mockResolvedValue(landing());
});

afterEach(() => {
  vi.useRealTimers();
});

describe("public landing page", () => {
  it("matches the approved section order and route contracts", async () => {
    renderLanding();
    // The shell ships no unapproved marketing claim.
    expect(screen.queryByText(/IMPORTED FROM THE U\.S\.A\./)).toBeNull();
    expect(screen.queryByText(/AUTHENTIC & GENUINE/i)).toBeNull();
    expect(
      await screen.findByRole("heading", { name: "SHOP BY CATEGORY" })
    ).toBeVisible();
    const headings = screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent);
    expect(headings).toEqual(
      expect.arrayContaining([
        "SHOP BY CATEGORY",
        "FEATURED PRODUCTS",
        "DISCOVER SOMETHING NEW",
        "Brands",
      ])
    );
    expect(
      screen.queryByRole("heading", { name: "ABOUT COSMIC BEAUTY" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "DM US ON INSTAGRAM" })
    ).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "SHOP NOW" })).toHaveAttribute(
      "href",
      "/shop"
    );
    expect(screen.getByRole("link", { name: "MAKEUP" })).toHaveAttribute(
      "href",
      "/shop?category=makeup"
    );
    expect(screen.getByRole("link", { name: "Moon Brand" })).toHaveAttribute(
      "href",
      "/shop?brand=moon-brand"
    );
    expect(
      screen.getAllByRole("link", { name: "Product 0" })[0]
    ).toHaveAttribute("href", "/products/product-0");
    expect(
      screen.getByRole("link", { name: "CHOOSE OPTIONS" })
    ).toHaveAttribute("href", "/products/product-1");
    expect(
      screen.getByRole("button", { name: /Add Product 0 to cart/ })
    ).toBeEnabled();
    expect(
      screen.getByRole("link", { name: "DM us on Instagram →" })
    ).toHaveAttribute("href", "https://instagram.com/cosmic");
  });

  it("uses safe versioned renditions and lazy-loads below-fold images", async () => {
    renderLanding();
    const categoryLink = await screen.findByRole("link", { name: "MAKEUP" });
    const categoryImage = categoryLink.querySelector("img");
    expect(categoryImage).toHaveAttribute("loading", "lazy");
    expect(storefrontApi.storefrontImageUrl).toHaveBeenCalledWith(
      "category-0",
      "thumbnail",
      1
    );
    expect(storefrontApi.storefrontImageUrl).toHaveBeenCalledWith(
      "image-20",
      "main",
      2
    );
    expect(screen.getByRole("img", { name: "Product 10" })).toHaveAttribute(
      "loading",
      "lazy"
    );
  });

  it("opens an accessible dynamic menu and restores focus on Escape", async () => {
    const user = userEvent.setup();
    renderLanding();
    const trigger = screen.getByRole("button", {
      name: "Open navigation menu",
    });
    await screen.findByRole("heading", { name: "SHOP BY CATEGORY" });
    await user.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Main navigation" });
    // Roots are collapsed disclosures now: a real catalogue is unreadable
    // rendered flat. Children appear once their root is expanded.
    const makeup = within(dialog).getByRole("button", { name: /Makeup/ });
    expect(makeup).toHaveAttribute("aria-expanded", "false");
    await user.click(makeup);
    expect(makeup).toHaveAttribute("aria-expanded", "true");
    expect(within(dialog).getByRole("link", { name: "Face" })).toHaveAttribute(
      "href",
      "/shop?category=makeup-face"
    );
    // Best Sellers was retired; no navigation may advertise a ranking.
    expect(
      within(dialog).queryByRole("link", { name: "Best Sellers" })
    ).toBeNull();
    expect(
      within(dialog).getByRole("link", { name: "New Arrivals" })
    ).toHaveAttribute("href", "/shop?sort=newest");
    // The label reads "About Us"; the route it reaches is still /about.
    expect(
      within(dialog).getByRole("link", { name: "About Us" })
    ).toHaveAttribute("href", "/about");
    // Track Order is promoted into the primary group for guest checkout.
    expect(
      within(dialog).getByRole("link", { name: "Track Order" })
    ).toHaveAttribute("href", "/track-order");
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe("");
    expect(trigger).toHaveFocus();
  });

  it("supports carousel controls without reshuffling loaded products", async () => {
    const user = userEvent.setup();
    renderLanding();
    await screen.findByRole("heading", { name: "DISCOVER SOMETHING NEW" });
    await user.click(screen.getByRole("button", { name: "Next products" }));
    expect(Element.prototype.scrollBy).toHaveBeenCalledTimes(1);
    expect(storefrontApi.getLanding).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Product 10")).toBeInTheDocument();
  });

  it("supports hero controls, indicators, keyboard arrows, and pointer swipes", async () => {
    const user = userEvent.setup();
    renderLanding();
    const carousel = await screen.findByRole("region", {
      name: "Cosmic Beauty highlights",
    });
    const indicators = screen.getAllByRole("button", {
      name: /Show hero slide/,
    });
    expect(indicators).toHaveLength(3);
    expect(indicators[0]).toHaveAttribute("aria-current", "true");

    await user.click(screen.getByRole("button", { name: "Next hero slide" }));
    expect(indicators[1]).toHaveAttribute("aria-current", "true");
    fireEvent.keyDown(carousel, { key: "ArrowRight" });
    expect(indicators[2]).toHaveAttribute("aria-current", "true");
    fireEvent.pointerDown(carousel.firstElementChild, {
      pointerId: 1,
      clientX: 200,
    });
    fireEvent.pointerUp(carousel.firstElementChild, {
      pointerId: 1,
      clientX: 100,
    });
    expect(indicators[0]).toHaveAttribute("aria-current", "true");
  });

  it("disables automatic carousel motion when reduced motion is requested", async () => {
    vi.useFakeTimers();
    window.matchMedia = vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    renderLanding();
    await vi.runAllTimersAsync();
    expect(Element.prototype.scrollBy).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("auto-advances the hero, pauses on interaction, and honors reduced motion", () => {
    vi.useFakeTimers();
    const slides = landing().heroSlides;
    const view = render(
      <MemoryRouter>
        <HeroCarousel slides={slides} />
      </MemoryRouter>
    );
    const indicators = screen.getAllByRole("button", {
      name: /Show hero slide/,
    });
    act(() => vi.advanceTimersByTime(7000));
    expect(indicators[1]).toHaveAttribute("aria-current", "true");
    fireEvent.mouseEnter(
      screen.getByRole("region", { name: "Cosmic Beauty highlights" })
    );
    act(() => vi.advanceTimersByTime(7000));
    expect(indicators[1]).toHaveAttribute("aria-current", "true");
    view.unmount();

    window.matchMedia = vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    render(
      <MemoryRouter>
        <HeroCarousel slides={slides} />
      </MemoryRouter>
    );
    const reducedIndicators = screen.getAllByRole("button", {
      name: /Show hero slide/,
    });
    act(() => vi.advanceTimersByTime(7000));
    expect(reducedIndicators[0]).toHaveAttribute("aria-current", "true");
  });

  it("omits the compact Instagram footer CTA when no URL is configured", async () => {
    storefrontApi.getLanding.mockResolvedValue({
      ...landing(),
      storeDetails: { ...landing().storeDetails, instagramUrl: null },
    });
    renderLanding();
    await screen.findByRole("heading", { name: "SHOP BY CATEGORY" });
    expect(
      screen.queryByRole("link", { name: "DM us on Instagram →" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Cosmic Beauty on Instagram" })
    ).not.toBeInTheDocument();
  });

  it("renders loading, error/retry, and empty states", async () => {
    let rejectRequest;
    storefrontApi.getLanding.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectRequest = reject;
      })
    );
    renderLanding();
    expect(screen.getByText("Curating the collection…")).toBeInTheDocument();
    rejectRequest(new Error("Temporary problem."));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Temporary problem."
    );
    storefrontApi.getLanding.mockResolvedValueOnce({
      ...landing(),
      categories: [],
      brands: [],
      featuredProducts: [],
      discoveryProducts: [],
    });
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.getByText("Categories are coming soon.")).toBeVisible()
    );
    expect(
      screen.getByText("Featured products are coming soon.")
    ).toBeVisible();
    expect(
      screen.getByText("Our brand collection is coming soon.")
    ).toBeVisible();
  });
});
