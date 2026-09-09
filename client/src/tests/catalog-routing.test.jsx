import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App.jsx";
import AdminProductsPage from "../pages/AdminProductsPage.jsx";
import { listProducts, productImageUrl } from "../services/catalogApi.js";
vi.mock("../services/authApi.js", () => ({
  restoreSession: vi.fn(async () => ({
    id: "u",
    name: "Staff",
    role: "staff",
  })),
  logout: vi.fn(),
  login: vi.fn(),
}));
vi.mock("../services/catalogApi.js", () => ({
  listProducts: vi.fn(async () => ({ products: [] })),
  listCategories: vi.fn(async () => ({ categories: [] })),
  listBrands: vi.fn(async () => ({ brands: [] })),
  productImageUrl: vi.fn(() => "/api/thumbnail.webp?v=4"),
}));
// The Admin top bar polls notifications; without this the unmocked request
// 401s and api.js correctly treats that as the session ending, logging the
// test out before it can assert anything.
vi.mock("../services/adminNotificationsApi.js", () => ({
  listNotifications: vi.fn(async () => ({
    notifications: [],
    unreadCount: 0,
  })),
  markNotificationRead: vi.fn(async () => ({})),
  markAllNotificationsRead: vi.fn(async () => ({ updated: 0 })),
}));
vi.mock("../services/inventoryApi.js", () => ({
  listInventory: vi.fn(async () => ({ inventory: [] })),
}));
describe("catalog routes", () => {
  beforeEach(() => vi.clearAllMocks());
  it.each([
    ["/admin/products", "Products"],
    ["/admin/categories", "Categories"],
    ["/admin/brands", "Brands"],
    ["/admin/inventory", "Inventory"],
  ])("allows authenticated Staff to open %s", async (path, heading) => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    );
    expect(
      await screen.findByRole("heading", { name: heading, level: 2 })
    ).toBeInTheDocument();
  });

  it("sends the approved product filters and resets pagination", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <AdminProductsPage />
      </MemoryRouter>
    );
    await user.selectOptions(screen.getByLabelText("Stock"), "sold_out");
    await user.selectOptions(screen.getByLabelText("Featured"), "true");
    await waitFor(() =>
      expect(listProducts).toHaveBeenCalledWith(
        expect.objectContaining({
          stockState: "sold_out",
          featured: "true",
          page: 1,
          pageSize: 10,
        })
      )
    );
  });

  it("announces product deletion after returning to the product list", async () => {
    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: "/admin/products",
            state: { message: "Product Mistake was permanently deleted." },
          },
        ]}
      >
        <AdminProductsPage />
      </MemoryRouter>
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Product Mistake was permanently deleted."
    );
  });

  it("shows only a rendition thumbnail and product name, never the internal slug", async () => {
    listProducts.mockResolvedValueOnce({
      products: [
        {
          id: "product-id",
          name: "Moon Cream",
          slug: "internal-moon-cream",
          status: "draft",
          primaryImage: { id: "image-id", version: 4, altText: "Jar" },
          imageCount: 1,
          variantCount: 0,
          availableQuantity: 0,
        },
        {
          id: "no-image-product-id",
          name: "Bare Serum",
          slug: "bare-serum",
          status: "draft",
          primaryImage: null,
          imageCount: 0,
          variantCount: 0,
          availableQuantity: 0,
        },
      ],
    });
    render(
      <MemoryRouter>
        <AdminProductsPage />
      </MemoryRouter>
    );

    const thumbnail = await screen.findByRole("img", { name: "Jar" });
    expect(thumbnail).toHaveAttribute("loading", "lazy");
    expect(productImageUrl).toHaveBeenCalledWith("image-id", "thumbnail", 4);
    expect(
      screen.queryByRole("img", { name: "No primary image for Moon Cream" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "No primary image for Bare Serum" })
    ).toBeVisible();
    expect(screen.queryByText("internal-moon-cream")).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("Name or SKU")).toBeVisible();
  });
});
