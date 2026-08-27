import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import CompleteLookEditor from "../components/CompleteLookEditor.jsx";
import ConfirmActionDialog from "../components/ConfirmActionDialog.jsx";
import ProductOptionsEditor from "../components/ProductOptionsEditor.jsx";
import ProductVariantEditor from "../components/ProductVariantEditor.jsx";
import QuickFactsEditor from "../components/QuickFactsEditor.jsx";
import AdminProductEditorPage from "../pages/AdminProductEditorPage.jsx";
import {
  calculateRegularPricePreview,
  dollarsToCents,
} from "../utils/catalogForm.js";
import {
  archiveProductImage,
  getProduct,
  getSimilarProducts,
  listBrands,
  listCategories,
  listProducts,
  saveConfiguration,
  saveCompleteLook,
  transitionProduct,
  updateProduct,
  uploadProductImage,
} from "../services/catalogApi.js";

vi.mock("../services/catalogApi.js", () => ({
  listProducts: vi.fn(async () => ({
    products: Array.from({ length: 8 }, (_, i) => ({
      id: `p${i}`,
      name: `Product ${i}`,
      status: "active",
    })),
  })),
  listCategories: vi.fn(),
  listBrands: vi.fn(),
  getProduct: vi.fn(),
  getSimilarProducts: vi.fn(),
  createProduct: vi.fn(),
  updateProduct: vi.fn(),
  saveQuickFacts: vi.fn(),
  saveConfiguration: vi.fn(),
  saveCompleteLook: vi.fn(),
  transitionProduct: vi.fn(),
  archiveProductImage: vi.fn(),
  restoreProductImage: vi.fn(),
  reorderProductImages: vi.fn(),
  replaceProductImage: vi.fn(),
  uploadProductImage: vi.fn(),
  productImageUrl: vi.fn(() => "/synthetic.webp"),
}));

beforeEach(() => {
  vi.clearAllMocks();
  listProducts.mockResolvedValue({
    products: Array.from({ length: 8 }, (_, index) => ({
      id: `p${index}`,
      name: `Product ${index}`,
      status: "active",
    })),
  });
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function productFixture(overrides = {}) {
  return {
    id: "product-id",
    name: "Product under edit",
    slug: "product-under-edit",
    brandId: null,
    categoryId: null,
    description: null,
    basePriceCents: 1000,
    isFeatured: false,
    status: "draft",
    version: 1,
    quickFacts: [],
    images: [],
    completeLook: [],
    optionTypes: [],
    variants: [],
    ...overrides,
  };
}

function renderProductPage() {
  return render(
    <MemoryRouter initialEntries={["/admin/products/product-id"]}>
      <Routes>
        <Route
          path="/admin/products/:id"
          element={<AdminProductEditorPage />}
        />
      </Routes>
    </MemoryRouter>
  );
}

it("shows initial product-image loading without flashing gallery empty states", async () => {
  const productRequest = deferred();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockReturnValue(productRequest.promise);
  renderProductPage();

  expect(screen.getByText("Loading product and images…")).toBeInTheDocument();
  expect(
    screen.queryByText("No active product images.")
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText("No archived product images.")
  ).not.toBeInTheDocument();

  productRequest.resolve({ product: productFixture() });
  expect(
    await screen.findByText("No active product images.")
  ).toBeInTheDocument();
  expect(screen.getByText("No archived product images.")).toBeInTheDocument();
});

it("shows a controlled initial-load failure and retries the current product", async () => {
  const user = userEvent.setup();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct
    .mockRejectedValueOnce(new Error("Product and images could not be loaded"))
    .mockResolvedValueOnce({ product: productFixture() });
  renderProductPage();

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Product and images could not be loaded"
  );
  expect(
    screen.queryByText("No active product images.")
  ).not.toBeInTheDocument();
  await user.click(
    screen.getByRole("button", { name: "Retry loading product" })
  );
  expect(
    await screen.findByText("No active product images.")
  ).toBeInTheDocument();
  expect(getProduct).toHaveBeenCalledTimes(2);
});

it("keeps upload success through authoritative refresh and restores image focus", async () => {
  const user = userEvent.setup();
  const uploadedImage = {
    id: "uploaded-image",
    version: 1,
    altText: "durable upload",
    displayOrder: 0,
    mainByteSize: 1000,
    thumbnailByteSize: 500,
    archivedAt: null,
    purgedAt: null,
  };
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct
    .mockResolvedValueOnce({ product: productFixture() })
    .mockResolvedValueOnce({
      product: productFixture({ version: 2, images: [uploadedImage] }),
    });
  uploadProductImage.mockResolvedValue({
    image: uploadedImage,
    productVersion: 2,
  });
  renderProductPage();

  await user.upload(
    await screen.findByLabelText("Upload images"),
    new File(["image"], "durable-upload.png", { type: "image/png" })
  );
  await user.click(
    screen.getByRole("button", { name: "Upload selected images" })
  );

  const status = screen.getByRole("status", {
    name: "Product image updates",
  });
  await waitFor(() =>
    expect(status).toHaveTextContent("Image uploaded successfully.")
  );
  expect(screen.getAllByText(/Image uploaded successfully/)).toHaveLength(1);
  const edit = await screen.findByRole("button", {
    name: "Edit alt text for durable upload",
  });
  await waitFor(() => expect(edit).toHaveFocus());
  expect(getProduct).toHaveBeenCalledTimes(2);
});

it("clears a stored image announcement during an unrelated product load", async () => {
  const user = userEvent.setup();
  const uploadedImage = {
    id: "uploaded-image",
    version: 1,
    altText: "cleared upload",
    displayOrder: 0,
    mainByteSize: 1000,
    thumbnailByteSize: 500,
    archivedAt: null,
    purgedAt: null,
  };
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct
    .mockResolvedValueOnce({ product: productFixture() })
    .mockResolvedValueOnce({
      product: productFixture({ version: 2, images: [uploadedImage] }),
    })
    .mockResolvedValueOnce({
      product: productFixture({ version: 3, images: [uploadedImage] }),
    });
  uploadProductImage.mockResolvedValue({
    image: uploadedImage,
    productVersion: 2,
  });
  updateProduct.mockResolvedValue({ product: { version: 3 } });
  renderProductPage();

  await user.upload(
    await screen.findByLabelText("Upload images"),
    new File(["image"], "cleared-upload.png", { type: "image/png" })
  );
  await user.click(
    screen.getByRole("button", { name: "Upload selected images" })
  );
  const imageStatus = screen.getByRole("status", {
    name: "Product image updates",
  });
  await waitFor(() =>
    expect(imageStatus).toHaveTextContent("Image uploaded successfully.")
  );

  await user.click(screen.getByRole("button", { name: "Save basics" }));
  await waitFor(() =>
    expect(
      screen.getByRole("status", { name: "Product image updates" })
    ).toBeEmptyDOMElement()
  );
  expect(await screen.findByText("Product basics saved.")).toBeInTheDocument();
});

it("offers only active, unpurged product images to variants", () => {
  render(
    <ProductVariantEditor
      optionTypes={[]}
      variants={[
        {
          id: "variant",
          sku: "DEFAULT",
          regularPriceCents: 1000,
          salePriceCents: null,
          lowStockThreshold: null,
          galleryImageId: null,
          isDefault: true,
          isActive: true,
          optionValueIds: [],
        },
      ]}
      images={[
        {
          id: "active",
          altText: "Active gallery image",
          archivedAt: null,
          purgedAt: null,
        },
        {
          id: "archived",
          altText: "Archived gallery image",
          archivedAt: "2026-08-01",
          purgedAt: null,
        },
        {
          id: "purged",
          altText: "Purged gallery image",
          archivedAt: null,
          purgedAt: "2026-08-02",
        },
      ]}
      setVariants={vi.fn()}
    />
  );
  const selector = screen.getByLabelText("Gallery image (optional)");
  expect(selector).toHaveTextContent("Active gallery image");
  expect(selector).not.toHaveTextContent("Archived gallery image");
  expect(selector).not.toHaveTextContent("Purged gallery image");
});

it("allows only one visible Default variant when no options exist", () => {
  render(
    <ProductVariantEditor
      optionTypes={[]}
      variants={[
        {
          sku: "DEFAULT",
          regularPriceCents: 1000,
          salePriceCents: null,
          lowStockThreshold: null,
          isDefault: true,
          optionValueIds: [],
        },
      ]}
      setVariants={vi.fn()}
    />
  );
  expect(screen.getByRole("button", { name: "Add variant" })).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Archive variant DEFAULT" })
  ).toBeDisabled();
});

it("reactivates visible-option variants without retaining the Default flag", async () => {
  const user = userEvent.setup(),
    setVariants = vi.fn();
  render(
    <ProductVariantEditor
      optionTypes={[
        {
          id: "type-id",
          name: "Shade",
          isActive: true,
          values: [{ id: "value-id", value: "Red", isActive: true }],
        },
      ]}
      variants={[
        {
          id: "variant-id",
          sku: "SHADE-SKU",
          regularPriceCents: 1000,
          salePriceCents: null,
          lowStockThreshold: null,
          isDefault: true,
          isActive: false,
          optionValueIds: [],
        },
      ]}
      setVariants={setVariants}
    />
  );
  await user.click(
    screen.getByRole("button", { name: "Reactivate variant SHADE-SKU" })
  );
  expect(setVariants).toHaveBeenCalledWith([
    expect.objectContaining({ isActive: true, isDefault: false }),
  ]);
});

it("prevents reactivating a second invisible Default variant", () => {
  render(
    <ProductVariantEditor
      optionTypes={[]}
      variants={[
        {
          id: "active",
          sku: "ACTIVE-DEFAULT",
          regularPriceCents: 1000,
          isDefault: true,
          isActive: true,
          optionValueIds: [],
        },
        {
          id: "archived",
          sku: "OLD-DEFAULT",
          regularPriceCents: 1000,
          isDefault: true,
          isActive: false,
          optionValueIds: [],
        },
      ]}
      setVariants={vi.fn()}
    />
  );
  expect(
    screen.getByRole("button", { name: "Reactivate variant OLD-DEFAULT" })
  ).toBeDisabled();
});

it("prevents adding or reactivating beyond 500 active variants", () => {
  const active = Array.from({ length: 500 }, (_unused, index) => ({
    id: `active-${index}`,
    sku: `ACTIVE-${index}`,
    regularPriceCents: 1000,
    isDefault: false,
    isActive: true,
    optionValueIds: [],
  }));
  const { container } = render(
      <ProductVariantEditor
        optionTypes={[
          { id: "type", name: "Shade", isActive: true, values: [] },
        ]}
        variants={[
          ...active,
          {
            id: "archived",
            sku: "ARCHIVED-501",
            regularPriceCents: 1000,
            isDefault: false,
            isActive: false,
            optionValueIds: [],
          },
        ]}
        setVariants={vi.fn()}
      />
    ),
    addButton = Array.from(container.getElementsByTagName("button")).find(
      (button) => button.textContent.trim() === "Add variant"
    ),
    reactivateButton = container.querySelector(
      'button[aria-label="Reactivate variant ARCHIVED-501"]'
    );
  expect(addButton).toBeDefined();
  expect(reactivateButton).not.toBeNull();
  expect(addButton).toBeDisabled();
  expect(reactivateButton).toBeDisabled();
});

it("clarifies option types and visibly nests their values", async () => {
  const user = userEvent.setup(),
    setOptionTypes = vi.fn();
  render(
    <ProductOptionsEditor
      optionTypes={[
        {
          id: "weight",
          name: "Weight",
          isActive: true,
          values: [
            { id: "300g", value: "300g", isActive: true },
            { id: "500g", value: "500g", isActive: true },
          ],
        },
      ]}
      setOptionTypes={setOptionTypes}
    />
  );

  expect(screen.getByLabelText("Option type")).toHaveAccessibleDescription(
    "Examples: Size, Shade, Weight, Flavor."
  );
  const values = screen.getByRole("region", {
    name: /values for weight/i,
  });
  expect(values).toHaveAccessibleDescription(
    "Examples: Small / Medium / Large, 300g / 500g, Red / Pink"
  );
  expect(within(values).getByText("Value 1")).toBeInTheDocument();
  expect(within(values).getByLabelText("Weight value 1")).toHaveValue("300g");
  expect(
    within(values).getByRole("button", { name: "Add value" })
  ).toBeEnabled();
  expect(
    within(values).getByRole("button", {
      name: "Move 300g up within Weight",
    })
  ).toBeDisabled();

  await user.click(
    within(values).getByRole("button", {
      name: "Move 300g down within Weight",
    })
  );
  expect(setOptionTypes).toHaveBeenCalledWith([
    expect.objectContaining({
      id: "weight",
      values: [
        expect.objectContaining({ id: "500g", displayOrder: 0 }),
        expect.objectContaining({ id: "300g", displayOrder: 1 }),
      ],
    }),
  ]);
});

it("groups variant option selectors with type-specific placeholders", () => {
  render(
    <ProductVariantEditor
      optionTypes={[
        {
          id: "weight",
          name: "Weight",
          isActive: true,
          values: [{ id: "300g", value: "300g", isActive: true }],
        },
      ]}
      variants={[
        {
          id: "variant",
          sku: "WEIGHT-300",
          regularPriceCents: 1000,
          salePriceCents: null,
          lowStockThreshold: null,
          isDefault: false,
          isActive: true,
          optionValueIds: [],
        },
      ]}
      setVariants={vi.fn()}
    />
  );

  const selections = screen.getByRole("group", { name: "Option selections" }),
    weight = within(selections).getByLabelText("Weight");
  expect(weight).toContainElement(
    within(weight).getByRole("option", { name: "Select Weight" })
  );
  expect(within(weight).getByRole("option", { name: "300g" })).toBeEnabled();
});

it("rejects non-plain, zero, unsafe, and over-precise USD prices", () => {
  expect(dollarsToCents("12.34")).toBe(1234);
  expect(dollarsToCents("0")).toBeNull();
  expect(dollarsToCents("1.239")).toBeNull();
  expect(dollarsToCents("1e2")).toBeNull();
  expect(dollarsToCents("21474836.47")).toBe(2147483647);
  expect(dollarsToCents("21474836.48")).toBeNull();
  expect(dollarsToCents("999999999999999999999")).toBeNull();
});

it("propagates an invalid price instead of retaining stale cents", async () => {
  const user = userEvent.setup(),
    setVariants = vi.fn();
  render(
    <ProductVariantEditor
      optionTypes={[]}
      variants={[
        {
          id: "variant-id",
          sku: "DEFAULT",
          regularPriceCents: 1000,
          salePriceCents: null,
          isDefault: true,
          isActive: true,
          optionValueIds: [],
        },
      ]}
      setVariants={setVariants}
    />
  );
  const price = screen.getByLabelText("Regular price for DEFAULT");
  await user.clear(price);
  await user.type(price, "1.239");
  expect(price).toHaveAttribute("aria-invalid", "true");
  expect(setVariants).toHaveBeenLastCalledWith([
    expect.objectContaining({ regularPriceCents: "1.239" }),
  ]);
});

it("blocks option and value reactivation at active lifecycle caps", () => {
  const setOptionTypes = vi.fn(),
    activeTypes = Array.from({ length: 5 }, (_value, index) => ({
      id: `active-type-${index}`,
      name: `Type ${index}`,
      isActive: true,
      values: [],
    }));
  const { rerender } = render(
    <ProductOptionsEditor
      optionTypes={[
        ...activeTypes,
        {
          id: "archived-type",
          name: "Archived type",
          isActive: false,
          values: [],
        },
      ]}
      setOptionTypes={setOptionTypes}
    />
  );
  expect(
    screen.getByRole("button", { name: "Reactivate option" })
  ).toBeDisabled();

  rerender(
    <ProductOptionsEditor
      optionTypes={[
        {
          id: "type",
          name: "Shade",
          isActive: true,
          values: [
            ...Array.from({ length: 100 }, (_value, index) => ({
              id: `active-value-${index}`,
              value: `Value ${index}`,
              isActive: true,
            })),
            {
              id: "archived-value",
              value: "Archived value",
              isActive: false,
            },
          ],
        },
      ]}
      setOptionTypes={setOptionTypes}
    />
  );
  expect(
    screen.getByRole("button", { name: "Reactivate value" })
  ).toBeDisabled();
});

it("turns the remaining variant into the managed Default when options are removed", async () => {
  const user = userEvent.setup();
  listCategories.mockResolvedValue({
    categories: [
      {
        id: "category-id",
        name: "Makeup",
        parentId: null,
        isActive: true,
      },
    ],
  });
  listBrands.mockResolvedValue({
    brands: [{ id: "brand-id", name: "Synthetic", isActive: true }],
  });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({
    product: {
      id: "product-id",
      name: "Synthetic lipstick",
      slug: "synthetic-lipstick",
      brandId: "brand-id",
      categoryId: "category-id",
      description: "Synthetic test product",
      ingredients: null,
      howToUse: null,
      warnings: null,
      isFeatured: false,
      status: "draft",
      version: 1,
      quickFacts: [],
      images: [],
      completeLook: [],
      optionTypes: [
        {
          id: "shade-type",
          name: "Shade",
          isActive: true,
          values: [{ id: "red-value", value: "Red", isActive: true }],
        },
      ],
      variants: [
        {
          id: "variant-id",
          sku: "SHADE-SKU",
          regularPriceCents: 1200,
          salePriceCents: null,
          lowStockThreshold: null,
          isDefault: false,
          isActive: true,
          optionValueIds: ["red-value"],
        },
      ],
    },
  });

  render(
    <MemoryRouter initialEntries={["/admin/products/product-id"]}>
      <Routes>
        <Route
          path="/admin/products/:id"
          element={<AdminProductEditorPage />}
        />
      </Routes>
    </MemoryRouter>
  );

  await user.click(
    await screen.findByRole("button", { name: "Archive option" })
  );
  expect(screen.getByText("Archived")).toBeInTheDocument();
  expect(
    screen.getByText(
      "No visible options. Exactly one active Default variant is required."
    )
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Add variant" })).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Archive variant SHADE-SKU" })
  ).toBeDisabled();
  expect(
    screen.queryByRole("combobox", { name: "Shade" })
  ).not.toBeInTheDocument();
});

it("shows Complete the Look loading before the initial eligible-empty state", async () => {
  const request = deferred();
  listProducts.mockReturnValueOnce(request.promise);
  render(
    <CompleteLookEditor
      product={{ id: "origin", version: 1, completeLook: [] }}
      onSave={vi.fn()}
    />
  );

  expect(screen.getByText("Loading eligible products…")).toBeInTheDocument();
  expect(
    screen.queryByText("No eligible products are available.")
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText("No eligible products match your search.")
  ).not.toBeInTheDocument();

  await waitFor(() => expect(listProducts).toHaveBeenCalledOnce());
  await act(async () => {
    request.resolve({ products: [] });
    await request.promise;
  });
  expect(
    await screen.findByText("No eligible products are available.")
  ).toBeInTheDocument();
});

it("exposes labelled Complete the Look lists, counter, status, and busy semantics", async () => {
  const request = deferred();
  listProducts.mockReturnValueOnce(request.promise);
  render(
    <CompleteLookEditor
      product={{
        id: "origin",
        version: 1,
        completeLook: [
          { id: "selected", name: "Selected companion", status: "active" },
        ],
      }}
      onSave={vi.fn()}
    />
  );

  expect(
    screen.getByRole("region", { name: /complete the look/i })
  ).toBeInTheDocument();
  expect(
    screen.getByRole("list", { name: "Selected order" })
  ).toBeInTheDocument();
  expect(screen.getByText("1 of 12 products selected")).toBeInTheDocument();
  const status = screen.getByRole("status", {
      name: "Complete the Look updates",
    }),
    results = screen.getByRole("region", {
      name: "Eligible product results",
    }),
    save = screen.getByRole("button", { name: "Save Complete the Look" });
  expect(status).toHaveAttribute("aria-live", "polite");
  expect(status).toHaveAttribute("aria-atomic", "true");
  expect(status).toHaveTextContent("Loading eligible products…");
  expect(results).toHaveAttribute("aria-busy", "true");
  expect(save).toHaveAttribute("type", "button");
  expect(save).toHaveAttribute("aria-busy", "false");

  await waitFor(() => expect(listProducts).toHaveBeenCalledOnce());
  await act(async () => {
    request.resolve({
      products: [
        { id: "selected", name: "Selected companion", status: "active" },
        { id: "available", name: "Available companion", status: "draft" },
      ],
    });
    await request.promise;
  });
  await waitFor(() => expect(results).toHaveAttribute("aria-busy", "false"));
  expect(status).toHaveTextContent("2 eligible products available.");
  expect(
    screen.getByRole("list", { name: "Eligible products" })
  ).toBeInTheDocument();
  const selected = screen.getByRole("button", {
      name: "Selected companion is selected",
    }),
    available = screen.getByRole("button", {
      name: "Add Available companion",
    });
  expect(selected).toBeDisabled();
  expect(selected).toHaveAttribute("type", "button");
  expect(
    screen.queryByRole("button", { name: "Add Selected companion" })
  ).not.toBeInTheDocument();
  expect(available).toHaveAttribute("type", "button");
  expect(screen.getByLabelText("Search products to add")).toHaveAttribute(
    "type",
    "search"
  );
});

it("focuses the next Add, then previous Add, then the new Remove control", async () => {
  const user = userEvent.setup();
  listProducts.mockResolvedValueOnce({
    products: [
      { id: "a", name: "Candidate A", status: "active" },
      { id: "b", name: "Candidate B", status: "draft" },
      { id: "c", name: "Candidate C", status: "active" },
    ],
  });
  render(
    <CompleteLookEditor
      product={{ id: "origin", version: 1, completeLook: [] }}
      onSave={vi.fn()}
    />
  );

  await user.click(
    await screen.findByRole("button", { name: "Add Candidate B" })
  );
  const nextAdd = screen.getByRole("button", { name: "Add Candidate C" });
  await waitFor(() => expect(nextAdd).toHaveFocus());
  expect(
    screen.getByRole("status", { name: "Complete the Look updates" })
  ).toHaveTextContent("Added Candidate B. 1 of 12 products selected.");

  await user.click(screen.getByRole("button", { name: "Add Candidate C" }));
  const previousAdd = screen.getByRole("button", { name: "Add Candidate A" });
  await waitFor(() => expect(previousAdd).toHaveFocus());

  await user.click(screen.getByRole("button", { name: "Add Candidate A" }));
  const newRemove = screen.getByRole("button", {
    name: "Remove Candidate A",
  });
  await waitFor(() => expect(newRemove).toHaveFocus());
});

it("retries a failed Complete the Look search using the current search", async () => {
  const user = userEvent.setup();
  listProducts
    .mockResolvedValueOnce({ products: [] })
    .mockRejectedValueOnce(new Error("Internal candidate failure"))
    .mockResolvedValueOnce({
      products: [{ id: "recovered", name: "Recovered", status: "active" }],
    });
  render(
    <CompleteLookEditor
      product={{ id: "origin", version: 1, completeLook: [] }}
      onSave={vi.fn()}
    />
  );

  await screen.findByText("No eligible products are available.");
  await user.type(screen.getByLabelText("Search products to add"), "rose");
  expect(screen.getByText("Loading eligible products…")).toBeInTheDocument();
  expect(
    await screen.findByText("Eligible products could not be loaded.")
  ).toBeInTheDocument();
  expect(
    screen.queryByText("Internal candidate failure")
  ).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(screen.getByText("Loading eligible products…")).toBeInTheDocument();
  expect(
    await screen.findByRole("button", { name: "Add Recovered" })
  ).toBeEnabled();
  expect(listProducts).toHaveBeenLastCalledWith({
    search: "rose",
    page: 1,
    pageSize: 100,
  });
});

it("moves Retry focus only after an explicit Retry outcome", async () => {
  const user = userEvent.setup();
  listProducts
    .mockRejectedValueOnce(new Error("Initial failure"))
    .mockRejectedValueOnce(new Error("Retry failure"))
    .mockResolvedValueOnce({
      products: [
        { id: "recovered", name: "Recovered focus", status: "active" },
      ],
    });
  render(
    <CompleteLookEditor
      product={{ id: "origin", version: 1, completeLook: [] }}
      onSave={vi.fn()}
    />
  );

  const search = screen.getByLabelText("Search products to add");
  search.focus();
  await screen.findByText("Eligible products could not be loaded.");
  expect(search).toHaveFocus();

  await user.click(screen.getByRole("button", { name: "Retry" }));
  const retry = await screen.findByRole("button", { name: "Retry" });
  await waitFor(() => expect(retry).toHaveFocus());

  await user.click(retry);
  const recoveredAdd = await screen.findByRole("button", {
    name: "Add Recovered focus",
  });
  await waitFor(() => expect(recoveredAdd).toHaveFocus());
});

it("returns Retry focus to Search when recovery has no matches", async () => {
  const user = userEvent.setup();
  listProducts
    .mockRejectedValueOnce(new Error("Initial failure"))
    .mockResolvedValueOnce({ products: [] });
  render(
    <CompleteLookEditor
      product={{ id: "origin", version: 1, completeLook: [] }}
      onSave={vi.fn()}
    />
  );

  await screen.findByText("Eligible products could not be loaded.");
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("No eligible products are available.");
  const search = screen.getByLabelText("Search products to add");
  await waitFor(() => expect(search).toHaveFocus());
});

it("distinguishes a filtered Complete the Look search with no matches", async () => {
  const user = userEvent.setup();
  listProducts
    .mockResolvedValueOnce({
      products: [{ id: "available", name: "Available", status: "active" }],
    })
    .mockResolvedValueOnce({ products: [] });
  render(
    <CompleteLookEditor
      product={{ id: "origin", version: 1, completeLook: [] }}
      onSave={vi.fn()}
    />
  );

  await screen.findByRole("button", { name: "Add Available" });
  await user.type(screen.getByLabelText("Search products to add"), "missing");
  expect(screen.getByText("Loading eligible products…")).toBeInTheDocument();
  expect(
    screen.queryByText("No eligible products match your search.")
  ).not.toBeInTheDocument();
  expect(
    await screen.findByText("No eligible products match your search.")
  ).toBeInTheDocument();
});

it("does not let stale Complete the Look responses replace current search results", async () => {
  const user = userEvent.setup(),
    older = deferred(),
    current = deferred();
  listProducts
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(current.promise);
  render(
    <CompleteLookEditor
      product={{ id: "origin", version: 1, completeLook: [] }}
      onSave={vi.fn()}
    />
  );

  await waitFor(() => expect(listProducts).toHaveBeenCalledOnce());
  const search = screen.getByLabelText("Search products to add");
  await user.type(search, "new");
  await waitFor(() => expect(listProducts).toHaveBeenCalledTimes(2));
  await act(async () => {
    current.resolve({
      products: [{ id: "new", name: "Current result", status: "active" }],
    });
    await current.promise;
  });
  expect(
    await screen.findByRole("button", { name: "Add Current result" })
  ).toBeEnabled();

  await act(async () => {
    older.resolve({
      products: [{ id: "old", name: "Stale result", status: "active" }],
    });
    await older.promise;
  });
  expect(
    screen.queryByRole("button", { name: "Add Stale result" })
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Add Current result" })
  ).toBeEnabled();
  expect(search).toHaveFocus();
  expect(
    screen.getByRole("status", { name: "Complete the Look updates" })
  ).toHaveTextContent("1 eligible product available.");
});

it("preserves Complete the Look order, search, and saving through candidate failure", async () => {
  const user = userEvent.setup(),
    candidateRequest = deferred(),
    onSave = vi.fn().mockResolvedValue(undefined);
  listProducts
    .mockResolvedValueOnce({ products: [] })
    .mockReturnValueOnce(candidateRequest.promise);
  render(
    <CompleteLookEditor
      product={{
        id: "origin",
        version: 1,
        completeLook: [
          { id: "alpha", name: "Alpha", status: "active" },
          { id: "beta", name: "Beta", status: "draft" },
        ],
      }}
      onSave={onSave}
    />
  );

  await screen.findByText("No eligible products are available.");
  const search = screen.getByLabelText("Search products to add");
  await user.type(search, "preserved search");
  expect(screen.getByText("Loading eligible products…")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Move Beta up" }));
  await user.click(
    screen.getByRole("button", { name: "Save Complete the Look" })
  );
  expect(onSave).toHaveBeenCalledWith(["beta", "alpha"]);
  expect(search).toHaveValue("preserved search");
  expect(screen.getByText("Loading eligible products…")).toBeInTheDocument();

  await waitFor(() => expect(listProducts).toHaveBeenCalledTimes(2));
  await act(async () => {
    candidateRequest.reject(new Error("Candidate request failed"));
    await candidateRequest.promise.catch(() => {});
  });
  expect(
    await screen.findByText("Eligible products could not be loaded.")
  ).toBeInTheDocument();
  expect(search).toHaveValue("preserved search");
  expect(screen.getByRole("button", { name: "Move Beta up" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Remove Alpha" })).toBeEnabled();
});

it("allows Draft and Active targets but not new Archived targets", async () => {
  const user = userEvent.setup();
  listProducts.mockResolvedValueOnce({
    products: [
      { id: "origin", name: "Origin", status: "active" },
      { id: "draft", name: "Draft companion", status: "draft" },
      { id: "active", name: "Active companion", status: "active" },
      { id: "archived", name: "Archived companion", status: "archived" },
    ],
  });
  render(
    <CompleteLookEditor
      product={{ id: "origin", version: 1, completeLook: [] }}
      onSave={vi.fn()}
    />
  );

  await user.click(
    await screen.findByRole("button", { name: "Add Draft companion" })
  );
  await user.click(
    screen.getByRole("button", { name: "Add Active companion" })
  );
  expect(screen.getByText("(2/12)")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Add Archived companion" })
  ).not.toBeInTheDocument();
});

it("keeps validation errors and selections when candidate search later succeeds", async () => {
  const user = userEvent.setup(),
    onSave = vi
      .fn()
      .mockRejectedValue(new Error("Selection validation failed"));
  listProducts.mockResolvedValueOnce({ products: [] }).mockResolvedValueOnce({
    products: [{ id: "fresh", name: "Fresh result", status: "active" }],
  });
  render(
    <CompleteLookEditor
      product={{
        id: "origin",
        version: 1,
        completeLook: [
          { id: "retained", name: "Retained selection", status: "active" },
        ],
      }}
      onSave={onSave}
    />
  );

  await screen.findByText("No eligible products are available.");
  await user.click(
    screen.getByRole("button", { name: "Save Complete the Look" })
  );
  expect(
    await screen.findByText("Selection validation failed")
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Remove Retained selection" })
  ).toBeEnabled();

  await user.type(screen.getByLabelText("Search products to add"), "fresh");
  expect(
    await screen.findByRole("button", { name: "Add Fresh result" })
  ).toBeEnabled();
  expect(screen.getByText("Selection validation failed")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Remove Retained selection" })
  ).toBeEnabled();
});

it("restores logical focus after Remove and reorder actions", async () => {
  const user = userEvent.setup();
  listProducts.mockResolvedValueOnce({
    products: [
      { id: "alpha", name: "Alpha", status: "active" },
      { id: "beta", name: "Beta", status: "active" },
    ],
  });
  render(
    <CompleteLookEditor
      product={{
        id: "origin",
        version: 1,
        completeLook: [
          { id: "alpha", name: "Alpha", status: "active" },
          { id: "beta", name: "Beta", status: "active" },
        ],
      }}
      onSave={vi.fn()}
    />
  );

  await screen.findByRole("button", { name: "Alpha is selected" });
  await user.click(screen.getByRole("button", { name: "Move Beta up" }));
  const survivingReorder = screen.getByRole("button", {
    name: "Move Beta down",
  });
  await waitFor(() => expect(survivingReorder).toHaveFocus());
  expect(
    screen.getByRole("status", { name: "Complete the Look updates" })
  ).toHaveTextContent("Moved Beta up.");

  await user.click(screen.getByRole("button", { name: "Remove Beta" }));
  const reenabledAdd = screen.getByRole("button", { name: "Add Beta" });
  await waitFor(() => expect(reenabledAdd).toHaveFocus());
  expect(
    screen.getByRole("status", { name: "Complete the Look updates" })
  ).toHaveTextContent("Removed Beta. 1 of 12 products selected.");
});

it("uses native Space and Enter activation for Complete the Look actions", async () => {
  const user = userEvent.setup();
  listProducts.mockResolvedValueOnce({
    products: [
      { id: "alpha", name: "Keyboard Alpha", status: "active" },
      { id: "beta", name: "Keyboard Beta", status: "active" },
    ],
  });
  render(
    <CompleteLookEditor
      product={{ id: "origin", version: 1, completeLook: [] }}
      onSave={vi.fn()}
    />
  );

  const addAlpha = await screen.findByRole("button", {
    name: "Add Keyboard Alpha",
  });
  addAlpha.focus();
  await user.keyboard("[Space]");
  const keyboardNextAdd = screen.getByRole("button", {
    name: "Add Keyboard Beta",
  });
  await waitFor(() => expect(keyboardNextAdd).toHaveFocus());

  const removeAlpha = screen.getByRole("button", {
    name: "Remove Keyboard Alpha",
  });
  removeAlpha.focus();
  await user.keyboard("[Enter]");
  const keyboardReenabledAdd = screen.getByRole("button", {
    name: "Add Keyboard Alpha",
  });
  await waitFor(() => expect(keyboardReenabledAdd).toHaveFocus());
});

it("keeps Search available while Save is busy and restores failed-Save focus", async () => {
  const user = userEvent.setup(),
    saveRequest = deferred(),
    onSave = vi.fn().mockReturnValue(saveRequest.promise);
  listProducts.mockResolvedValueOnce({ products: [] });
  render(
    <CompleteLookEditor
      product={{
        id: "origin",
        version: 1,
        completeLook: [{ id: "alpha", name: "Alpha", status: "active" }],
      }}
      onSave={onSave}
    />
  );

  await screen.findByText("No eligible products are available.");
  await user.click(
    screen.getByRole("button", { name: "Save Complete the Look" })
  );
  const saving = screen.getByRole("button", { name: "Saving…" }),
    search = screen.getByLabelText("Search products to add");
  expect(saving).toHaveAttribute("aria-busy", "true");
  expect(saving).toBeDisabled();
  expect(search).toBeEnabled();

  await act(async () => {
    saveRequest.reject(new Error("Save validation failed"));
    await saveRequest.promise.catch(() => {});
  });
  const save = await screen.findByRole("button", {
    name: "Save Complete the Look",
  });
  expect(save).toHaveAttribute("aria-busy", "false");
  await waitFor(() => expect(save).toHaveFocus());
  expect(screen.getByRole("alert")).toHaveTextContent("Save validation failed");
});

it("prevents duplicate Complete the Look adds and saves while search stays usable", async () => {
  const user = userEvent.setup(),
    saveRequest = deferred(),
    onSave = vi.fn().mockReturnValue(saveRequest.promise);
  listProducts.mockResolvedValue({
    products: [{ id: "one", name: "Product one", status: "active" }],
  });
  render(
    <CompleteLookEditor
      product={{ id: "origin", version: 1, completeLook: [] }}
      onSave={onSave}
    />
  );

  const add = await screen.findByRole("button", { name: "Add Product one" });
  await user.click(add);
  expect(add).toBeDisabled();
  await user.click(add);
  expect(screen.getByText("(1/12)")).toBeInTheDocument();

  await user.click(
    screen.getByRole("button", { name: "Save Complete the Look" })
  );
  const saving = screen.getByRole("button", { name: "Saving…" });
  expect(saving).toBeDisabled();
  await user.click(saving);
  expect(onSave).toHaveBeenCalledOnce();
  const search = screen.getByLabelText("Search products to add");
  expect(search).toBeEnabled();
  await user.type(search, "still usable");
  expect(search).toHaveValue("still usable");

  await act(async () => {
    saveRequest.resolve();
    await saveRequest.promise;
  });
});

it("allows twelve Complete the Look selections and prevents a thirteenth", async () => {
  const user = userEvent.setup();
  listProducts.mockResolvedValueOnce({
    products: Array.from({ length: 13 }, (_, index) => ({
      id: `candidate-${index + 1}`,
      name: `Candidate ${index + 1}`,
      status: index === 11 ? "draft" : "active",
    })),
  });
  render(
    <CompleteLookEditor
      product={{ id: "origin", version: 1, completeLook: [] }}
      onSave={vi.fn()}
    />
  );

  const addButtons = await screen.findAllByRole("button", {
    name: /^Add Candidate/,
  });
  for (const button of addButtons.slice(0, 12)) await user.click(button);
  expect(screen.getByText("(12/12)")).toBeInTheDocument();
  expect(addButtons[12]).toBeDisabled();
  expect(
    screen.getByRole("status", { name: "Complete the Look updates" })
  ).toHaveTextContent(
    "Added Candidate 12. 12 of 12 products selected. Maximum reached."
  );
});

it("limits Quick Facts to twenty and saves their reordered display order", async () => {
  const user = userEvent.setup(),
    onSave = vi.fn().mockResolvedValue(undefined),
    facts = Array.from({ length: 20 }, (_, index) => ({
      id: `fact-${index}`,
      label: `Fact ${index + 1}`,
      value: `Value ${index + 1}`,
    }));
  render(<QuickFactsEditor facts={facts} onSave={onSave} />);

  expect(screen.getByRole("button", { name: "Add fact" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Move fact 2 up" }));
  await user.click(screen.getByRole("button", { name: "Save Quick Facts" }));

  expect(onSave).toHaveBeenCalledWith(
    expect.arrayContaining([
      expect.objectContaining({ id: "fact-1", displayOrder: 0 }),
      expect.objectContaining({ id: "fact-0", displayOrder: 1 }),
    ])
  );
});

it("keeps an archived Complete the Look selection visible so it can be removed", async () => {
  const user = userEvent.setup(),
    onSave = vi.fn().mockResolvedValue(undefined);
  listProducts.mockResolvedValue({
    products: [
      { id: "origin", name: "Origin", status: "active" },
      { id: "archived", name: "Archived companion", status: "archived" },
      { id: "active", name: "Active companion", status: "active" },
    ],
  });

  render(
    <CompleteLookEditor
      product={{
        id: "origin",
        version: 1,
        completeLook: [
          { id: "archived", name: "Archived companion", status: "archived" },
        ],
      }}
      onSave={onSave}
    />
  );

  const archived = await screen.findByRole("button", {
    name: /remove archived companion/i,
  });
  expect(archived).toBeEnabled();
  await user.click(archived);
  const search = screen.getByLabelText("Search products to add");
  await waitFor(() => expect(search).toHaveFocus());
  await user.click(
    screen.getByRole("button", { name: "Save Complete the Look" })
  );
  expect(onSave).toHaveBeenCalledWith([]);
});

it("preserves Complete the Look selections through a version-conflict reload", async () => {
  const user = userEvent.setup(),
    initialProduct = productFixture(),
    refreshedProduct = productFixture({ version: 2 });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct
    .mockResolvedValueOnce({ product: initialProduct })
    .mockResolvedValue({ product: refreshedProduct });
  listProducts.mockResolvedValue({
    products: [
      { id: "companion", name: "Conflict companion", status: "active" },
    ],
  });
  saveCompleteLook
    .mockRejectedValueOnce(
      Object.assign(new Error("Product changed elsewhere"), {
        status: 409,
        code: "PRODUCT_VERSION_CONFLICT",
      })
    )
    .mockResolvedValueOnce({ version: 3 });
  renderProductPage();

  await user.click(
    await screen.findByRole("button", { name: "Add Conflict companion" })
  );
  await user.click(
    screen.getByRole("button", { name: "Save Complete the Look" })
  );
  expect(
    await screen.findByText("Product changed elsewhere")
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Remove Conflict companion" })
  ).toBeEnabled();
  const save = screen.getByRole("button", {
    name: "Save Complete the Look",
  });
  await waitFor(() => expect(save).toHaveFocus());

  await user.click(
    screen.getByRole("button", { name: "Reload latest version" })
  );
  expect(
    await screen.findByText(/unsaved form edits were preserved/i)
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Remove Conflict companion" })
  ).toBeEnabled();
  expect(
    screen.queryByRole("button", { name: "Reload latest version" })
  ).not.toBeInTheDocument();
  await waitFor(() => expect(save).toHaveFocus());

  await user.click(save);
  await waitFor(() =>
    expect(saveCompleteLook).toHaveBeenLastCalledWith("product-id", {
      version: 2,
      relatedProductIds: ["companion"],
    })
  );
});

it("keeps Complete the Look conflict Reload focused when its reload fails", async () => {
  const user = userEvent.setup(),
    initialProduct = productFixture();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct
    .mockResolvedValueOnce({ product: initialProduct })
    .mockRejectedValueOnce(new Error("Latest version could not be loaded"));
  listProducts.mockResolvedValue({
    products: [
      { id: "companion", name: "Conflict companion", status: "active" },
    ],
  });
  saveCompleteLook.mockRejectedValueOnce(
    Object.assign(new Error("Product changed elsewhere"), {
      status: 409,
      code: "PRODUCT_VERSION_CONFLICT",
    })
  );
  renderProductPage();

  await user.click(
    await screen.findByRole("button", { name: "Add Conflict companion" })
  );
  await user.click(
    screen.getByRole("button", { name: "Save Complete the Look" })
  );
  const reload = await screen.findByRole("button", {
    name: "Reload latest version",
  });
  await user.click(reload);

  expect(
    await screen.findByText("Latest version could not be loaded")
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Remove Conflict companion" })
  ).toBeEnabled();
  const survivingReload = screen.getByRole("button", {
    name: "Reload latest version",
  });
  await waitFor(() => expect(survivingReload).toHaveFocus());
});

it("focuses the equivalent image control after an explicit image-conflict Reload", async () => {
  const user = userEvent.setup();
  const initialImage = {
    id: "conflict-image",
    version: 1,
    altText: "Conflict image",
    displayOrder: 0,
    archivedAt: null,
    purgedAt: null,
  };
  const initialProduct = productFixture({ images: [initialImage] });
  const refreshedProduct = productFixture({
    version: 2,
    images: [{ ...initialImage, version: 2 }],
  });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct
    .mockResolvedValueOnce({ product: initialProduct })
    .mockResolvedValueOnce({ product: refreshedProduct });
  archiveProductImage.mockRejectedValueOnce(
    Object.assign(new Error("Image changed elsewhere"), {
      status: 409,
      code: "PRODUCT_IMAGE_CONFLICT",
    })
  );
  renderProductPage();

  await user.click(
    await screen.findByRole("button", { name: "Archive Conflict image" })
  );
  const completeLookSave = screen.getByRole("button", {
    name: "Save Complete the Look",
  });
  const reload = await screen.findByRole("button", {
    name: "Reload latest version",
  });
  await user.click(reload);

  const authoritativeArchive = await screen.findByRole("button", {
    name: "Archive Conflict image",
  });
  await waitFor(() => expect(authoritativeArchive).toHaveFocus());
  expect(completeLookSave).not.toHaveFocus();
  expect(
    screen.queryByRole("button", { name: "Reload latest version" })
  ).not.toBeInTheDocument();
});

it("keeps image-conflict Reload focused when its authoritative reload fails", async () => {
  const user = userEvent.setup();
  const conflictImage = {
    id: "conflict-image",
    version: 1,
    altText: "Conflict image",
    displayOrder: 0,
    archivedAt: null,
    purgedAt: null,
  };
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct
    .mockResolvedValueOnce({
      product: productFixture({ images: [conflictImage] }),
    })
    .mockRejectedValueOnce(new Error("Latest image state could not be loaded"));
  archiveProductImage.mockRejectedValueOnce(
    Object.assign(new Error("Image changed elsewhere"), {
      status: 409,
      code: "PRODUCT_IMAGE_CONFLICT",
    })
  );
  renderProductPage();

  await user.click(
    await screen.findByRole("button", { name: "Archive Conflict image" })
  );
  await user.click(
    await screen.findByRole("button", { name: "Reload latest version" })
  );

  expect(
    await screen.findByText("Latest image state could not be loaded")
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Archive Conflict image" })
  ).toBeInTheDocument();
  const survivingReload = screen.getByRole("button", {
    name: "Reload latest version",
  });
  await waitFor(() => expect(survivingReload).toHaveFocus());
  expect(
    screen.getByRole("button", { name: "Save Complete the Look" })
  ).not.toHaveFocus();
});

it("preserves a successful Complete the Look change when refresh fails", async () => {
  const user = userEvent.setup(),
    initialProduct = productFixture();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct
    .mockResolvedValueOnce({ product: initialProduct })
    .mockRejectedValueOnce(new Error("Latest product could not be refreshed."));
  listProducts.mockResolvedValue({
    products: [{ id: "companion", name: "Saved companion", status: "active" }],
  });
  saveCompleteLook.mockResolvedValue({ version: 2 });
  renderProductPage();

  await user.click(
    await screen.findByRole("button", { name: "Add Saved companion" })
  );
  await user.click(
    screen.getByRole("button", { name: "Save Complete the Look" })
  );
  expect(
    await screen.findByText("Complete the Look saved.")
  ).toBeInTheDocument();
  expect(
    await screen.findByText("Latest product could not be refreshed.")
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Remove Saved companion" })
  ).toBeEnabled();
});

it("announces Complete the Look success once and focuses Save after reload", async () => {
  const user = userEvent.setup(),
    initialProduct = productFixture(),
    savedProduct = productFixture({
      version: 2,
      completeLook: [
        { id: "companion", name: "Saved companion", status: "active" },
      ],
    });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct
    .mockResolvedValueOnce({ product: initialProduct })
    .mockResolvedValueOnce({ product: savedProduct });
  listProducts.mockResolvedValue({
    products: [{ id: "companion", name: "Saved companion", status: "active" }],
  });
  saveCompleteLook.mockResolvedValue({ version: 2 });
  renderProductPage();

  await user.click(
    await screen.findByRole("button", { name: "Add Saved companion" })
  );
  await user.click(
    screen.getByRole("button", { name: "Save Complete the Look" })
  );

  const pageStatus = screen.getByRole("status", {
    name: "Product update status",
  });
  expect(pageStatus).toHaveAttribute("aria-live", "polite");
  expect(pageStatus).toHaveAttribute("aria-atomic", "true");
  expect(pageStatus).toHaveTextContent("Complete the Look saved.");
  const save = await screen.findByRole("button", {
    name: "Save Complete the Look",
  });
  await waitFor(() => expect(save).toHaveFocus());
  expect(screen.getAllByText("Complete the Look saved.")).toHaveLength(1);
});

it("closes a confirmation dialog with Escape and restores focus", async () => {
  const user = userEvent.setup(),
    opener = document.createElement("button"),
    onCancel = vi.fn();
  opener.textContent = "Open confirmation";
  document.body.append(opener);
  opener.focus();

  const { unmount } = render(
    <ConfirmActionDialog
      title="Archive product?"
      message="Synthetic confirmation"
      onConfirm={vi.fn()}
      onCancel={onCancel}
    />
  );

  expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(onCancel).toHaveBeenCalledOnce();
  unmount();
  expect(opener).toHaveFocus();
  opener.remove();
});

it("shows field-oriented activation errors returned by the backend", async () => {
  const user = userEvent.setup();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({
    product: {
      id: "product-id",
      name: "Incomplete Draft",
      slug: "incomplete-draft",
      brandId: null,
      categoryId: null,
      description: null,
      isFeatured: false,
      status: "draft",
      version: 1,
      quickFacts: [],
      images: [],
      completeLook: [],
      optionTypes: [],
      variants: [],
    },
  });
  transitionProduct.mockRejectedValue(
    Object.assign(new Error("Activation requirements were not met"), {
      status: 409,
      code: "PRODUCT_INTEGRITY_ERROR",
      details: ["Brand is required", "At least one image is required"],
    })
  );
  render(
    <MemoryRouter initialEntries={["/admin/products/product-id"]}>
      <Routes>
        <Route
          path="/admin/products/:id"
          element={<AdminProductEditorPage />}
        />
      </Routes>
    </MemoryRouter>
  );

  await user.click(await screen.findByRole("button", { name: "Activate" }));
  await user.click(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByText("Brand is required")).toBeInTheDocument();
  expect(
    screen.getByText("At least one image is required")
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Reload latest version" })
  ).not.toBeInTheDocument();
});

it("preserves local basics edits while loading a newer conflict version", async () => {
  const user = userEvent.setup(),
    baseProduct = {
      id: "product-id",
      name: "Original name",
      slug: "original-name",
      brandId: null,
      categoryId: null,
      description: null,
      isFeatured: false,
      status: "draft",
      version: 1,
      quickFacts: [],
      images: [],
      completeLook: [],
      optionTypes: [],
      variants: [],
    };
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValueOnce({ product: baseProduct }).mockResolvedValue({
    product: { ...baseProduct, name: "Server name", version: 2 },
  });
  updateProduct.mockRejectedValue(
    Object.assign(new Error("Product changed elsewhere"), {
      status: 409,
      code: "PRODUCT_VERSION_CONFLICT",
    })
  );
  render(
    <MemoryRouter initialEntries={["/admin/products/product-id"]}>
      <Routes>
        <Route
          path="/admin/products/:id"
          element={<AdminProductEditorPage />}
        />
      </Routes>
    </MemoryRouter>
  );

  const name = await screen.findByLabelText("Name");
  const completeLookSave = screen.getByRole("button", {
    name: "Save Complete the Look",
  });
  await user.clear(name);
  await user.type(name, "Unsaved local name");
  await user.click(screen.getByRole("button", { name: "Save basics" }));
  await user.click(
    await screen.findByRole("button", { name: "Reload latest version" })
  );
  expect(name).toHaveValue("Unsaved local name");
  expect(
    await screen.findByText(/unsaved form edits were preserved/i)
  ).toBeInTheDocument();
  expect(completeLookSave).not.toHaveFocus();
});

it("omits still-archived configuration rows without losing their identities", async () => {
  const user = userEvent.setup(),
    product = {
      id: "product-id",
      name: "Retained configuration",
      slug: "retained-configuration",
      brandId: null,
      categoryId: null,
      description: null,
      isFeatured: false,
      status: "draft",
      version: 4,
      basePriceCents: 1000,
      quickFacts: [],
      images: [],
      completeLook: [],
      optionTypes: [
        {
          id: "archived-type",
          name: "Archived option",
          isActive: false,
          values: [
            {
              id: "archived-value",
              value: "Archived value",
              isActive: false,
            },
          ],
        },
      ],
      variants: [
        {
          id: "active-default",
          sku: "ACTIVE-DEFAULT",
          regularPriceCents: 1000,
          isDefault: true,
          isActive: true,
          version: 2,
          optionValueIds: [],
        },
        {
          id: "archived-variant",
          sku: "ARCHIVED-OLD",
          regularPriceCents: 1000,
          isDefault: false,
          isActive: false,
          version: 7,
          optionValueIds: [],
        },
      ],
    };
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product });
  saveConfiguration.mockResolvedValue({ version: 5 });
  render(
    <MemoryRouter initialEntries={["/admin/products/product-id"]}>
      <Routes>
        <Route
          path="/admin/products/:id"
          element={<AdminProductEditorPage />}
        />
      </Routes>
    </MemoryRouter>
  );

  await user.click(
    await screen.findByRole("button", { name: "Save options and variants" })
  );
  expect(saveConfiguration).toHaveBeenCalledWith(
    "product-id",
    expect.objectContaining({
      optionTypes: [],
      variants: [expect.objectContaining({ id: "active-default" })],
    })
  );
  expect(
    saveConfiguration.mock.calls[0][1].variants.some(
      (variant) => variant.id === "archived-variant"
    )
  ).toBe(false);
  expect(saveConfiguration.mock.calls[0][1].variants[0].version).toBe(2);
});

it("omits new configuration-row versions while retaining aggregate and persisted variant versions", async () => {
  const user = userEvent.setup(),
    product = productFixture({
      version: 7,
      optionTypes: [
        {
          id: "shade-type",
          name: "Shade",
          isActive: true,
          values: [
            { id: "red-value", value: "Red", isActive: true },
            { id: "blue-value", value: "Blue", isActive: true },
          ],
        },
      ],
      variants: [
        {
          id: "red-variant",
          sku: "RED-01",
          regularPriceCents: 1200,
          salePriceCents: null,
          lowStockThreshold: null,
          galleryImageId: null,
          isDefault: false,
          isActive: true,
          version: 4,
          optionValueIds: ["red-value"],
        },
      ],
    });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product });
  saveConfiguration.mockResolvedValue({ version: 8 });
  renderProductPage();

  await user.click(await screen.findByRole("button", { name: "Add variant" }));
  const skuInputs = screen.getAllByLabelText("SKU"),
    priceInputs = screen.getAllByLabelText(/Regular price for/),
    shadeInputs = screen.getAllByLabelText("Shade");
  await user.type(skuInputs[1], "BLUE-01");
  await user.clear(priceInputs[1]);
  await user.type(priceInputs[1], "13.00");
  await user.selectOptions(shadeInputs[1], "blue-value");
  await user.click(
    screen.getByRole("button", { name: "Save options and variants" })
  );

  await screen.findByText("Options and variants saved.");
  const payload = saveConfiguration.mock.calls[0][1],
    existingVariant = payload.variants.find(
      (variant) => variant.id === "red-variant"
    ),
    newVariant = payload.variants.find((variant) => variant.sku === "BLUE-01");
  expect(payload.version).toBe(7);
  expect(existingVariant.version).toBe(4);
  expect(newVariant).toEqual(
    expect.objectContaining({
      regularPriceCents: 1300,
      optionValueIds: ["blue-value"],
    })
  );
  expect(newVariant).not.toHaveProperty("version");
  expect(newVariant).not.toHaveProperty("calculatedRegularPriceCents");
  expect(payload.optionTypes[0]).not.toHaveProperty("version");
  expect(payload.optionTypes[0].values[0]).not.toHaveProperty("version");
  expect(getProduct).toHaveBeenCalledTimes(2);
});

it("omits versions from newly created option, value, and variant payload rows", async () => {
  const user = userEvent.setup(),
    product = productFixture({ version: 3 });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product });
  saveConfiguration.mockResolvedValue({ version: 4 });
  renderProductPage();

  await user.click(
    await screen.findByRole("button", { name: "Add option type" })
  );
  await user.type(screen.getByLabelText("Option type"), "Shade");
  await user.click(screen.getByRole("button", { name: "Add value" }));
  await user.type(screen.getByLabelText("Shade value 1"), "Red");
  await user.click(screen.getByRole("button", { name: "Add variant" }));
  const activeSku = screen.getAllByLabelText("SKU").at(-1);
  await user.type(activeSku, "RED-NEW");
  const newRegularPrice = screen.getByLabelText("Regular price for RED-NEW");
  await user.clear(newRegularPrice);
  await user.type(newRegularPrice, "12.00");
  const activeVariant = screen.getByRole("group", { name: "RED-NEW" });
  const shadeSelect = within(activeVariant).getByLabelText("Shade"),
    redOption = within(shadeSelect).getByRole("option", { name: "Red" });
  await user.selectOptions(shadeSelect, redOption);
  await user.click(
    screen.getByRole("button", { name: "Save options and variants" })
  );

  const payload = saveConfiguration.mock.calls[0][1];
  expect(payload.version).toBe(3);
  expect(payload.optionTypes[0]).not.toHaveProperty("version");
  expect(payload.optionTypes[0].values[0]).not.toHaveProperty("version");
  expect(payload.variants[0]).not.toHaveProperty("version");
  expect(payload.optionTypes[0].values[0]).toEqual(
    expect.objectContaining({ priceAdjustmentCents: 0 })
  );
  expect(payload.variants[0]).toEqual(
    expect.objectContaining({ isRegularPriceOverridden: true })
  );
});

it("parses generic nonnegative adjustments and previews multiple selections in integer cents", async () => {
  const optionTypes = [
    {
      id: "type-a",
      name: "Finish",
      isActive: true,
      values: [
        {
          id: "a-zero",
          value: "Plain",
          isActive: true,
          priceAdjustmentCents: 0,
        },
        {
          id: "a-plus",
          value: "Polished",
          isActive: true,
          priceAdjustmentCents: 500,
        },
      ],
    },
    {
      id: "type-b",
      name: "Bundle",
      isActive: true,
      values: [
        {
          id: "b-zero",
          value: "Single",
          isActive: true,
          priceAdjustmentCents: 0,
        },
        {
          id: "b-plus",
          value: "Duo",
          isActive: true,
          priceAdjustmentCents: 300,
        },
      ],
    },
  ];
  expect(
    calculateRegularPricePreview(3000, optionTypes, ["a-plus", "b-plus"])
  ).toBe(3800);
  expect(
    calculateRegularPricePreview(null, optionTypes, ["a-plus", "b-plus"])
  ).toBeNull();

  function Harness() {
    const [variants, setVariants] = useState([
      {
        id: "automatic-variant",
        sku: "GENERIC-01",
        regularPriceCents: 3800,
        calculatedRegularPriceCents: 3800,
        isRegularPriceOverridden: false,
        salePriceCents: null,
        isActive: true,
        optionValueIds: ["a-plus", "b-plus"],
      },
    ]);
    return (
      <ProductVariantEditor
        basePriceCents={3000}
        optionTypes={optionTypes}
        variants={variants}
        setVariants={setVariants}
      />
    );
  }

  const user = userEvent.setup();
  render(<Harness />);
  const calculatedPrice = screen.getByText("$38.00");
  expect(calculatedPrice).toBeInTheDocument();
  expect(calculatedPrice.closest(".variant-calculated-price")).toHaveAttribute(
    "aria-live",
    "polite"
  );
  expect(
    screen.getByText("Finish: Polished · Bundle: Duo")
  ).toBeInTheDocument();
  expect(screen.getByText("Automatic")).toBeInTheDocument();
  expect(screen.getByLabelText("Regular price for GENERIC-01")).toHaveValue(
    "38.00"
  );
  expect(
    screen.getByLabelText("Regular price for GENERIC-01")
  ).toHaveAccessibleDescription(/Automatic: this price follows/);

  await user.selectOptions(screen.getByLabelText("Bundle"), "b-zero");
  expect(screen.getByText("$35.00")).toBeInTheDocument();
  expect(screen.getByLabelText("Regular price for GENERIC-01")).toHaveValue(
    "35.00"
  );

  const regularPrice = screen.getByLabelText("Regular price for GENERIC-01");
  await user.clear(regularPrice);
  await user.type(regularPrice, "42.00");
  expect(screen.getAllByText("Manual override").length).toBeGreaterThan(0);
  await user.selectOptions(screen.getByLabelText("Finish"), "a-zero");
  expect(screen.getByText("$30.00")).toBeInTheDocument();
  expect(screen.getByLabelText("Regular price for GENERIC-01")).toHaveValue(
    "42.00"
  );

  await user.click(
    screen.getByRole("button", { name: "Reset to calculated price" })
  );
  expect(screen.getByText("Automatic")).toBeInTheDocument();
  expect(screen.getByLabelText("Regular price for GENERIC-01")).toHaveValue(
    "30.00"
  );
});

it("renders and edits a generic option-value adjustment without changing lifecycle controls", async () => {
  function Harness() {
    const [optionTypes, setOptionTypes] = useState([
      {
        id: "custom-type",
        name: "Custom attribute",
        isActive: true,
        values: [
          {
            id: "custom-value",
            value: "Custom value",
            isActive: true,
            priceAdjustmentCents: 0,
          },
        ],
      },
    ]);
    return (
      <>
        <ProductOptionsEditor
          optionTypes={optionTypes}
          setOptionTypes={setOptionTypes}
        />
        <output data-testid="adjustment-state">
          {String(optionTypes[0].values[0].priceAdjustmentCents)}
        </output>
      </>
    );
  }

  const user = userEvent.setup();
  render(<Harness />);
  const adjustment = screen.getByLabelText("Price adjustment for Custom value");
  expect(adjustment).toHaveValue("0.00");
  expect(adjustment).toHaveAttribute("min", "0");
  expect(
    screen.getByText(/Added to the product base price/)
  ).toBeInTheDocument();
  await user.clear(adjustment);
  expect(screen.getByTestId("adjustment-state")).toHaveTextContent("0");
  await user.type(adjustment, "5.25");
  expect(screen.getByTestId("adjustment-state")).toHaveTextContent("525");
  expect(screen.getByRole("button", { name: "Archive value" })).toBeEnabled();
});

it("updates an automatic preview immediately when a generic adjustment changes", async () => {
  function Harness() {
    const [optionTypes, setOptionTypes] = useState([
      {
        id: "dynamic-type",
        name: "Packaging",
        isActive: true,
        values: [
          {
            id: "dynamic-value",
            value: "Gift box",
            isActive: true,
            priceAdjustmentCents: 200,
          },
        ],
      },
    ]);
    const [variants, setVariants] = useState([
      {
        id: "dynamic-variant",
        sku: "DYNAMIC-01",
        regularPriceCents: 1200,
        calculatedRegularPriceCents: 1200,
        isRegularPriceOverridden: false,
        salePriceCents: null,
        isActive: true,
        optionValueIds: ["dynamic-value"],
      },
    ]);
    return (
      <>
        <ProductOptionsEditor
          optionTypes={optionTypes}
          setOptionTypes={setOptionTypes}
        />
        <ProductVariantEditor
          basePriceCents={1000}
          optionTypes={optionTypes}
          variants={variants}
          setVariants={setVariants}
        />
      </>
    );
  }

  const user = userEvent.setup();
  render(<Harness />);
  expect(screen.getByText("$12.00")).toBeInTheDocument();
  const adjustment = screen.getByLabelText("Price adjustment for Gift box");
  await user.clear(adjustment);
  await user.type(adjustment, "4.50");
  expect(screen.getByText("$14.50")).toBeInTheDocument();
  expect(screen.getByLabelText("Regular price for DYNAMIC-01")).toHaveValue(
    "14.50"
  );
});

it("shows blank Draft base guidance and submits base price using the existing product payload", async () => {
  const user = userEvent.setup(),
    product = productFixture({ basePriceCents: null });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product });
  updateProduct.mockResolvedValue({
    product: { ...product, basePriceCents: 2500 },
  });
  renderProductPage();

  const basePrice = await screen.findByLabelText("Base price (USD)"),
    saveConfigurationButton = screen.getByRole("button", {
      name: "Save options and variants",
    });
  expect(basePrice).not.toBeRequired();
  expect(basePrice).toHaveValue("");
  expect(saveConfigurationButton).toBeDisabled();
  expect(
    screen.getByText(
      /required before variants can be saved or the product activated/
    )
  ).toBeInTheDocument();

  await user.type(basePrice, "25.00");
  expect(screen.getByText("$25.00")).toBeInTheDocument();
  expect(saveConfigurationButton).toBeDisabled();
  expect(screen.getByText(/Save the changed Base price/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save basics" }));
  expect(updateProduct).toHaveBeenCalledWith(
    "product-id",
    expect.objectContaining({ basePriceCents: 2500, version: 1 })
  );
});

it("renders legacy overrides and preserves pricing input on a safe sale conflict", async () => {
  const user = userEvent.setup(),
    product = productFixture({
      basePriceCents: 3000,
      optionTypes: [],
      variants: [
        {
          id: "legacy-variant",
          sku: "LEGACY-01",
          regularPriceCents: 4000,
          calculatedRegularPriceCents: 3000,
          isRegularPriceOverridden: true,
          salePriceCents: 3500,
          isDefault: true,
          isActive: true,
          version: 2,
          optionValueIds: [],
        },
      ],
    });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product });
  saveConfiguration.mockRejectedValue({
    message: "Sale price must remain below the regular price",
    details: { variants: [{ id: "legacy-variant", sku: "LEGACY-01" }] },
  });
  renderProductPage();

  expect(
    (await screen.findAllByText("Manual override")).length
  ).toBeGreaterThan(0);
  const regularPrice = screen.getByLabelText("Regular price for LEGACY-01");
  expect(regularPrice).toHaveValue("40.00");
  await user.click(
    screen.getByRole("button", { name: "Reset to calculated price" })
  );
  await user.click(
    screen.getByRole("button", { name: "Save options and variants" })
  );

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Pricing conflict for SKU LEGACY-01"
  );
  expect(screen.getByLabelText("Regular price for LEGACY-01")).toHaveValue(
    "30.00"
  );
  expect(saveConfiguration.mock.calls[0][1].variants[0]).toEqual(
    expect.objectContaining({ isRegularPriceOverridden: false })
  );
});

it("preserves an Active base-price edit and identifies a backend sale conflict", async () => {
  const user = userEvent.setup(),
    product = productFixture({
      status: "active",
      basePriceCents: 4000,
      variants: [
        {
          id: "active-variant",
          sku: "ACTIVE-01",
          regularPriceCents: 4000,
          calculatedRegularPriceCents: 4000,
          isRegularPriceOverridden: false,
          salePriceCents: 3500,
          isDefault: true,
          isActive: true,
          version: 1,
          optionValueIds: [],
        },
      ],
    });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product });
  updateProduct.mockRejectedValue({
    message: "Sale price must remain below the regular price",
    details: { variants: [{ id: "active-variant", sku: "ACTIVE-01" }] },
  });
  renderProductPage();

  const basePrice = await screen.findByLabelText("Base price (USD)");
  await user.clear(basePrice);
  await user.type(basePrice, "30.00");
  await user.click(screen.getByRole("button", { name: "Save basics" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Pricing conflict for SKU ACTIVE-01"
  );
  expect(basePrice).toHaveValue("30.00");
  expect(updateProduct).toHaveBeenCalledWith(
    "product-id",
    expect.objectContaining({ basePriceCents: 3000, version: 1 })
  );
});
