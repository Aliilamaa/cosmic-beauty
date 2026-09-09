import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import AdminProductEditorPage from "../pages/AdminProductEditorPage.jsx";
import { RealtimeContext } from "../hooks/useRealtime.js";
import { getProduct } from "../services/catalogApi.js";

vi.mock("../services/catalogApi.js", () => ({
  listProducts: vi.fn(async () => ({ products: [] })),
  listCategories: vi.fn(async () => ({ categories: [] })),
  listBrands: vi.fn(async () => ({ brands: [] })),
  getProduct: vi.fn(),
  getProductActivationIssues: vi.fn(async () => ({ issues: [] })),
  createProduct: vi.fn(),
  updateProduct: vi.fn(),
  saveQuickFacts: vi.fn(),
  saveConfiguration: vi.fn(),
  saveCompleteLook: vi.fn(),
  saveSetConfiguration: vi.fn(),
  searchSetComponentSkus: vi.fn(async () => ({ items: [] })),
  transitionProduct: vi.fn(),
  archiveProductImage: vi.fn(),
  removeAllProductVariants: vi.fn(),
  deleteProduct: vi.fn(),
  deleteProductVariant: vi.fn(),
  restoreProductImage: vi.fn(),
  reorderProductImages: vi.fn(),
  replaceProductImage: vi.fn(),
  uploadProductImage: vi.fn(),
  updateProductVariant: vi.fn(),
  productImageUrl: vi.fn(() => "/synthetic.webp"),
}));

function productFixture(overrides = {}) {
  return {
    id: "product-id",
    name: "Product under edit",
    slug: "product-under-edit",
    brandId: null,
    categoryId: null,
    description: "Original description",
    basePriceCents: 1000,
    isFeatured: false,
    status: "draft",
    setType: "none",
    setComponents: [],
    version: 1,
    quickFacts: [],
    images: [],
    completeLook: [],
    optionTypes: [],
    variants: [],
    ...overrides,
  };
}

/* A fake RealtimeContext whose subscribe() records handlers by event type so
   the test can fire one directly -- the same boundary the real
   RealtimeProvider/adminRealtimeSocket engine has its own dedicated test
   for, so this test is free to focus purely on how the editor page reacts
   to a product.updated push for the product it has open. */
function fakeRealtime() {
  const handlers = new Map();
  return {
    subscribe(type, handler) {
      handlers.set(type, handler);
      return () => handlers.delete(type);
    },
    fire(type, event) {
      handlers.get(type)?.(event);
    },
  };
}

function renderEditor(realtime) {
  return render(
    <RealtimeContext.Provider value={realtime}>
      <MemoryRouter initialEntries={["/admin/products/product-id"]}>
        <Routes>
          <Route
            path="/admin/products/:id"
            element={<AdminProductEditorPage />}
          />
        </Routes>
      </MemoryRouter>
    </RealtimeContext.Provider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  getProduct.mockResolvedValue({ product: productFixture() });
});

it("shows a non-blocking notice on a remote update, without touching unsaved edits", async () => {
  const user = userEvent.setup();
  const realtime = fakeRealtime();
  renderEditor(realtime);

  const description = await screen.findByLabelText("Description");
  await user.clear(description);
  await user.type(description, "My in-progress edit");

  realtime.fire("product.updated", { entityId: "product-id" });

  expect(
    await screen.findByText("This product was updated elsewhere.", {
      exact: false,
    })
  ).toBeInTheDocument();
  // The notice appeared; nothing was silently reloaded underneath it.
  expect(getProduct).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText("Description")).toHaveValue(
    "My in-progress edit"
  );
});

it("ignores product.updated for a different product entirely", async () => {
  const realtime = fakeRealtime();
  renderEditor(realtime);
  await screen.findByLabelText("Description");

  realtime.fire("product.updated", { entityId: "some-other-product" });

  await waitFor(() =>
    expect(
      screen.queryByText("This product was updated elsewhere.", {
        exact: false,
      })
    ).toBeNull()
  );
});

it("Refresh latest data reloads the product while preserving the unsaved edit", async () => {
  const user = userEvent.setup();
  const realtime = fakeRealtime();
  renderEditor(realtime);

  const description = await screen.findByLabelText("Description");
  await user.clear(description);
  await user.type(description, "My in-progress edit");

  getProduct.mockResolvedValue({
    product: productFixture({ version: 2, name: "Renamed elsewhere" }),
  });
  realtime.fire("product.updated", { entityId: "product-id" });

  await user.click(
    await screen.findByRole("button", { name: "Refresh latest data" })
  );

  await waitFor(() => expect(getProduct).toHaveBeenCalledTimes(2));
  // The reload picked up the field nobody was editing...
  expect(await screen.findByText("Latest version loaded.", { exact: false }))
    .toBeInTheDocument();
  // ...while the field the user was mid-edit on was left alone.
  expect(screen.getByLabelText("Description")).toHaveValue(
    "My in-progress edit"
  );
  expect(
    screen.queryByText("This product was updated elsewhere.", {
      exact: false,
    })
  ).toBeNull();
});
