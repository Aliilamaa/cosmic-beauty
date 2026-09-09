import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import CompleteLookEditor from "../components/CompleteLookEditor.jsx";
import AdminProductsPage from "../pages/AdminProductsPage.jsx";
import { getProduct, listProducts } from "../services/catalogApi.js";

vi.mock("../services/catalogApi.js", () => ({
  listProducts: vi.fn(),
  listCategories: vi.fn(async () => ({ categories: [] })),
  listBrands: vi.fn(async () => ({ brands: [] })),
  getProduct: vi.fn(),
  getProductActivationIssues: vi.fn(async () => ({ issues: [] })),
  createProduct: vi.fn(),
  updateProduct: vi.fn(),
  uploadProductImage: vi.fn(),
  productImageUrl: vi.fn(() => "/synthetic.webp"),
}));

/* Mirrors App.jsx's AdminProductsRoute: one route element for "", "new" and
   any real product id, so the list is never remounted by opening either
   drawer. Reimplemented here (rather than exported from App.jsx) because it
   is a few lines of routing glue, not the behaviour under test. */
function ProductsRouteResolver() {
  const params = useParams();
  const rest = params["*"] || "";
  return <AdminProductsPage drawerProductId={rest || null} />;
}

function renderProducts(initialPath) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/admin/products/*" element={<ProductsRouteResolver />} />
      </Routes>
    </MemoryRouter>
  );
}

function productFixture(overrides = {}) {
  return {
    id: "p1",
    name: "Existing Product",
    status: "draft",
    version: 1,
    quickFacts: [],
    images: [],
    completeLook: [],
    optionTypes: [],
    variants: [],
    setType: "none",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  listProducts.mockResolvedValue({
    products: [{ id: "p1", name: "Existing Product", status: "active" }],
    pagination: { page: 1, totalPages: 1, totalCount: 1 },
  });
});

it("New product opens as a drawer with the Products list visible behind it", async () => {
  const user = userEvent.setup();
  renderProducts("/admin/products");
  await screen.findByText("Existing Product");
  await user.click(screen.getByRole("link", { name: "New product" }));
  expect(
    await screen.findByRole("dialog", { name: "New product" })
  ).toBeInTheDocument();
  expect(screen.getByText("Existing Product")).toBeInTheDocument();
  expect(listProducts).toHaveBeenCalledTimes(1);
});

it("a direct deep link to /admin/products/new opens the drawer immediately", async () => {
  renderProducts("/admin/products/new");
  expect(
    await screen.findByRole("dialog", { name: "New product" })
  ).toBeInTheDocument();
  expect(await screen.findByText("Existing Product")).toBeInTheDocument();
});

it("closing the drawer returns to /admin/products without refetching the list", async () => {
  const user = userEvent.setup();
  renderProducts("/admin/products/new");
  await screen.findByRole("dialog", { name: "New product" });
  await waitFor(() => expect(listProducts).toHaveBeenCalledTimes(1));
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "New product" })
    ).not.toBeInTheDocument()
  );
  expect(screen.getByText("Existing Product")).toBeInTheDocument();
  // Same AdminProductsPage instance the whole time -- its initial list
  // fetch never re-ran.
  expect(listProducts).toHaveBeenCalledTimes(1);
});

it("Edit Product now also opens as a drawer over the Products list, with the correct status and lifecycle menu", async () => {
  getProduct.mockResolvedValue({ product: productFixture({ status: "draft" }) });
  renderProducts("/admin/products/p1");
  expect(
    await screen.findByRole("dialog", { name: "Existing Product" })
  ).toBeInTheDocument();
  // The list stayed mounted behind it -- two "Existing Product" matches now
  // exist (the dialog title and the list row), so this counts them rather
  // than asserting a single unambiguous match.
  await waitFor(() =>
    expect(screen.getAllByText("Existing Product")).toHaveLength(2)
  );
  expect(screen.getByText("Draft")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Product actions" })
  ).toBeInTheDocument();
});

it.each([
  ["draft", "Draft"],
  ["active", "Active"],
  ["archived", "Archived"],
])(
  "opens the Edit drawer for a %s product with the correct status badge",
  async (status, badgeText) => {
    getProduct.mockResolvedValue({ product: productFixture({ status }) });
    renderProducts("/admin/products/p1");
    await screen.findByRole("dialog", { name: "Existing Product" });
    expect(screen.getByText(badgeText)).toBeInTheDocument();
  }
);

it("the Product Editor no longer shows Low-stock threshold, Ingredients, How to Use, Warnings, a Last updated line, or Similar Products", async () => {
  renderProducts("/admin/products/new");
  await screen.findByRole("dialog", { name: "New product" });
  expect(screen.queryByLabelText("Low-stock threshold")).toBeNull();
  expect(screen.queryByLabelText(/ingredients/i)).toBeNull();
  expect(screen.queryByLabelText(/how to use/i)).toBeNull();
  expect(screen.queryByLabelText(/warnings/i)).toBeNull();
  expect(screen.queryByText(/last updated/i)).toBeNull();
  expect(screen.queryByText(/similar products/i)).toBeNull();
});

it("Escape inside a nested modal closes only the modal: the drawer stays mounted with its form state and scroll lock intact, and focus returns to the launcher", async () => {
  const user = userEvent.setup();
  renderProducts("/admin/products/new");
  const nameInput = await screen.findByLabelText("Name");
  await user.type(nameInput, "Dirty Draft");

  const mediaButton = screen.getByRole("button", { name: "Manage media" });
  await user.click(mediaButton);
  await screen.findByRole("dialog", { name: "Manage product media" });
  // Two overlays open: drawer + modal. Body stays locked either way.
  expect(document.body.style.overflow).toBe("hidden");

  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Manage product media" })
    ).not.toBeInTheDocument()
  );
  // The drawer -- and its dirty form state -- survived the sub-modal cycle.
  expect(
    screen.getByRole("dialog", { name: "New product" })
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Name")).toHaveValue("Dirty Draft");
  // One overlay (the drawer) is still open, so the lock has not released.
  expect(document.body.style.overflow).toBe("hidden");
  await waitFor(() => expect(mediaButton).toHaveFocus());

  // The form is dirty (see above), so Cancel routes through the same
  // unsaved-changes confirm DirtyRouteBlocker uses.
  vi.spyOn(window, "confirm").mockReturnValue(true);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "New product" })
    ).not.toBeInTheDocument()
  );
  expect(document.body.style.overflow).toBe("");
});

it("Complete the Look fetches at most 10 candidates, category first, via targeted queries -- never the full catalog", async () => {
  listProducts.mockImplementation(async ({ categoryId, brandId }) => {
    if (categoryId === "cat-1") {
      return {
        products: Array.from({ length: 10 }, (_, i) => ({
          id: `cat-${i}`,
          name: `Category match ${i}`,
          status: "active",
        })),
      };
    }
    if (brandId) return { products: [] };
    return { products: [] };
  });
  render(
    <CompleteLookEditor
      product={{ id: "origin", version: 1, completeLook: [] }}
      categoryId="cat-1"
      brandId="brand-1"
      onSave={vi.fn()}
    />
  );
  const addButtons = await screen.findAllByRole("button", {
    name: /^Add Category match/,
  });
  expect(addButtons).toHaveLength(10);
  // Category alone already filled 10, so brand is never queried.
  expect(listProducts).toHaveBeenCalledTimes(1);
  expect(listProducts).toHaveBeenCalledWith({
    categoryId: "cat-1",
    page: 1,
    pageSize: 10,
  });
});

it("Complete the Look falls back to brand, then to an unfiltered page, still capped at 10", async () => {
  listProducts.mockImplementation(async ({ categoryId, brandId }) => {
    if (categoryId) return { products: [{ id: "c1", name: "Cat pick", status: "active" }] };
    if (brandId)
      return {
        products: Array.from({ length: 12 }, (_, i) => ({
          id: `brand-${i}`,
          name: `Brand match ${i}`,
          status: "active",
        })),
      };
    return { products: [] };
  });
  render(
    <CompleteLookEditor
      product={{ id: "origin", version: 1, completeLook: [] }}
      categoryId="cat-1"
      brandId="brand-1"
      onSave={vi.fn()}
    />
  );
  const addButtons = await screen.findAllByRole("button", { name: /^Add/ });
  // 1 category match + up to 9 brand matches to fill the remainder = 10.
  expect(addButtons).toHaveLength(10);
  expect(listProducts).toHaveBeenCalledTimes(2);
});
