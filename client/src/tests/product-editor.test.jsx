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
import { AuthContext } from "../hooks/useAuth.js";
import {
  calculateRegularPricePreview,
  dollarsToCents,
} from "../utils/catalogForm.js";
import {
  archiveProductImage,
  createProduct,
  deleteProduct,
  deleteProductVariant,
  getProduct,
  getSimilarProducts,
  listBrands,
  listCategories,
  listProducts,
  removeAllProductVariants,
  saveConfiguration,
  saveCompleteLook,
  saveQuickFacts,
  saveSetConfiguration,
  searchSetComponentSkus,
  transitionProduct,
  updateProduct,
  updateProductVariant,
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
  /* The page calls this after every draft save to decide between "All
     changes saved." and the activation-readiness warning. Omitting it from
     this factory left the import undefined, so the call threw, the catch
     ran, and seven tests saw "Draft saved. Activation readiness could not
     be checked." instead. */
  getProductActivationIssues: vi.fn(async () => ({ issues: [] })),
  getSimilarProducts: vi.fn(),
  createProduct: vi.fn(),
  updateProduct: vi.fn(),
  saveQuickFacts: vi.fn(),
  saveConfiguration: vi.fn(),
  saveCompleteLook: vi.fn(),
  saveSetConfiguration: vi.fn(),
  searchSetComponentSkus: vi.fn(),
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

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    writable: true,
    value: 0,
  });
  window.scrollTo = vi.fn();
  listProducts.mockResolvedValue({
    products: Array.from({ length: 8 }, (_, index) => ({
      id: `p${index}`,
      name: `Product ${index}`,
      status: "active",
    })),
  });
  searchSetComponentSkus.mockResolvedValue({ items: [] });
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

function renderProductPage(user = null) {
  const page = (
    <MemoryRouter initialEntries={["/admin/products/product-id"]}>
      <Routes>
        <Route
          path="/admin/products/:id"
          element={<AdminProductEditorPage />}
        />
        <Route path="/admin/products" element={<p>Product list</p>} />
      </Routes>
    </MemoryRouter>
  );
  return render(
    user ? (
      <AuthContext.Provider value={{ user }}>{page}</AuthContext.Provider>
    ) : (
      page
    )
  );
}

async function openProductActions(user) {
  await user.click(
    await screen.findByRole("button", { name: "Product actions" })
  );
  return screen.getByRole("menu", { name: "Product actions" });
}

async function openMediaModal(user) {
  await user.click(await screen.findByRole("button", { name: "Manage media" }));
  return screen.getByRole("dialog", { name: "Manage product media" });
}

async function openOptionsModal(user) {
  await user.click(
    await screen.findByRole("button", { name: "Manage options" })
  );
  return screen.getByRole("dialog", { name: "Product options" });
}

async function openVariantsModal(user) {
  await user.click(
    await screen.findByRole("button", { name: "Manage variants" })
  );
  return screen.getByRole("dialog", { name: "Product variants" });
}

async function closeEditorModal(user, dialog) {
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
}

async function chooseEditorImageAction(user, altText, actionName) {
  const trigger = screen.getByRole("button", {
    name: `Actions for ${altText}`,
  });
  await user.click(trigger);
  const menu = within(trigger.closest("article")).getByRole("menu");
  await user.click(within(menu).getByRole("menuitem", { name: actionName }));
  return trigger;
}

it("shows initial product-image loading without flashing gallery empty states", async () => {
  const user = userEvent.setup();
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
  await openMediaModal(user);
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
  await openMediaModal(user);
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
  await openMediaModal(user);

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
    name: "Actions for durable upload",
  });
  await waitFor(() => expect(edit).toHaveFocus());
  expect(getProduct).toHaveBeenCalledTimes(2);
});

it("keeps image feedback separate from an unrelated global save", async () => {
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
    });
  uploadProductImage.mockResolvedValue({
    image: uploadedImage,
    productVersion: 2,
  });
  updateProduct.mockResolvedValue({ product: { version: 3 } });
  renderProductPage();
  await openMediaModal(user);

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

  await user.type(screen.getByLabelText("Description"), "Updated");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(
    screen.getByRole("status", { name: "Product image updates" })
  ).toHaveTextContent("Image uploaded successfully.");
  expect(await screen.findByText("All changes saved.")).toBeInTheDocument();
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

it("preserves a legacy no-Option variant but allows it to be archived", () => {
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
  expect(screen.getByRole("button", { name: "Add variation" })).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Archive Variation DEFAULT" })
  ).toBeEnabled();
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
    screen.getByRole("button", { name: "Reactivate Variation SHADE-SKU" })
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
    screen.getByRole("button", { name: "Reactivate Variation OLD-DEFAULT" })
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
      (button) => button.getAttribute("aria-label") === "Add variation"
    ),
    reactivateButton = container.querySelector(
      'button[aria-label="Reactivate Variation ARCHIVED-501"]'
    );
  expect(addButton).toBeDefined();
  expect(reactivateButton).not.toBeNull();
  expect(addButton).toBeDisabled();
  expect(reactivateButton).toBeDisabled();
}, 10_000);

it("clarifies option types and visibly nests their values", () => {
  const setOptionTypes = vi.fn();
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

  const values = screen.getByRole("region", {
    name: /values for weight/i,
  });
  expect(within(values).getByLabelText("Weight value 1")).toHaveValue("300g");
  expect(
    within(values).getByRole("button", { name: "Add option value" })
  ).toBeEnabled();
  expect(within(values).getByText("2/100 active")).toBeVisible();
  expect(
    within(values).queryByRole("button", { name: /Reorder/i })
  ).not.toBeInTheDocument();
});

it("lets an editable non-admin remove unsaved options and values locally", async () => {
  const user = userEvent.setup(),
    requestDeleteType = vi.fn(),
    requestDeleteValue = vi.fn();

  function OptionsHarness() {
    const [optionTypes, setOptionTypes] = useState([]);
    return (
      <ProductOptionsEditor
        optionTypes={optionTypes}
        setOptionTypes={setOptionTypes}
        canDelete={false}
        onRequestDeleteType={requestDeleteType}
        onRequestDeleteValue={requestDeleteValue}
      />
    );
  }

  render(<OptionsHarness />);
  await user.click(screen.getByRole("button", { name: "Add option" }));
  const removeOption = screen.getByRole("button", { name: "Remove option" });
  expect(removeOption).toBeVisible();
  expect(removeOption).toHaveAttribute("title", "Remove option");
  expect(removeOption).not.toHaveTextContent("Remove option");
  expect(
    screen.queryByRole("button", { name: /Reorder/i })
  ).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Add option value" }));
  const removeValue = screen.getByRole("button", { name: "Remove value" });
  expect(removeValue).toBeVisible();
  expect(removeValue).toHaveAttribute("title", "Remove value");
  expect(removeValue).not.toHaveTextContent("Remove");
  await user.click(removeValue);
  expect(
    screen.queryByRole("button", { name: "Remove value" })
  ).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Remove option" }));
  expect(screen.queryByLabelText("Option type")).not.toBeInTheDocument();
  expect(requestDeleteType).not.toHaveBeenCalled();
  expect(requestDeleteValue).not.toHaveBeenCalled();
});

it("does not expose persisted option deletion without Admin permission", () => {
  render(
    <ProductOptionsEditor
      optionTypes={[
        {
          id: "archived-option",
          name: "Shade",
          createdAt: "2026-08-01",
          archivedAt: "2026-08-02",
          isActive: false,
          values: [
            {
              id: "archived-value",
              value: "Red",
              createdAt: "2026-08-01",
              archivedAt: "2026-08-02",
              isActive: false,
            },
          ],
        },
      ]}
      setOptionTypes={vi.fn()}
      canDelete={false}
      onRequestDeleteType={vi.fn()}
      onRequestDeleteValue={vi.fn()}
    />
  );

  expect(
    screen.queryByRole("button", { name: "Delete option" })
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Delete value" })
  ).not.toBeInTheDocument();
});

it("prunes removed unsaved values from affected local variants", async () => {
  const user = userEvent.setup();

  function RelationshipHarness() {
    const [optionTypes, setOptionTypes] = useState([
        {
          id: "shade",
          name: "Shade",
          isActive: true,
          values: [{ id: "blue-local", value: "Blue", isActive: true }],
        },
      ]),
      [variants, setVariants] = useState([
        {
          id: "blue-variant",
          isActive: true,
          isDefault: false,
          optionValueIds: ["blue-local"],
        },
      ]);

    function changeOptionTypes(nextTypes) {
      const activeValueIds = new Set(
        nextTypes.flatMap((type) =>
          type.values
            .filter((value) => value.isActive !== false)
            .map((value) => value.id)
        )
      );
      setVariants((current) =>
        current.map((variant) => ({
          ...variant,
          optionValueIds: variant.optionValueIds.filter((id) =>
            activeValueIds.has(id)
          ),
        }))
      );
      setOptionTypes(nextTypes);
    }

    return (
      <>
        <ProductOptionsEditor
          optionTypes={optionTypes}
          setOptionTypes={changeOptionTypes}
          canDelete={false}
          onRequestDeleteType={vi.fn()}
          onRequestDeleteValue={vi.fn()}
        />
        <output data-testid="variant-selections">
          {variants[0].optionValueIds.join(",")}
        </output>
      </>
    );
  }

  render(<RelationshipHarness />);
  expect(screen.getByTestId("variant-selections")).toHaveTextContent(
    "blue-local"
  );
  await user.click(screen.getByRole("button", { name: "Remove value" }));
  expect(screen.getByTestId("variant-selections")).toBeEmptyDOMElement();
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

it("does not create or force a hidden variant when options are removed", async () => {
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

  const optionsDialog = await openOptionsModal(user);
  await user.click(
    await screen.findByRole("button", { name: "Archive option" })
  );
  expect(
    within(optionsDialog).getByRole("button", { name: "Reactivate option" })
  ).toBeEnabled();
  expect(
    within(optionsDialog).getByText("No active customer-visible options.")
  ).toBeInTheDocument();
  await closeEditorModal(user, optionsDialog);
  await openVariantsModal(user);
  expect(screen.getByRole("button", { name: "Add variation" })).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Archive Variation SHADE-SKU" })
  ).toBeEnabled();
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
  expect(status).toHaveTextContent("1 eligible product available.");
  expect(
    screen.getByRole("list", { name: "Eligible products" })
  ).toBeInTheDocument();
  const available = screen.getByRole("button", {
    name: "Add Available companion",
  });
  expect(
    within(screen.getByRole("list", { name: "Eligible products" })).queryByText(
      "Selected companion"
    )
  ).not.toBeInTheDocument();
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

  await waitFor(() => expect(listProducts).toHaveBeenCalledOnce());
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
  expect(screen.queryByRole("button", { name: "Add Product one" })).toBeNull();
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
  const reorder = screen.getByRole("button", { name: "Reorder Fact 2" });
  reorder.focus();
  await user.keyboard("{ }{ArrowUp}{ }");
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
    await screen.findByRole("button", {
      name: "Add Conflict companion to Complete the Look",
    })
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(
    await screen.findByText("Product changed elsewhere")
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Remove Conflict companion" })
  ).toBeEnabled();
  const save = screen.getByRole("button", { name: "Save" });
  expect(save).toBeEnabled();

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
  expect(save).toBeEnabled();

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
    await screen.findByRole("button", {
      name: "Add Conflict companion to Complete the Look",
    })
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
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
  await openMediaModal(user);

  await chooseEditorImageAction(
    user,
    "Conflict image",
    "Remove Conflict image from gallery"
  );
  await user.click(screen.getByRole("button", { name: "Remove from gallery" }));
  const completeLookSave = screen.getByRole("button", { name: "Save" });
  const reload = await screen.findByRole("button", {
    name: "Reload latest version",
  });
  await user.click(reload);

  const authoritativeArchive = await screen.findByRole("button", {
    name: "Actions for Conflict image",
  });
  expect(authoritativeArchive).toBeEnabled();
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
  await openMediaModal(user);

  await chooseEditorImageAction(
    user,
    "Conflict image",
    "Remove Conflict image from gallery"
  );
  await user.click(screen.getByRole("button", { name: "Remove from gallery" }));
  await user.click(
    await screen.findByRole("button", { name: "Reload latest version" })
  );

  expect(
    await screen.findByText("Latest image state could not be loaded")
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", {
      name: "Actions for Conflict image",
    })
  ).toBeInTheDocument();
  const survivingReload = screen.getByRole("button", {
    name: "Reload latest version",
  });
  await waitFor(() => expect(survivingReload).toHaveFocus());
  expect(screen.getByRole("button", { name: "Save" })).not.toHaveFocus();
});

it("preserves a successful Complete the Look change when refresh fails", async () => {
  const user = userEvent.setup(),
    initialProduct = productFixture();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValueOnce({ product: initialProduct });
  listProducts.mockResolvedValue({
    products: [{ id: "companion", name: "Saved companion", status: "active" }],
  });
  saveCompleteLook.mockResolvedValue({ version: 2 });
  renderProductPage();

  await user.click(
    await screen.findByRole("button", {
      name: "Add Saved companion to Complete the Look",
    })
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("All changes saved.")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Remove Saved companion" })
  ).toBeEnabled();
});

it("announces Complete the Look success once and focuses Save after reload", async () => {
  const user = userEvent.setup(),
    initialProduct = productFixture();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValueOnce({ product: initialProduct });
  listProducts.mockResolvedValue({
    products: [{ id: "companion", name: "Saved companion", status: "active" }],
  });
  saveCompleteLook.mockResolvedValue({ version: 2 });
  renderProductPage();

  await user.click(
    await screen.findByRole("button", {
      name: "Add Saved companion to Complete the Look",
    })
  );
  await user.click(screen.getByRole("button", { name: "Save" }));

  const pageStatus = screen.getByRole("status", {
    name: "Product update status",
  });
  expect(pageStatus).toHaveAttribute("aria-live", "polite");
  expect(pageStatus).toHaveAttribute("aria-atomic", "true");
  expect(pageStatus).toHaveTextContent("All changes saved.");
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  expect(screen.getAllByText("All changes saved.")).toHaveLength(1);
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

it("shows the backend's Custom Set stock activation error", async () => {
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
    Object.assign(new Error("Custom Set stock is insufficient"), {
      status: 409,
      code: "PRODUCT_ACTIVATION_INCOMPLETE",
      details: {
        fields: [
          {
            field: "setComponents",
            entity: "set",
            message:
              "Magnesium Glycinate Gummies requires 5 units per set, but only 3 are currently available.",
          },
        ],
      },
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

  const productActions = await openProductActions(user);
  await user.click(
    within(productActions).getByRole("menuitem", { name: "Activate" })
  );
  await user.click(screen.getByRole("button", { name: "Continue" }));
  expect(
    await screen.findByText(
      "Magnesium Glycinate Gummies requires 5 units per set, but only 3 are currently available."
    )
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
  await user.clear(name);
  await user.type(name, "Unsaved local name");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await user.click(
    await screen.findByRole("button", { name: "Reload latest version" })
  );
  expect(name).toHaveValue("Unsaved local name");
  expect(
    await screen.findByText(/unsaved form edits were preserved/i)
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save" })).not.toHaveFocus();
});

it("omits still-archived configuration rows without losing their identities", async () => {
  const product = {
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

  expect(await screen.findByRole("button", { name: "Save" })).toBeDisabled();
  expect(saveConfiguration).not.toHaveBeenCalled();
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
  const variantsDialog = await openVariantsModal(user);

  await user.click(
    await screen.findByRole("button", { name: "Add variation" })
  );
  const skuInputs = screen.getAllByLabelText("SKU"),
    priceInputs = screen.getAllByLabelText(/Regular price for/),
    shadeInputs = screen.getAllByLabelText("Shade");
  await user.type(skuInputs[1], "BLUE-01");
  await user.clear(priceInputs[1]);
  await user.type(priceInputs[1], "13.00");
  await user.selectOptions(shadeInputs[1], "blue-value");
  await closeEditorModal(user, variantsDialog);
  await user.click(screen.getByRole("button", { name: "Save" }));

  await screen.findByText("All changes saved.");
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
  const optionsDialog = await openOptionsModal(user);

  await user.click(await screen.findByRole("button", { name: "Add option" }));
  await user.type(screen.getByLabelText("Option type"), "Shade");
  await user.click(screen.getByRole("button", { name: "Add option value" }));
  await user.type(screen.getByLabelText("Shade value 1"), "Red");
  await closeEditorModal(user, optionsDialog);
  const variantsDialog = await openVariantsModal(user);
  await user.click(screen.getByRole("button", { name: "Add variation" }));
  const activeSku = screen.getAllByLabelText("SKU").at(-1);
  await user.type(activeSku, "RED-NEW");
  const newRegularPrice = screen.getByLabelText("Regular price for RED-NEW");
  await user.clear(newRegularPrice);
  await user.type(newRegularPrice, "12.00");
  const activeVariant = screen.getByRole("group", { name: "RED-NEW" });
  const shadeSelect = within(activeVariant).getByLabelText("Shade"),
    redOption = within(shadeSelect).getByRole("option", { name: "Red" });
  await user.selectOptions(shadeSelect, redOption);
  await closeEditorModal(user, variantsDialog);
  await user.click(screen.getByRole("button", { name: "Save" }));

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
  const calculatedPrice = screen.getByText("USD 38.00");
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
  expect(screen.getByText("USD 35.00")).toBeInTheDocument();
  expect(screen.getByLabelText("Regular price for GENERIC-01")).toHaveValue(
    "35.00"
  );

  const regularPrice = screen.getByLabelText("Regular price for GENERIC-01");
  await user.clear(regularPrice);
  await user.type(regularPrice, "42.00");
  expect(screen.getAllByText("Manual override").length).toBeGreaterThan(0);
  await user.selectOptions(screen.getByLabelText("Finish"), "a-zero");
  expect(screen.getByText("USD 30.00")).toBeInTheDocument();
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
  expect(screen.getByLabelText("Regular price for DYNAMIC-01")).toHaveValue(
    "12.00"
  );
  const adjustment = screen.getByLabelText("Price adjustment for Gift box");
  await user.clear(adjustment);
  await user.type(adjustment, "4.50");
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
    saveConfigurationButton = screen.getByRole("button", { name: "Save" });
  expect(basePrice).not.toBeRequired();
  expect(basePrice).toHaveValue("");
  expect(saveConfigurationButton).toBeDisabled();

  await user.type(basePrice, "25.00");
  expect(saveConfigurationButton).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Save" }));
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
  const variantsDialog = await openVariantsModal(user);

  expect(
    (await screen.findAllByText("Manual override")).length
  ).toBeGreaterThan(0);
  const regularPrice = screen.getByLabelText("Regular price for LEGACY-01");
  expect(regularPrice).toHaveValue("40.00");
  await user.click(
    screen.getByRole("button", { name: "Reset to calculated price" })
  );
  await closeEditorModal(user, variantsDialog);
  await user.click(screen.getByRole("button", { name: "Save" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Sale price must remain below the regular price"
  );
  await openVariantsModal(user);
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
  await openVariantsModal(user);

  const headerActions = (
    await screen.findByRole("link", { name: "Back to Products →" })
  ).parentElement;
  expect(
    within(headerActions).getByRole("button", { name: "Save" })
  ).toBeVisible();
  expect(
    within(headerActions).getByRole("button", { name: "Product actions" })
  ).toBeVisible();
  expect(
    within(headerActions).queryByRole("button", { name: "Return to Draft" })
  ).not.toBeInTheDocument();
  const basePrice = await screen.findByLabelText(
    "Automatic pricing calculation basis (USD)"
  );
  await user.clear(basePrice);
  await user.type(basePrice, "30.00");
  await user.click(screen.getByRole("button", { name: "Save" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Sale price must remain below the regular price"
  );
  expect(basePrice).toHaveValue("30.00");
  expect(updateProduct).toHaveBeenCalledWith(
    "product-id",
    expect.objectContaining({ basePriceCents: 3000, version: 1 })
  );
  expect(transitionProduct).not.toHaveBeenCalled();
});

it("returns to Products from the editor header without triggering lifecycle actions", async () => {
  const user = userEvent.setup();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product: productFixture() });
  renderProductPage();

  await user.click(
    await screen.findByRole("link", { name: "Back to Products →" })
  );

  expect(await screen.findByText("Product list")).toBeVisible();
  expect(transitionProduct).not.toHaveBeenCalled();
});

it("operates the Product actions menu by keyboard and restores confirmation focus", async () => {
  const user = userEvent.setup();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product: productFixture() });
  renderProductPage({ id: "admin-id", role: "admin" });

  const trigger = await screen.findByRole("button", {
    name: "Product actions",
  });
  let menu = await openProductActions(user);
  const activate = within(menu).getByRole("menuitem", { name: "Activate" });
  await waitFor(() => expect(activate).toHaveFocus());
  await user.keyboard("{ArrowDown}");
  expect(within(menu).getByRole("menuitem", { name: "Archive" })).toHaveFocus();
  await user.keyboard("{End}");
  expect(
    within(menu).getByRole("menuitem", { name: "Delete product" })
  ).toHaveFocus();
  await user.keyboard("{Home}{Escape}");
  expect(screen.queryByRole("menu", { name: "Product actions" })).toBeNull();
  expect(trigger).toHaveFocus();

  menu = await openProductActions(user);
  await user.click(within(menu).getByRole("menuitem", { name: "Archive" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Archive product?");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(trigger).toHaveFocus());

  await openProductActions(user);
  await user.click(
    screen.getByRole("heading", { name: productFixture().name })
  );
  expect(screen.queryByRole("menu", { name: "Product actions" })).toBeNull();
});

it("shows only archived-product actions permitted for an Admin", async () => {
  const user = userEvent.setup();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({
    product: productFixture({ status: "archived" }),
  });
  renderProductPage({ id: "admin-id", role: "admin" });

  const menu = await openProductActions(user);
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent.trim())
  ).toEqual(["Restore to Draft", "Delete product"]);
  expect(
    within(menu).queryByRole("menuitem", { name: "Archive" })
  ).not.toBeInTheDocument();
});

it("header Save reuses the existing Draft submit path and blocks duplicates", async () => {
  const user = userEvent.setup(),
    request = deferred(),
    original = productFixture(),
    saved = productFixture({ name: "Saved product", version: 2 });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct
    .mockResolvedValueOnce({ product: original })
    .mockResolvedValueOnce({ product: saved });
  updateProduct.mockReturnValue(request.promise);
  renderProductPage();

  const name = await screen.findByLabelText("Name");
  await user.clear(name);
  await user.type(name, "Saved product");
  const headerSave = screen.getByRole("button", { name: "Save" });
  await user.click(headerSave);

  expect(headerSave).toHaveTextContent("Saving…");
  expect(headerSave).toBeDisabled();
  await user.click(headerSave);
  expect(updateProduct).toHaveBeenCalledTimes(1);
  expect(transitionProduct).not.toHaveBeenCalled();

  await act(async () => {
    request.resolve({ product: saved });
  });
  expect(
    await screen.findByRole("heading", { name: "Saved product", level: 2 })
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  const productActions = await openProductActions(user);
  expect(
    within(productActions).getByRole("menuitem", { name: "Archive" })
  ).toBeEnabled();
});

it("header Save preserves and focuses a backend-identified invalid field", async () => {
  const user = userEvent.setup();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product: productFixture() });
  updateProduct.mockRejectedValue(
    Object.assign(new Error("Product name is invalid."), {
      code: "CATALOG_VALIDATION_ERROR",
      details: {
        fields: [
          {
            entity: "product",
            field: "name",
            message: "Product name is invalid.",
          },
        ],
      },
    })
  );
  renderProductPage();

  const name = await screen.findByLabelText("Name");
  await user.clear(name);
  await user.type(name, "Keep this edit");
  await user.click(screen.getByRole("button", { name: "Save" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Product name is invalid."
  );
  await waitFor(() => expect(name).toHaveFocus());
  expect(name).toHaveValue("Keep this edit");
  expect(name).toHaveAttribute("aria-invalid", "true");
});

it("shows Admin-only irreversible product deletion and uses the versioned API", async () => {
  const user = userEvent.setup(),
    product = productFixture();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product });
  deleteProduct.mockResolvedValue({ deletedProductId: product.id });
  renderProductPage({ id: "admin-id", role: "admin" });

  const productActions = await openProductActions(user);
  await user.click(
    within(productActions).getByRole("menuitem", { name: "Delete product" })
  );
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "Permanently delete Product under edit?"
  );
  expect(screen.getByRole("dialog")).toHaveTextContent("cannot be undone");
  await user.click(screen.getByRole("button", { name: "Delete permanently" }));

  await waitFor(() =>
    expect(deleteProduct).toHaveBeenCalledWith("product-id", 1)
  );
  expect(await screen.findByText("Product list")).toBeInTheDocument();
});

it("does not offer permanent product deletion to Staff", async () => {
  const user = userEvent.setup();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product: productFixture() });
  renderProductPage({ id: "staff-id", role: "staff" });

  const productActions = await openProductActions(user);
  expect(
    within(productActions).getByRole("menuitem", { name: "Archive" })
  ).toBeEnabled();
  expect(
    within(productActions).queryByRole("menuitem", { name: "Delete product" })
  ).not.toBeInTheDocument();
  await user.keyboard("{Escape}");
  await openVariantsModal(user);
  expect(
    screen.queryByRole("button", { name: /Delete Variation/ })
  ).not.toBeInTheDocument();
});

it("offers status-safe permanent deletion controls to Admin only", async () => {
  const user = userEvent.setup(),
    activeVariant = {
      id: "active-variant",
      sku: "ACTIVE-01",
      regularPriceCents: 1000,
      calculatedRegularPriceCents: 1000,
      isRegularPriceOverridden: false,
      salePriceCents: null,
      galleryImageId: null,
      lowStockThreshold: null,
      isDefault: true,
      isActive: true,
      version: 1,
      optionValueIds: [],
    },
    archivedVariant = {
      ...activeVariant,
      id: "archived-variant",
      sku: "ARCHIVED-01",
      isDefault: false,
      isActive: false,
    };
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({
    product: productFixture({
      status: "active",
      variants: [activeVariant, archivedVariant],
    }),
  });
  const view = renderProductPage({ id: "admin-id", role: "admin" });

  let productActions = await openProductActions(user);
  expect(
    within(productActions).getByRole("menuitem", { name: "Archive" })
  ).toBeEnabled();
  expect(
    within(productActions).queryByRole("menuitem", { name: "Delete product" })
  ).not.toBeInTheDocument();
  await user.keyboard("{Escape}");
  await openVariantsModal(user);
  expect(
    screen.queryByRole("button", { name: "Delete Variation ACTIVE-01" })
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Delete Variation ARCHIVED-01" })
  ).toBeEnabled();

  view.unmount();
  getProduct.mockResolvedValue({
    product: productFixture({
      status: "archived",
      variants: [activeVariant, archivedVariant],
    }),
  });
  renderProductPage({ id: "admin-id", role: "admin" });

  productActions = await openProductActions(user);
  expect(
    within(productActions).getByRole("menuitem", { name: "Restore to Draft" })
  ).toBeEnabled();
  expect(
    within(productActions).getByRole("menuitem", { name: "Delete product" })
  ).toBeEnabled();
  await user.keyboard("{Escape}");
  await openVariantsModal(user);
  expect(
    screen.getByRole("button", { name: "Delete Variation ACTIVE-01" })
  ).toBeEnabled();
  expect(
    screen.getByRole("button", { name: "Delete Variation ARCHIVED-01" })
  ).toBeEnabled();
});

it("deletes a persisted mistaken variant through confirmation without touching its image", async () => {
  const user = userEvent.setup(),
    variant = {
      id: "variant-id",
      sku: "MISTAKE-01",
      regularPriceCents: 1000,
      calculatedRegularPriceCents: 1000,
      isRegularPriceOverridden: true,
      salePriceCents: null,
      galleryImageId: "gallery-image",
      lowStockThreshold: null,
      isDefault: true,
      isActive: true,
      version: 3,
      optionValueIds: [],
    },
    product = productFixture({ variants: [variant] }),
    refreshed = productFixture({ version: 2, variants: [] });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct
    .mockResolvedValueOnce({ product })
    .mockResolvedValueOnce({ product: refreshed });
  deleteProductVariant.mockResolvedValue({
    deletedVariantId: variant.id,
    productVersion: 2,
    writtenOffInventoryQuantity: 2,
  });
  renderProductPage({ id: "admin-id", role: "admin" });
  await openVariantsModal(user);

  await user.click(
    await screen.findByRole("button", { name: "Delete Variation MISTAKE-01" })
  );
  const confirmation = screen.getByRole("dialog", {
    name: "Permanently delete Variation MISTAKE-01?",
  });
  expect(confirmation).toHaveTextContent(
    "The assigned gallery image will remain"
  );
  await user.click(
    within(confirmation).getByRole("button", { name: "Delete permanently" })
  );

  await waitFor(() =>
    expect(deleteProductVariant).toHaveBeenCalledWith(
      "product-id",
      "variant-id",
      { productVersion: 1, version: 3 }
    )
  );
  expect(await screen.findByText(/permanently deleted/)).toHaveTextContent(
    "MISTAKE-01"
  );
  expect(screen.getByText(/permanently deleted/)).toHaveTextContent(
    "2 unit(s) were written off"
  );
});

it("keeps variant form data when the backend blocks permanent deletion", async () => {
  const user = userEvent.setup(),
    variant = {
      id: "variant-id",
      sku: "HISTORY-01",
      regularPriceCents: 1400,
      calculatedRegularPriceCents: 1000,
      isRegularPriceOverridden: true,
      salePriceCents: null,
      galleryImageId: null,
      lowStockThreshold: null,
      isDefault: true,
      isActive: true,
      version: 4,
      optionValueIds: [],
    };
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({
    product: productFixture({ variants: [variant] }),
  });
  deleteProductVariant.mockRejectedValue({
    message: "SKU HISTORY-01 has active reservations. Resolve them first.",
    code: "VARIANT_DELETE_BLOCKED",
  });
  renderProductPage({ id: "admin-id", role: "admin" });
  await openVariantsModal(user);

  await user.click(
    await screen.findByRole("button", { name: "Delete Variation HISTORY-01" })
  );
  await user.click(screen.getByRole("button", { name: "Delete permanently" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Resolve them first"
  );
  expect(screen.getByLabelText("Regular price for HISTORY-01")).toHaveValue(
    "14.00"
  );
});

it("removes an unsaved local variant without calling the delete API", async () => {
  const user = userEvent.setup(),
    variant = {
      id: "local-variant",
      sku: "LOCAL-01",
      regularPriceCents: 1000,
      calculatedRegularPriceCents: 1000,
      isRegularPriceOverridden: false,
      salePriceCents: null,
      isDefault: true,
      isActive: true,
      optionValueIds: [],
    };
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({
    product: productFixture({ variants: [variant] }),
  });
  renderProductPage({ id: "admin-id", role: "admin" });
  await openVariantsModal(user);

  await user.click(
    await screen.findByRole("button", { name: "Delete Variation LOCAL-01" })
  );
  await user.click(screen.getByRole("button", { name: "Delete permanently" }));

  expect(
    await screen.findByText(/Unsaved Variation LOCAL-01 removed/)
  ).toBeVisible();
  expect(deleteProductVariant).not.toHaveBeenCalled();
});

it("requires explicit confirmation before removing all variants and combining stock", async () => {
  const user = userEvent.setup(),
    variant = {
      id: "variant-id",
      sku: "CONFIG-01",
      regularPriceCents: 1000,
      calculatedRegularPriceCents: 1000,
      isRegularPriceOverridden: false,
      salePriceCents: null,
      galleryImageId: null,
      lowStockThreshold: null,
      isDefault: true,
      isActive: true,
      version: 1,
      optionValueIds: [],
    },
    product = productFixture({
      sellableMode: "configurable",
      variants: [variant],
    });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product });
  removeAllProductVariants.mockResolvedValue({
    removedVariantCount: 1,
    transferredQuantity: 4,
  });
  renderProductPage({ id: "admin-id", role: "admin" });

  await user.click(
    await screen.findByRole("button", { name: "Manage variants" })
  );
  await user.type(await screen.findByLabelText("Product SKU"), "SIMPLE-01");
  await user.click(
    screen.getByRole("button", {
      name: "Remove all Variations",
    })
  );
  expect(removeAllProductVariants).not.toHaveBeenCalled();
  const confirmation = screen.getByRole("dialog", {
    name: "Remove all Variations?",
  });
  expect(confirmation).toHaveTextContent("Your Options will remain");
  await user.click(
    within(confirmation).getByRole("button", {
      name: "Remove all Variations",
    })
  );

  await waitFor(() =>
    expect(removeAllProductVariants).toHaveBeenCalledWith("product-id", {
      version: 1,
      productSku: "SIMPLE-01",
      productSalePriceCents: null,
      productLowStockThreshold: null,
      confirmRemoval: true,
    })
  );
});

it("renders a true zero-variant Simple product with product-level SKU and stock", async () => {
  const simpleProduct = productFixture({
    sellableMode: "simple",
    simpleSku: "SIMPLE-ZERO",
    onHandQuantity: 9,
    variants: [],
  });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product: simpleProduct });
  renderProductPage({ id: "admin-id", role: "admin" });

  expect(await screen.findByLabelText("Product SKU")).toHaveValue(
    "SIMPLE-ZERO"
  );
  expect(screen.queryByText(/Selling mode/i)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/Regular price for/)).not.toBeInTheDocument();
});

it("edits an Active variant SKU in the normal variant card", async () => {
  const user = userEvent.setup(),
    variant = {
      id: "variant-id",
      sku: "OLD-SKU",
      regularPriceCents: 1000,
      calculatedRegularPriceCents: 1000,
      isRegularPriceOverridden: false,
      salePriceCents: null,
      galleryImageId: null,
      lowStockThreshold: null,
      isDefault: true,
      isActive: true,
      version: 3,
      optionValueIds: [],
    },
    product = productFixture({
      status: "active",
      sellableMode: "configurable",
      version: 4,
      variants: [variant],
    });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product });
  updateProductVariant.mockResolvedValue({ productVersion: 5 });
  renderProductPage({ id: "admin-id", role: "admin" });
  await openVariantsModal(user);

  const skuInput = await screen.findByLabelText("SKU");
  await user.clear(skuInput);
  await user.type(skuInput, "NEW-SKU");
  await user.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() =>
    expect(updateProductVariant).toHaveBeenCalledWith(
      "product-id",
      "variant-id",
      expect.objectContaining({
        sku: "NEW-SKU",
        version: 3,
        productVersion: 4,
      })
    )
  );
  expect(await screen.findByText("All changes saved.")).toBeVisible();
});

it("shows balanced first-variant stock allocation without conversion terminology", async () => {
  const user = userEvent.setup(),
    setAllocation = vi.fn();
  render(
    <ProductVariantEditor
      optionTypes={[
        {
          id: "pack-type",
          name: "Pack",
          isActive: true,
          values: [{ id: "single", value: "Single", isActive: true }],
        },
      ]}
      variants={[
        {
          id: "first-variant",
          sku: "FIRST-01",
          regularPriceCents: 1000,
          isRegularPriceOverridden: true,
          salePriceCents: null,
          lowStockThreshold: null,
          isDefault: false,
          isActive: true,
          optionValueIds: ["single"],
        },
      ]}
      setVariants={vi.fn()}
      stockAllocations={{}}
      onStockAllocationChange={setAllocation}
      sourceStockQuantity={5}
    />
  );
  expect(screen.getByText("0 of 5 units assigned")).toBeVisible();
  expect(
    screen.queryByText(/convert|configurable|simple/i)
  ).not.toBeInTheDocument();
  await user.type(screen.getByLabelText("Starting stock for FIRST-01"), "5");
  expect(setAllocation).toHaveBeenCalledWith("first-variant", 5);
});

it("shows permanent Option deletion only from authoritative archived state", () => {
  const { rerender } = render(
    <ProductOptionsEditor
      optionTypes={[
        {
          id: "persisted-option",
          name: "Shade",
          createdAt: "2026-08-01",
          archivedAt: null,
          isActive: false,
          values: [],
        },
      ]}
      setOptionTypes={vi.fn()}
      canDelete
      onRequestDeleteType={vi.fn()}
    />
  );
  expect(
    screen.queryByRole("button", { name: "Delete option" })
  ).not.toBeInTheDocument();
  rerender(
    <ProductOptionsEditor
      optionTypes={[
        {
          id: "persisted-option",
          name: "Shade",
          createdAt: "2026-08-01",
          archivedAt: "2026-08-02",
          isActive: false,
          values: [],
        },
      ]}
      setOptionTypes={vi.fn()}
      canDelete
      onRequestDeleteType={vi.fn()}
    />
  );
  expect(screen.getByRole("button", { name: "Delete option" })).toBeVisible();
});

it("returns an Active product to Draft through a confirmed versioned action", async () => {
  const user = userEvent.setup(),
    product = productFixture({ status: "active", sellableMode: "simple" });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product });
  transitionProduct.mockResolvedValue({
    product: { ...product, status: "draft" },
  });
  renderProductPage({ id: "admin-id", role: "admin" });

  const productActions = await openProductActions(user);
  await user.click(
    within(productActions).getByRole("menuitem", { name: "Return to Draft" })
  );
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Continue" })
  );
  await waitFor(() =>
    /* Four arguments, not three. `transitionProduct(id, action, version,
       edits = undefined)` gained the trailing edits parameter, and the page
       passes it explicitly as undefined for every action except activate.
       That is equivalent to omitting it at runtime, but toHaveBeenCalledWith
       matches on arity, so the assertion has to name it. */
    expect(transitionProduct).toHaveBeenCalledWith(
      "product-id",
      "draft",
      product.version,
      undefined
    )
  );
});

it("preserves edits and focuses the exact backend-identified invalid Option", async () => {
  const user = userEvent.setup(),
    product = productFixture({
      optionTypes: [
        {
          id: "option-id",
          name: "Weight",
          isActive: true,
          values: [],
        },
      ],
    });
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product });
  saveConfiguration.mockRejectedValue(
    Object.assign(new Error("An Option named ‘Weight’ already exists."), {
      code: "OPTION_NAME_CONFLICT",
      details: {
        fields: [
          {
            entity: "option",
            entityId: "option-id",
            field: "name",
            message: "An Option named ‘Weight’ already exists.",
          },
        ],
      },
    })
  );
  renderProductPage();
  await openOptionsModal(user);

  const optionName = await screen.findByLabelText("Option type");
  await user.clear(optionName);
  await user.type(optionName, " weight ");
  await user.click(screen.getByRole("button", { name: "Save" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "An Option named ‘Weight’ already exists."
  );
  await waitFor(() => expect(optionName).toHaveFocus());
  expect(optionName).toHaveValue(" weight ");
  expect(optionName).toHaveAttribute("aria-invalid", "true");
  expect(optionName.closest("fieldset")).toHaveClass("invalid-card");
});

it("prevents duplicate product creation while the first request is pending", async () => {
  const user = userEvent.setup(),
    request = deferred();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  createProduct.mockReturnValue(request.promise);
  render(
    <MemoryRouter initialEntries={["/admin/products/new"]}>
      <Routes>
        <Route
          path="/admin/products/:id"
          element={<AdminProductEditorPage />}
        />
      </Routes>
    </MemoryRouter>
  );
  await user.type(await screen.findByLabelText("Name"), "One Draft");
  expect(screen.queryByLabelText(/slug/i)).not.toBeInTheDocument();
  const submit = screen.getByRole("button", { name: "Save" });
  await user.click(submit);
  expect(submit).toBeDisabled();
  await user.click(submit);
  expect(createProduct).toHaveBeenCalledTimes(1);
  expect(createProduct.mock.calls[0][0]).not.toHaveProperty("slug");
});

it("keeps one semantic form and one Details card on a new product", async () => {
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  render(
    <MemoryRouter initialEntries={["/admin/products/new"]}>
      <Routes>
        <Route
          path="/admin/products/:id"
          element={<AdminProductEditorPage />}
        />
      </Routes>
    </MemoryRouter>
  );

  const details = await screen.findByRole("heading", {
    name: "Description and details",
  });
  expect(details.closest("form")).toHaveAttribute("id", "product-basics-form");
  expect(screen.getAllByLabelText("Description")).toHaveLength(1);
  expect(document.querySelector(".product-editor-grid")).toHaveClass(
    "is-new-product"
  );
  expect(
    screen.queryByRole("button", { name: "Product actions" })
  ).not.toBeInTheDocument();
});

it("globally saves only current dirty sections with chained product versions", async () => {
  const user = userEvent.setup(),
    product = productFixture();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product });
  listProducts.mockResolvedValue({
    products: [
      {
        id: "companion",
        name: "Companion",
        status: "active",
        primaryImage: { id: "image-id", version: 2, altText: "Companion" },
      },
    ],
  });
  updateProduct.mockResolvedValue({
    product: { ...product, name: "Renamed", version: 2 },
  });
  saveQuickFacts.mockResolvedValue({ version: 3 });
  saveCompleteLook.mockResolvedValue({ version: 4 });
  renderProductPage();

  const name = await screen.findByLabelText("Name");
  await user.clear(name);
  await user.type(name, "Renamed");
  expect(screen.queryByRole("heading", { name: /Quick Facts/ })).toBeNull();
  await user.click(
    await screen.findByRole("button", {
      name: "Add Companion to Complete the Look",
    })
  );
  await user.click(screen.getByRole("button", { name: "Save" }));

  await screen.findByText("All changes saved.");
  expect(saveQuickFacts).not.toHaveBeenCalled();
  expect(saveCompleteLook).toHaveBeenCalledWith("product-id", {
    version: 2,
    relatedProductIds: ["companion"],
  });
  expect(saveConfiguration).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  expect(screen.getAllByRole("img", { name: "Companion" })[0]).toHaveAttribute(
    "loading",
    "lazy"
  );
});

it("edits a Custom Set through SKU search and the global Save", async () => {
  const user = userEvent.setup();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({
    product: productFixture({
      setType: "custom",
      simpleSku: "SET-ONE",
      setComponents: [
        {
          sku: "ITEM-ONE",
          productName: "First item",
          requiredQuantity: 1,
          availableQuantity: 8,
          primaryImage: null,
        },
      ],
    }),
  });
  searchSetComponentSkus.mockResolvedValue({
    items: [
      {
        sku: "ITEM-TWO",
        productName: "Second item",
        availableQuantity: 4,
        primaryImage: { id: "image-two", version: 2, altText: "Second" },
      },
    ],
  });
  saveSetConfiguration.mockResolvedValue({ version: 2, setType: "custom" });
  renderProductPage();

  expect(
    await screen.findByRole("heading", { name: "Items in this Set" })
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Add option" })
  ).not.toBeInTheDocument();
  await user.type(
    screen.getByRole("combobox", { name: "Search product or SKU" }),
    "ITEM-TWO"
  );
  await user.click(await screen.findByRole("option", { name: /Second item/ }));
  expect(screen.getAllByAltText("Second")[0]).toHaveAttribute(
    "loading",
    "lazy"
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(saveSetConfiguration).toHaveBeenCalledWith("product-id", {
      version: 1,
      setType: "custom",
      components: [
        { sku: "ITEM-ONE", requiredQuantity: 1 },
        { sku: "ITEM-TWO", requiredQuantity: 1 },
      ],
    })
  );
  expect(updateProduct).not.toHaveBeenCalled();
  expect(await screen.findByText("All changes saved.")).toBeInTheDocument();
});

it("shows Custom Set range pricing without a parent Base Price", async () => {
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({
    product: productFixture({
      setType: "custom",
      basePriceCents: null,
      simpleSku: null,
      customSetPricing: {
        mode: "automatic",
        discountBasisPoints: null,
        manualPriceCents: null,
      },
      customSetGroups: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          name: "Choose item",
          requiredQuantity: 1,
          choices: [
            {
              sku: "ITEM-ONE",
              productName: "First item",
              effectivePriceCents: 2000,
            },
            {
              sku: "ITEM-TWO",
              productName: "Second item",
              effectivePriceCents: 3000,
            },
          ],
        },
        {
          id: "22222222-2222-4222-8222-222222222222",
          name: "Palette",
          requiredQuantity: 1,
          choices: [
            {
              sku: "PALETTE",
              productName: "Palette",
              effectivePriceCents: 1500,
            },
          ],
        },
      ],
    }),
  });
  renderProductPage();

  expect(await screen.findByText("Automatic calculated range")).toBeVisible();
  expect(screen.queryByLabelText("Base price (USD)")).not.toBeInTheDocument();
  expect(screen.getAllByText("USD 35.00 – USD 45.00")).toHaveLength(2);
});

it("keeps Custom Set group edits after a server validation error", async () => {
  const user = userEvent.setup();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({
    product: productFixture({
      setType: "custom",
      basePriceCents: null,
      simpleSku: null,
      customSetPricing: {
        mode: "automatic",
        discountBasisPoints: null,
        manualPriceCents: null,
      },
      customSetGroups: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          name: "First group",
          requiredQuantity: 1,
          choices: [
            {
              sku: "ITEM-ONE",
              productName: "First item",
              effectivePriceCents: 2000,
            },
          ],
        },
        {
          id: "22222222-2222-4222-8222-222222222222",
          name: "Second group",
          requiredQuantity: 1,
          choices: [
            {
              sku: "ITEM-TWO",
              productName: "Second item",
              effectivePriceCents: 2500,
            },
          ],
        },
      ],
    }),
  });
  saveSetConfiguration.mockRejectedValue({
    message: "Every Custom Set group requires an eligible choice.",
    details: {
      fields: [
        {
          field: "setComponents",
          entity: "set",
          message: "Every Custom Set group requires an eligible choice.",
        },
      ],
    },
  });
  renderProductPage();

  const quantity = (await screen.findAllByLabelText("Quantity in set"))[0];
  await user.clear(quantity);
  await user.type(quantity, "2");
  await user.click(screen.getByRole("button", { name: "Save" }));

  expect(
    await screen.findAllByText(
      "Every Custom Set group requires an eligible choice."
    )
  ).not.toHaveLength(0);
  expect(quantity).toHaveValue(2);
  expect(updateProduct).not.toHaveBeenCalled();
});

it("uses a normal editor header and reveals an accessible Back-to-top control", async () => {
  const user = userEvent.setup();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product: productFixture() });
  renderProductPage();

  const backLink = await screen.findByRole("link", {
      name: /Back to Products/,
    }),
    header = backLink.parentElement.parentElement;
  expect(header).toHaveClass("product-editor-header");
  expect(header).not.toHaveClass("product-editor-sticky-header");
  expect(screen.queryByRole("button", { name: "Back to top" })).toBeNull();

  act(() => {
    window.scrollY = 600;
    window.dispatchEvent(new Event("scroll"));
  });
  const backToTop = await screen.findByRole("button", { name: "Back to top" });
  await user.click(backToTop);
  expect(window.scrollTo).toHaveBeenCalledWith({
    top: 0,
    behavior: "smooth",
  });

  act(() => {
    window.scrollY = 100;
    window.dispatchEvent(new Event("scroll"));
  });
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Back to top" })).toBeNull()
  );
});

it("requires confirmation before hiding persisted Custom Set items", async () => {
  const user = userEvent.setup();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({
    product: productFixture({
      setType: "custom",
      setComponents: [
        {
          sku: "ITEM-ONE",
          productName: "First item",
          requiredQuantity: 1,
          availableQuantity: 1,
        },
      ],
    }),
  });
  renderProductPage();
  const select = await screen.findByRole("combobox", {
    name: /^Set & Bundles/,
  });
  await user.selectOptions(select, "none");
  expect(confirm).toHaveBeenCalledOnce();
  expect(select).toHaveValue("custom");
  expect(screen.getByText("First item")).toBeInTheDocument();
  confirm.mockRestore();
});
