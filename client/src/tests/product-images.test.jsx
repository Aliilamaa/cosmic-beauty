import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import ProductImageManager from "../components/ProductImageManager.jsx";
import {
  archiveProductImage,
  productImageUrl,
  reorderProductImages,
  replaceProductImage,
  restoreProductImage,
  uploadProductImage,
} from "../services/catalogApi.js";

vi.mock("../services/catalogApi.js", () => ({
  archiveProductImage: vi.fn(),
  restoreProductImage: vi.fn(),
  reorderProductImages: vi.fn(),
  replaceProductImage: vi.fn(),
  uploadProductImage: vi.fn(),
  productImageUrl: vi.fn((id) => `/images/${id}`),
}));

function image(overrides = {}) {
  return {
    id: "image-id",
    version: 1,
    altText: "Synthetic product",
    displayOrder: 0,
    mainByteSize: 1000,
    thumbnailByteSize: 500,
    archivedAt: null,
    purgedAt: null,
    ...overrides,
  };
}

function product(overrides = {}) {
  return {
    id: "product-id",
    version: 1,
    status: "draft",
    images: [],
    variants: [],
    ...overrides,
  };
}

function renderManager(overrides = {}, props = {}) {
  const onChanged = props.onChanged ?? vi.fn().mockResolvedValue(undefined);
  const onConflict = props.onConflict ?? vi.fn();
  return {
    onChanged,
    onConflict,
    ...render(
      <ProductImageManager
        product={product(overrides)}
        onChanged={onChanged}
        onConflict={onConflict}
        successAnnouncement={props.successAnnouncement}
      />
    ),
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function openImageActions(user, altText) {
  const trigger = screen.getByRole("button", {
    name: `Actions for ${altText}`,
  });
  await user.click(trigger);
  return {
    trigger,
    menu: within(trigger.closest("article")).getByRole("menu"),
  };
}

async function chooseImageAction(user, altText, actionName) {
  const { trigger, menu } = await openImageActions(user, altText);
  await user.click(within(menu).getByRole("menuitem", { name: actionName }));
  return trigger;
}

async function showArchivedImages(user) {
  await user.click(screen.getByRole("tab", { name: /^Archived images/ }));
}

it("versions the image rendition URL so replacements bypass stale caches", async () => {
  renderManager({ images: [image({ version: 7 })] });
  expect(productImageUrl).toHaveBeenCalledWith("image-id", "main", 7);
  /* The tile no longer renders a second, aria-hidden thumbnail rendition of
     the same picture: it showed the merchant nothing and doubled the height
     of every card. Cache-busting is unaffected -- it is a property of the
     versioned URL, and the thumbnail rendition is still versioned wherever
     it is actually used. */
  expect(productImageUrl).not.toHaveBeenCalledWith("image-id", "thumbnail", 7);
  const actualCatalogApi = await vi.importActual("../services/catalogApi.js");
  expect(actualCatalogApi.productImageUrl("image-id", "main", 7)).toMatch(
    /\/image-id\/main\?v=7$/
  );
});

beforeEach(() => vi.clearAllMocks());

it("shows strict limits, primary state, and honest active and Archived empty states", () => {
  const { rerender } = renderManager();
  expect(
    screen.getByText(/500 KB main \/ 100 KB thumbnail/)
  ).toBeInTheDocument();
  expect(screen.getByText("No active product images.")).toBeInTheDocument();
  expect(screen.getByText("No archived product images.")).toBeInTheDocument();

  rerender(
    <ProductImageManager
      key="product-version-2"
      product={product({ images: [image()] })}
      onChanged={vi.fn()}
      onConflict={vi.fn()}
    />
  );
  expect(screen.getByText("Primary")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /move synthetic product up/i })
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: /move synthetic product down/i })
  ).toBeDisabled();
});

it("uploads sequentially, reports progress, and uses the latest product version", async () => {
  const user = userEvent.setup();
  const secondUpload = deferred();
  const first = new File(["first"], "first.png", { type: "image/png" });
  const second = new File(["second"], "second.webp", { type: "image/webp" });
  uploadProductImage
    .mockResolvedValueOnce({
      image: image({ id: "first-id", altText: "first" }),
      productVersion: 2,
    })
    .mockReturnValueOnce(secondUpload.promise);
  const view = renderManager();

  await user.upload(screen.getByLabelText("Upload images"), [first, second]);
  expect(screen.getByLabelText("Alt text for first.png")).toHaveValue("first");
  expect(screen.getByLabelText("Alt text for second.webp")).toHaveValue(
    "second"
  );
  await user.click(
    screen.getByRole("button", { name: "Upload selected images" })
  );

  expect(await screen.findByText("Uploading 2 of 2.")).toBeInTheDocument();
  expect(uploadProductImage.mock.calls[0]).toEqual([
    "product-id",
    { file: first, altText: "first", expectedVersion: 1 },
  ]);
  expect(uploadProductImage.mock.calls[1]).toEqual([
    "product-id",
    { file: second, altText: "second", expectedVersion: 2 },
  ]);
  secondUpload.resolve({
    image: image({ id: "second-id", altText: "second" }),
    productVersion: 3,
  });
  await waitFor(() => expect(view.onChanged).toHaveBeenCalledOnce());
  const { imageSuccessMessage } = view.onChanged.mock.calls[0][0];
  view.rerender(
    <ProductImageManager
      key="product-version-3"
      product={product({
        version: 3,
        images: [
          image({ id: "first-id", altText: "first" }),
          image({ id: "second-id", altText: "second", displayOrder: 1 }),
        ],
      })}
      onChanged={view.onChanged}
      onConflict={view.onConflict}
      successAnnouncement={{ token: 1, message: imageSuccessMessage }}
    />
  );
  expect(
    await screen.findByText(/2 images uploaded successfully/)
  ).toBeInTheDocument();
  expect(
    screen.getAllByRole("status", { name: "Product image updates" })
  ).toHaveLength(1);
});

it("retains upload success while reporting an authoritative refresh failure", async () => {
  const user = userEvent.setup();
  const file = new File(["image"], "refresh-failure.png", {
    type: "image/png",
  });
  const onChanged = vi
    .fn()
    .mockRejectedValue(new Error("Latest gallery unavailable"));
  uploadProductImage.mockResolvedValue({
    image: image({ id: "uploaded", altText: "refresh failure" }),
    productVersion: 2,
  });
  renderManager({}, { onChanged });

  await user.upload(screen.getByLabelText("Upload images"), file);
  await user.click(
    screen.getByRole("button", { name: "Upload selected images" })
  );

  expect(
    await screen.findByText(/Image uploaded successfully/)
  ).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Latest gallery unavailable"
  );
  expect(
    screen.getAllByRole("status", { name: "Product image updates" })
  ).toHaveLength(1);
});

it("creates a fresh live-region update for an identical success announcement", async () => {
  const firstAnnouncement = {
    token: 1,
    message: "Image uploaded successfully. 1 of 6 active images.",
  };
  const view = renderManager(
    { images: [image()] },
    { successAnnouncement: firstAnnouncement }
  );
  const status = screen.getByRole("status", {
    name: "Product image updates",
  });
  const firstUpdate = within(status).getByText(firstAnnouncement.message);

  view.rerender(
    <ProductImageManager
      product={product({ images: [image()] })}
      onChanged={view.onChanged}
      onConflict={view.onConflict}
      successAnnouncement={{ ...firstAnnouncement, token: 2 }}
    />
  );

  await waitFor(() => {
    const repeatedUpdate = within(status).getByText(firstAnnouncement.message);
    expect(repeatedUpdate).not.toBe(firstUpdate);
  });
  expect(screen.getAllByText(firstAnnouncement.message)).toHaveLength(1);
  expect(
    screen.getAllByRole("status", { name: "Product image updates" })
  ).toHaveLength(1);
});

it("preserves remaining files and successful local results after a partial upload", async () => {
  const user = userEvent.setup();
  const first = new File(["first"], "first.png", { type: "image/png" });
  const second = new File(["second"], "second.png", { type: "image/png" });
  uploadProductImage
    .mockResolvedValueOnce({
      image: image({ id: "first-id", altText: "First image" }),
      productVersion: 2,
    })
    .mockRejectedValueOnce(
      Object.assign(new Error("Second upload failed"), { status: 422 })
    );
  renderManager();
  await user.upload(screen.getByLabelText("Upload images"), [first, second]);
  await user.clear(screen.getByLabelText("Alt text for first.png"));
  await user.type(
    screen.getByLabelText("Alt text for first.png"),
    "First image"
  );
  await user.clear(screen.getByLabelText("Alt text for second.png"));
  await user.type(
    screen.getByLabelText("Alt text for second.png"),
    "Second image"
  );
  await user.click(
    screen.getByRole("button", { name: "Upload selected images" })
  );

  expect(
    await screen.findByText(/1 of 2 images uploaded successfully/)
  ).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("Second upload failed");
  expect(screen.getByAltText("First image")).toBeInTheDocument();
  expect(
    screen.queryByLabelText("Alt text for first.png")
  ).not.toBeInTheDocument();
  expect(screen.getByLabelText("Alt text for second.png")).toHaveValue(
    "Second image"
  );
});

it("updates alt text without requiring a replacement file and reconciles locally", async () => {
  const user = userEvent.setup();
  replaceProductImage.mockResolvedValue({
    image: image({ version: 2, altText: "Updated description" }),
    productVersion: 2,
  });
  renderManager({ images: [image()] });
  await chooseImageAction(
    user,
    "Synthetic product",
    "Edit alt text for Synthetic product"
  );
  await user.clear(screen.getByLabelText("Replacement alt text"));
  await user.type(
    screen.getByLabelText("Replacement alt text"),
    "Updated description"
  );
  await user.click(screen.getByRole("button", { name: "Save image changes" }));

  expect(replaceProductImage).toHaveBeenCalledWith("product-id", "image-id", {
    file: undefined,
    altText: "Updated description",
    expectedVersion: 1,
  });
  expect(
    await screen.findByText(/Image alt text updated successfully/)
  ).toBeInTheDocument();
  expect(screen.getByAltText("Updated description")).toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: /edit alt text for/i })
  ).not.toBeInTheDocument();
});

it("preserves the replacement editor after validation failure", async () => {
  const user = userEvent.setup();
  replaceProductImage.mockRejectedValue(
    Object.assign(new Error("Alt text is required"), { status: 422 })
  );
  renderManager({ images: [image()] });
  await chooseImageAction(
    user,
    "Synthetic product",
    "Replace Synthetic product"
  );
  await user.clear(screen.getByLabelText("Replacement alt text"));
  fireEvent.change(screen.getByLabelText("Replacement alt text"), {
    target: { value: "Retained draft" },
  });
  await user.click(screen.getByRole("button", { name: "Save image changes" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Alt text is required"
  );
  expect(screen.getByLabelText("Replacement alt text")).toHaveValue(
    "Retained draft"
  );
  expect(
    screen.getByRole("heading", { name: "Replace Synthetic product" })
  ).toBeInTheDocument();
});

it("rejects invalid replacement files before making an API request", async () => {
  const user = userEvent.setup();
  const invalid = new File(["not an image"], "synthetic.gif", {
    type: "image/gif",
  });
  renderManager({ images: [image()] });
  await chooseImageAction(
    user,
    "Synthetic product",
    "Replace Synthetic product"
  );
  fireEvent.change(screen.getByLabelText("Replacement image"), {
    target: { files: [invalid] },
  });
  expect(screen.getByRole("alert")).toHaveTextContent(/replacement must be/i);
  expect(replaceProductImage).not.toHaveBeenCalled();
});

it("retains a successful mutation and reports authoritative refresh failure separately", async () => {
  const user = userEvent.setup();
  const onChanged = vi
    .fn()
    .mockRejectedValue(new Error("Latest gallery unavailable"));
  restoreProductImage.mockResolvedValue({
    image: image({ id: "archived-id", altText: "Restored image", version: 2 }),
    productVersion: 2,
  });
  renderManager(
    {
      images: [
        image({
          id: "archived-id",
          altText: "Restored image",
          archivedAt: "2026-08-01",
        }),
      ],
    },
    { onChanged }
  );
  await showArchivedImages(user);
  await user.click(
    screen.getByRole("button", { name: "Restore Restored image" })
  );
  expect(
    await screen.findByText(/Image restored successfully/)
  ).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Latest gallery unavailable"
  );
  expect(screen.getByAltText("Restored image")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Refresh gallery" })
  ).toBeInTheDocument();
});

it("uses Refresh gallery for ambiguous failures without blindly retrying the mutation", async () => {
  const user = userEvent.setup();
  const onChanged = vi.fn().mockResolvedValue(undefined);
  archiveProductImage.mockRejectedValueOnce(
    new Error("Connection interrupted")
  );
  renderManager({ images: [image()] }, { onChanged });
  await chooseImageAction(
    user,
    "Synthetic product",
    "Remove Synthetic product from gallery"
  );
  await user.click(screen.getByRole("button", { name: "Remove from gallery" }));
  const refresh = await screen.findByRole("button", {
    name: /refresh gallery to verify/i,
  });
  await user.click(refresh);
  expect(archiveProductImage).toHaveBeenCalledOnce();
  expect(onChanged).toHaveBeenCalledOnce();
});

it("offers the page conflict reload only for optimistic image conflicts", async () => {
  const user = userEvent.setup();
  const onConflict = vi.fn();
  archiveProductImage
    .mockRejectedValueOnce(
      Object.assign(new Error("Image is referenced"), {
        status: 409,
        code: "PRODUCT_IMAGE_DEPENDENCY_CONFLICT",
      })
    )
    .mockRejectedValueOnce(
      Object.assign(new Error("Image changed elsewhere"), {
        status: 409,
        code: "PRODUCT_IMAGE_CONFLICT",
      })
    );
  renderManager({ images: [image()] }, { onConflict });
  await chooseImageAction(
    user,
    "Synthetic product",
    "Remove Synthetic product from gallery"
  );
  await user.click(screen.getByRole("button", { name: "Remove from gallery" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Image is referenced"
  );
  expect(onConflict).not.toHaveBeenCalled();
  await chooseImageAction(
    user,
    "Synthetic product",
    "Remove Synthetic product from gallery"
  );
  await user.click(screen.getByRole("button", { name: "Remove from gallery" }));
  await waitFor(() => expect(onConflict).toHaveBeenCalledOnce());
});

it("changes Primary with ordered local reconciliation and prevents duplicate reorder", async () => {
  const user = userEvent.setup();
  const request = deferred();
  reorderProductImages.mockReturnValue(request.promise);
  renderManager({
    images: [
      image({ id: "first", altText: "First" }),
      image({ id: "second", altText: "Second", displayOrder: 1 }),
    ],
  });
  const secondCard = screen.getByAltText("Second").closest("article");
  await user.click(
    within(secondCard).getByRole("button", { name: "Move Second up" })
  );
  await user.click(
    within(secondCard).getByRole("button", { name: "Move Second up" })
  );
  expect(reorderProductImages).toHaveBeenCalledOnce();
  request.resolve({ productVersion: 2 });
  await waitFor(() =>
    expect(within(secondCard).getByText("Primary")).toBeInTheDocument()
  );
  expect(reorderProductImages).toHaveBeenCalledWith(
    "product-id",
    ["second", "first"],
    1
  );
});

it("enforces six active images and preserves Archived visibility and lifecycle rules", async () => {
  const user = userEvent.setup();
  const images = Array.from({ length: 6 }, (_, index) =>
    image({
      id: `active-${index}`,
      altText: `Active ${index + 1}`,
      displayOrder: index,
    })
  );
  images.push(
    image({
      id: "archived",
      altText: "Archived image",
      archivedAt: "2026-08-01",
    })
  );
  renderManager({ images });
  expect(
    screen.getByText("6 of 6 active images. Maximum 6.")
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Upload images")).toBeDisabled();
  await showArchivedImages(user);
  expect(
    screen.getByRole("button", { name: "Restore Archived image" })
  ).toBeDisabled();
  expect(screen.getByText("Archived image")).toBeInTheDocument();
});

it("hides image lifecycle mutations while the product is Archived", () => {
  renderManager({
    status: "archived",
    images: [
      image({ altText: "Active image" }),
      image({
        id: "archived",
        altText: "Archived image",
        archivedAt: "2026-08-01",
      }),
    ],
  });
  expect(screen.queryByLabelText("Upload images")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Actions for Active image" })
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Restore Archived image" })
  ).not.toBeInTheDocument();
});

it("labels the image section and semantic gallery lists with count and Primary details", async () => {
  const user = userEvent.setup();
  const { container } = renderManager({
    images: [
      image({ id: "primary", altText: "Primary bottle" }),
      image({
        id: "archived",
        altText: "Archived bottle",
        archivedAt: "2026-08-01",
      }),
    ],
  });

  const editor = screen.getByRole("region", { name: "Product images" });
  const activeList = screen.getByRole("list", {
    name: "Active gallery order",
  });
  const count = screen.getByText("1 of 6 active images. Maximum 6.");

  expect(editor).toHaveAttribute("aria-describedby", count.id);
  expect(activeList).toHaveAttribute("aria-describedby", count.id);
  expect(within(activeList).getByText("Primary")).toBeInTheDocument();
  expect(screen.getAllByRole("img")).toHaveLength(1);
  expect(screen.getByRole("img", { name: "Primary bottle" })).toHaveAttribute(
    "src",
    "/images/primary"
  );
  /* One preview per tile. The decorative aria-hidden duplicate is gone, so
     there is no img without an accessible name left in the gallery. */
  expect(container.querySelector('img[alt=""]')).toBeNull();
  await showArchivedImages(user);
  const archivedList = screen.getByRole("list", { name: "Archived images" });
  expect(within(archivedList).getByText("Archived bottle")).toBeInTheDocument();
});

it("keeps one stable polite status region and separate request alerts", async () => {
  const user = userEvent.setup();
  archiveProductImage.mockRejectedValue(
    Object.assign(new Error("Image cannot be archived"), { status: 422 })
  );
  renderManager({ images: [image()] });

  const status = screen.getByRole("status", { name: "Product image updates" });
  expect(status).toHaveAttribute("aria-live", "polite");
  expect(status).toHaveAttribute("aria-atomic", "true");
  await chooseImageAction(
    user,
    "Synthetic product",
    "Remove Synthetic product from gallery"
  );
  await user.click(screen.getByRole("button", { name: "Remove from gallery" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Image cannot be archived"
  );
  expect(screen.getByRole("status", { name: "Product image updates" })).toBe(
    status
  );
  expect(status).not.toHaveTextContent("Image cannot be archived");
});

it("scopes busy state to upload, edit, and gallery operations", async () => {
  const user = userEvent.setup();
  const uploadRequest = deferred();
  const file = new File(["image"], "busy.png", { type: "image/png" });
  uploadProductImage.mockReturnValue(uploadRequest.promise);
  const { container } = renderManager({ images: [image()] });

  await user.upload(screen.getByLabelText("Upload images"), file);
  await user.click(
    screen.getByRole("button", { name: "Upload selected images" })
  );
  expect(container.querySelector(".product-image-upload")).toHaveAttribute(
    "aria-busy",
    "true"
  );
  expect(
    screen.getByRole("region", { name: "Active gallery order" })
  ).toHaveAttribute("aria-busy", "false");
  uploadRequest.resolve({
    image: image({ id: "uploaded", altText: "busy" }),
    productVersion: 2,
  });
  await waitFor(() =>
    expect(container.querySelector(".product-image-upload")).toHaveAttribute(
      "aria-busy",
      "false"
    )
  );

  await chooseImageAction(
    user,
    "Synthetic product",
    "Edit alt text for Synthetic product"
  );
  const replacementRequest = deferred();
  replaceProductImage.mockReturnValue(replacementRequest.promise);
  await user.click(screen.getByRole("button", { name: "Save image changes" }));
  expect(
    screen.getByRole("form", { name: "Edit alt text for Synthetic product" })
  ).toHaveAttribute("aria-busy", "true");
  replacementRequest.resolve({ image: image(), productVersion: 3 });
  await waitFor(() =>
    expect(
      screen.queryByRole("form", {
        name: "Edit alt text for Synthetic product",
      })
    ).not.toBeInTheDocument()
  );
});

it("uses product-specific button names, explicit button types, and native keyboard activation", async () => {
  const user = userEvent.setup();
  renderManager({ images: [image()] });
  const { trigger, menu } = await openImageActions(user, "Synthetic product");
  const edit = within(menu).getByRole("menuitem", {
    name: "Edit alt text for Synthetic product",
  });
  const replace = within(menu).getByRole("menuitem", {
    name: "Replace Synthetic product",
  });
  const archive = within(menu).getByRole("menuitem", {
    name: "Remove Synthetic product from gallery",
  });
  expect(trigger).toHaveAttribute("type", "button");
  for (const control of [edit, replace, archive]) {
    expect(control).toHaveAttribute("type", "button");
  }

  edit.focus();
  await user.keyboard("{Enter}");
  expect(
    screen.getByRole("form", { name: "Edit alt text for Synthetic product" })
  ).toBeInTheDocument();
  await user.click(
    screen.getByRole("button", {
      name: "Cancel image changes for Synthetic product",
    })
  );
  await waitFor(() => expect(trigger).toHaveFocus());
  const { menu: replacementMenu } = await openImageActions(
    user,
    "Synthetic product"
  );
  const replacementAction = within(replacementMenu).getByRole("menuitem", {
    name: "Replace Synthetic product",
  });
  replacementAction.focus();
  await user.keyboard(" ");
  expect(
    screen.getByRole("form", { name: "Replace Synthetic product" })
  ).toBeInTheDocument();
});

it("restores focus after upload, alt editing, and replacement", async () => {
  const user = userEvent.setup();
  const file = new File(["image"], "new-product.png", { type: "image/png" });
  uploadProductImage.mockResolvedValue({
    image: image({ id: "new-image", altText: "new product" }),
    productVersion: 2,
  });
  replaceProductImage
    .mockResolvedValueOnce({
      image: image({ id: "new-image", version: 2, altText: "Edited product" }),
      productVersion: 3,
    })
    .mockResolvedValueOnce({
      image: image({
        id: "new-image",
        version: 3,
        altText: "Replaced product",
      }),
      productVersion: 4,
    });
  renderManager();

  await user.upload(screen.getByLabelText("Upload images"), file);
  await user.click(
    screen.getByRole("button", { name: "Upload selected images" })
  );
  const uploadedActions = await screen.findByRole("button", {
    name: "Actions for new product",
  });
  await waitFor(() => expect(uploadedActions).toHaveFocus());

  await chooseImageAction(user, "new product", "Edit alt text for new product");
  const alt = screen.getByLabelText("Replacement alt text");
  await user.clear(alt);
  await user.type(alt, "Edited product");
  await user.click(screen.getByRole("button", { name: "Save image changes" }));
  const editedControl = await screen.findByRole("button", {
    name: "Actions for Edited product",
  });
  await waitFor(() => expect(editedControl).toHaveFocus());

  await chooseImageAction(user, "Edited product", "Replace Edited product");
  const replacementAlt = screen.getByLabelText("Replacement alt text");
  await user.clear(replacementAlt);
  await user.type(replacementAlt, "Replaced product");
  await user.click(screen.getByRole("button", { name: "Save image changes" }));
  const replacedControl = await screen.findByRole("button", {
    name: "Actions for Replaced product",
  });
  await waitFor(() => expect(replacedControl).toHaveFocus());
});

it("keeps logical focus through reorder boundaries and archive and restore", async () => {
  const user = userEvent.setup();
  reorderProductImages.mockResolvedValue({ productVersion: 2 });
  archiveProductImage.mockResolvedValue({
    image: image({
      id: "second",
      altText: "Second image",
      archivedAt: "2026-08-10",
      version: 2,
    }),
    productVersion: 3,
  });
  restoreProductImage.mockResolvedValue({
    image: image({
      id: "second",
      altText: "Second image",
      displayOrder: 1,
      version: 3,
    }),
    productVersion: 4,
  });
  renderManager({
    images: [
      image({ id: "first", altText: "First image" }),
      image({ id: "second", altText: "Second image", displayOrder: 1 }),
    ],
  });

  await user.click(
    screen.getByRole("button", { name: "Move Second image up" })
  );
  const later = await screen.findByRole("button", {
    name: "Move Second image down",
  });
  await waitFor(() => expect(later).toHaveFocus());

  await chooseImageAction(
    user,
    "Second image",
    "Remove Second image from gallery"
  );
  await user.click(screen.getByRole("button", { name: "Remove from gallery" }));
  const restore = await screen.findByRole("button", {
    name: "Restore Second image",
  });
  await waitFor(() => expect(restore).toHaveFocus());

  await user.click(restore);
  const edit = await screen.findByRole("button", {
    name: "Actions for Second image",
  });
  await waitFor(() => expect(edit).toHaveFocus());
});

it("focuses invalid fields and returns controlled failures to their originating action", async () => {
  const user = userEvent.setup();
  const invalid = new File(["invalid"], "bad.gif", { type: "image/gif" });
  archiveProductImage.mockRejectedValue(
    Object.assign(new Error("Archive blocked"), { status: 422 })
  );
  renderManager({ images: [image()] });

  fireEvent.change(screen.getByLabelText("Upload images"), {
    target: { files: [invalid] },
  });
  await waitFor(() =>
    expect(screen.getByLabelText("Upload images")).toHaveFocus()
  );

  const archive = await chooseImageAction(
    user,
    "Synthetic product",
    "Remove Synthetic product from gallery"
  );
  await user.click(screen.getByRole("button", { name: "Remove from gallery" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Archive blocked");
  await waitFor(() => expect(archive).toHaveFocus());

  await chooseImageAction(
    user,
    "Synthetic product",
    "Replace Synthetic product"
  );
  fireEvent.change(screen.getByLabelText("Replacement image"), {
    target: { files: [invalid] },
  });
  await waitFor(() =>
    expect(screen.getByLabelText("Replacement image")).toHaveFocus()
  );
});

it("does not move focus to a mutation action before an ambiguous result is refreshed", async () => {
  const user = userEvent.setup();
  archiveProductImage.mockRejectedValue(new Error("Connection interrupted"));
  const refreshRequest = deferred();
  const onChanged = vi.fn().mockReturnValue(refreshRequest.promise);
  renderManager({ images: [image()] }, { onChanged });

  await chooseImageAction(
    user,
    "Synthetic product",
    "Remove Synthetic product from gallery"
  );
  await user.click(screen.getByRole("button", { name: "Remove from gallery" }));
  const refresh = await screen.findByRole("button", {
    name: /refresh gallery to verify/i,
  });
  await waitFor(() => expect(refresh).toHaveFocus());
  await user.click(refresh);
  expect(refresh).toHaveFocus();
  expect(
    screen.getByRole("button", {
      name: "Actions for Synthetic product",
    })
  ).not.toHaveFocus();
  refreshRequest.reject(new Error("Still unavailable"));
  await waitFor(() => expect(refresh).toHaveFocus());
});
