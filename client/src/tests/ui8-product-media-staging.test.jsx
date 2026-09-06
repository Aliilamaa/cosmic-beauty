import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminProductEditorPage from "../pages/AdminProductEditorPage.jsx";
import { MAX_IMAGES } from "../utils/productImages.js";
import {
  createStagedImage,
  partialUploadMessage,
  pruneUploaded,
  remainingCapacity,
} from "../utils/stagedImages.js";
import {
  createProduct,
  getProduct,
  getSimilarProducts,
  listBrands,
  listCategories,
  uploadProductImage,
} from "../services/catalogApi.js";

vi.mock("../services/catalogApi.js", () => ({
  listProducts: vi.fn(async () => ({ products: [] })),
  listCategories: vi.fn(async () => ({ categories: [] })),
  listBrands: vi.fn(async () => ({ brands: [] })),
  getProduct: vi.fn(),
  getProductActivationIssues: vi.fn(async () => ({ issues: [] })),
  getSimilarProducts: vi.fn(async () => ({ products: [] })),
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
  deleteProductOptionType: vi.fn(),
  deleteProductOptionValue: vi.fn(),
  restoreProductImage: vi.fn(),
  reorderProductImages: vi.fn(),
  replaceProductImage: vi.fn(),
  uploadProductImage: vi.fn(),
  updateProductVariant: vi.fn(),
  productImageUrl: vi.fn(() => "/synthetic.webp"),
}));

const file = (name, type = "image/jpeg", size = 1024) => {
  const created = new File(["x"], name, { type });
  /* File.size is read-only and derives from the parts, so an oversized
     fixture has to be declared rather than constructed. */
  Object.defineProperty(created, "size", { value: size });
  return created;
};

function createdProduct(overrides = {}) {
  return {
    id: "new-product-id",
    name: "Moon Serum",
    status: "draft",
    version: 1,
    sellableMode: "simple",
    setType: "none",
    quickFacts: [],
    images: [],
    completeLook: [],
    optionTypes: [],
    variants: [],
    ...overrides,
  };
}

/** Starts on /new so no product exists yet. */
function renderNewProduct() {
  return render(
    <MemoryRouter initialEntries={["/admin/products/new"]}>
      <Routes>
        <Route
          path="/admin/products/:id"
          element={<AdminProductEditorPage />}
        />
        <Route path="/admin/products" element={<p>Product list</p>} />
      </Routes>
    </MemoryRouter>
  );
}

async function openMediaModal(user) {
  await user.click(await screen.findByRole("button", { name: "Manage media" }));
  return screen.getByRole("dialog", { name: "Manage product media" });
}

const queue = () => document.querySelector(".staged-queue");
const items = () => [...document.querySelectorAll(".staged-queue-item")];
const stateOf = (index) =>
  items()[index].querySelector(".staged-queue-state").textContent;

async function stage(user, names) {
  const input = queue().querySelector("input[type='file']");
  await user.upload(
    input,
    names.map((name) => file(name))
  );
}

async function fillName(user, value = "Moon Serum") {
  const nameField = screen.getByLabelText(/name/i);
  await user.clear(nameField);
  await user.type(nameField, value);
}

beforeEach(() => {
  vi.clearAllMocks();
  /* clearAllMocks wipes call history but leaves queued once-implementations
     in place, so a mockResolvedValueOnce left over from an earlier test
     answers the next one's first call. These two are the only mocks driven
     by once-queues here, so they get a full reset. */
  createProduct.mockReset();
  uploadProductImage.mockReset();
  listCategories.mockResolvedValue({ categories: [] });
  listBrands.mockResolvedValue({ brands: [] });
  getSimilarProducts.mockResolvedValue({ products: [] });
  getProduct.mockResolvedValue({ product: createdProduct() });
});

describe("UI-8 Product Media — staged uploads on New Product", () => {
  it("exposes media from the current product-editor launcher", async () => {
    const user = userEvent.setup();
    renderNewProduct();
    expect(
      await screen.findByRole("heading", { name: "Product media" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /product basics/i })
    ).toBeInTheDocument();
    expect(await openMediaModal(user)).toBeInTheDocument();
  });

  it("accepts images before any product exists, and says why they wait", async () => {
    const user = userEvent.setup();
    renderNewProduct();
    await openMediaModal(user);

    await stage(user, ["one.jpg", "two.jpg"]);

    expect(items()).toHaveLength(2);
    expect(stateOf(0)).toBe("Pending");
    expect(
      screen.getByText("These upload when you save the product.")
    ).toBeInTheDocument();
    // Nothing was sent: there is no id to send it to.
    expect(uploadProductImage).not.toHaveBeenCalled();
    expect(createProduct).not.toHaveBeenCalled();
  });

  it("keeps every staged file when product creation fails", async () => {
    const user = userEvent.setup();
    createProduct.mockRejectedValue(new Error("Name already exists."));
    renderNewProduct();
    await openMediaModal(user);

    await stage(user, ["one.jpg", "two.jpg"]);
    await fillName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));

    await screen.findByText("Name already exists.", undefined, {
      timeout: 5000,
    });
    // No product, so nothing could upload — and nothing was lost.
    expect(uploadProductImage).not.toHaveBeenCalled();
    expect(items()).toHaveLength(2);
    expect(stateOf(0)).toBe("Pending");
    expect(stateOf(1)).toBe("Pending");
  });

  it("creates the draft, uploads the queue, and reports success", async () => {
    const user = userEvent.setup();
    createProduct.mockResolvedValue({ product: createdProduct() });
    uploadProductImage
      .mockResolvedValueOnce({ image: { id: "i1" }, productVersion: 2 })
      .mockResolvedValueOnce({ image: { id: "i2" }, productVersion: 3 });
    renderNewProduct();
    await openMediaModal(user);

    await stage(user, ["one.jpg", "two.jpg"]);
    await fillName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));

    await screen.findByText("Draft created and 2 images uploaded.", undefined, {
      timeout: 5000,
    });
    expect(uploadProductImage).toHaveBeenCalledTimes(2);
    // Version chains across the batch.
    expect(uploadProductImage.mock.calls[0][1].expectedVersion).toBe(1);
    expect(uploadProductImage.mock.calls[1][1].expectedVersion).toBe(2);
    // Confirmed uploads are the only thing that leaves the queue.
    await waitFor(() => expect(items()).toHaveLength(0), { timeout: 5000 });
  });

  it("preserves the draft and the failed file when one upload fails", async () => {
    const user = userEvent.setup();
    createProduct.mockResolvedValue({ product: createdProduct() });
    uploadProductImage
      .mockResolvedValueOnce({ image: { id: "i1" }, productVersion: 2 })
      .mockRejectedValueOnce(new Error("Storage unavailable."));
    renderNewProduct();
    await openMediaModal(user);

    await stage(user, ["one.jpg", "two.jpg"]);
    await fillName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));

    // Never a clean success while an image failed.
    await screen.findByText(/1 of 2 images uploaded — 1 failed/, undefined, {
      timeout: 5000,
    });
    expect(screen.queryByText(/^All changes saved\.$/)).toBeNull();
    expect(screen.queryByText(/Draft created and/)).toBeNull();

    // The draft survived the failure.
    expect(createProduct).toHaveBeenCalledTimes(1);
    // The succeeded one left; the failed one stayed, with its reason.
    await waitFor(() => expect(items()).toHaveLength(1), { timeout: 5000 });
    expect(stateOf(0)).toBe("Failed");
    expect(screen.getByText("Storage unavailable.")).toBeInTheDocument();
    expect(
      within(items()[0]).getByRole("button", { name: "Retry" })
    ).toBeInTheDocument();
  });

  it("retries only the failed file and never recreates the product", async () => {
    const user = userEvent.setup();
    createProduct.mockResolvedValue({ product: createdProduct() });
    uploadProductImage
      .mockResolvedValueOnce({ image: { id: "i1" }, productVersion: 2 })
      .mockRejectedValueOnce(new Error("Storage unavailable."));
    renderNewProduct();
    await openMediaModal(user);

    await stage(user, ["one.jpg", "two.jpg"]);
    await fillName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/1 of 2 images uploaded — 1 failed/, undefined, {
      timeout: 5000,
    });

    uploadProductImage.mockResolvedValueOnce({
      image: { id: "i2" },
      productVersion: 3,
    });
    await user.click(within(items()[0]).getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(items()).toHaveLength(0), { timeout: 5000 });
    // Three upload attempts total; the product was created exactly once.
    expect(uploadProductImage).toHaveBeenCalledTimes(3);
    expect(createProduct).toHaveBeenCalledTimes(1);
  });

  it("survives the new to edit transition with the queue intact", async () => {
    const user = userEvent.setup();
    createProduct.mockResolvedValue({ product: createdProduct() });
    uploadProductImage.mockRejectedValue(new Error("Storage unavailable."));
    renderNewProduct();
    await openMediaModal(user);

    await stage(user, ["one.jpg"]);
    await fillName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));

    // The route moved to the created id and the manager mounted, yet the
    // staged entry is still on screen rather than lost with the remount.
    await screen.findByText(/1 image failed to upload/, undefined, {
      timeout: 5000,
    });
    expect(items()).toHaveLength(1);
    expect(stateOf(0)).toBe("Failed");
  });

  it("constrains the picker to the accepted image types", async () => {
    const user = userEvent.setup();
    renderNewProduct();
    await openMediaModal(user);
    /* The browser filter is the first line of defence -- user-event honours
       it, which is why the wrong-type path is asserted against the model
       below rather than through this input. */
    expect(queue().querySelector("input[type='file']")).toHaveAttribute(
      "accept",
      "image/jpeg,image/png,image/webp"
    );
  });
});

describe("UI-8 Product Media — staged file validation", () => {
  it("fails a wrong-type file at pick time and never offers a retry", () => {
    const entry = createStagedImage(file("notes.pdf", "application/pdf"));
    expect(entry.state).toBe("failed");
    expect(entry.error).toBe("Image must be a JPEG, PNG, or WebP image.");
    // Permanent: no amount of retrying makes a PDF a JPEG.
    expect(entry.permanent).toBe(true);
    // No preview was created, so there is no object URL to leak.
    expect(entry.previewUrl).toBe("");
  });

  it("fails an oversized file at pick time", () => {
    const big = file("huge.jpg", "image/jpeg", 4 * 1024 * 1024);
    const entry = createStagedImage(big);
    expect(entry.state).toBe("failed");
    expect(entry.error).toBe("Image must be no larger than 3 MB.");
    expect(entry.permanent).toBe(true);
  });

  it("stages an acceptable file as pending and retryable", () => {
    const entry = createStagedImage(file("ok.jpg"));
    expect(entry.state).toBe("staged");
    expect(entry.error).toBe("");
    expect(entry.permanent).toBe(false);
  });

  it("counts outstanding staged files against the real six-image cap", () => {
    const staged = [createStagedImage(file("a.jpg"))];
    // Four already in the gallery plus one waiting leaves one slot.
    expect(remainingCapacity(4, staged)).toBe(1);
    // Confirmed uploads no longer occupy a slot of their own.
    expect(remainingCapacity(4, [{ ...staged[0], state: "uploaded" }])).toBe(2);
  });

  it("only ever removes confirmed uploads from the queue", () => {
    const kept = pruneUploaded([
      { clientId: "a", state: "uploaded" },
      { clientId: "b", state: "failed" },
      { clientId: "c", state: "staged" },
    ]);
    expect(kept.map((entry) => entry.clientId)).toEqual(["b", "c"]);
  });

  it("never phrases a partly failed save as a success", () => {
    expect(partialUploadMessage(1, 1, true)).toMatch(
      /Draft created\. 1 of 2 images uploaded — 1 failed/
    );
    expect(partialUploadMessage(0, 2, true)).toMatch(
      /Draft created\. 2 images failed to upload/
    );
    for (const message of [
      partialUploadMessage(1, 1, true),
      partialUploadMessage(0, 2, true),
    ])
      expect(message).not.toMatch(/saved|success/i);
  });

  it("counts staged files toward the existing six-image limit", async () => {
    const user = userEvent.setup();
    renderNewProduct();
    await openMediaModal(user);

    expect(MAX_IMAGES).toBe(6);
    await stage(user, ["1.jpg", "2.jpg", "3.jpg", "4.jpg", "5.jpg", "6.jpg"]);

    expect(items()).toHaveLength(6);
    expect(screen.getByText("Image limit reached.")).toBeInTheDocument();

    // A seventh is refused rather than queued to fail after create.
    await stage(user, ["7.jpg"]);
    expect(items()).toHaveLength(6);
  });

  it("lets a staged file be removed before it is sent", async () => {
    const user = userEvent.setup();
    renderNewProduct();
    await openMediaModal(user);

    await stage(user, ["one.jpg"]);
    await user.click(
      screen.getByRole("button", { name: "Remove one.jpg from the queue" })
    );
    expect(items()).toHaveLength(0);
  });
});
