import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App.jsx";
import AdminProductsPage from "../pages/AdminProductsPage.jsx";
import { listProducts } from "../services/catalogApi.js";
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
          pageSize: 25,
        })
      )
    );
  });
});
