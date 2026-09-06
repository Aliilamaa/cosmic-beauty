import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../context/ToastContext.jsx";
import AdminBrandsPage from "../pages/AdminBrandsPage.jsx";
import {
  listBrands,
  removeBrandLogo,
  updateBrand,
  uploadBrandLogo,
} from "../services/catalogApi.js";

vi.mock("../services/catalogApi.js", () => ({
  listBrands: vi.fn(),
  createBrand: vi.fn(),
  updateBrand: vi.fn(),
  setBrandActive: vi.fn(),
  deleteBrand: vi.fn(),
  uploadBrandLogo: vi.fn(),
  removeBrandLogo: vi.fn(),
  adminBrandLogoImageUrl: (imageId, rendition = "thumbnail") =>
    `/api/admin/catalog/brands/images/${imageId}/${rendition}`,
}));

/* The bundled pack is a build-time glob. Stubbing it keeps these tests
   independent of which logo files happen to be committed, while preserving
   the real contract: a slug either has a usable packed file or it does not. */
vi.mock("../utils/brandLogos.js", () => ({
  availableBrandLogos: () => [{ slug: "packed-brand", url: "/pack/packed.svg" }],
  brandLogoUrl: (slug) => (slug === "packed-brand" ? "/pack/packed.svg" : null),
  brandLogoStatus: (slug) =>
    slug === "packed-brand" ? { state: "matched" } : { state: "none" },
  brandSlugFor: (name) =>
    String(name).toLowerCase().trim().replace(/[^a-z0-9]+/g, "-"),
}));

const PACKED = {
  id: "b-packed",
  name: "Packed Brand",
  slug: "packed-brand",
  isActive: true,
  version: 3,
  logo: null,
};
const BARE = {
  id: "b-bare",
  name: "Bare Brand",
  slug: "bare-brand",
  isActive: true,
  version: 2,
  logo: null,
};
const UPLOADED = {
  ...BARE,
  version: 4,
  logo: { id: "img-9", altText: "" },
};

function renderPage() {
  return render(
    <ToastProvider>
      <AdminBrandsPage />
    </ToastProvider>
  );
}

async function openEditor(user, name) {
  await user.click(await screen.findByRole("button", { name: `Edit ${name}` }));
  return screen.getByRole("dialog", { name: "Edit brand" });
}

const logoPanel = () => document.querySelector(".brand-logo-field");

/* The preview <img> is decorative (alt=""), so it is exposed as
   presentation rather than role="img" -- queried by tag on purpose. */
const previewImage = () => logoPanel().querySelector(".brand-logo-preview img");

/* userEvent.upload honours the input's `accept`, so a deliberately wrong
   type is silently dropped and never reaches the handler. These tests exist
   precisely to check the handler's own guard, so the change is fired
   directly instead. */
function chooseFile(input, file) {
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);
}

function pngFile(name = "logo.png", type = "image/png", bytes = 32) {
  return new File([new Uint8Array(bytes)], name, { type });
}

beforeEach(() => {
  vi.clearAllMocks();
  listBrands.mockResolvedValue({ brands: [PACKED, BARE] });
});

describe("brand logo states", () => {
  it("shows the automatic pack match as a fallback, with no Remove offered", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEditor(user, "Packed Brand");

    const panel = within(logoPanel());
    expect(previewImage()).toHaveAttribute("src", "/pack/packed.svg");
    expect(
      panel.getByText(/No logo uploaded yet, so the matching logo/)
    ).toBeInTheDocument();
    expect(panel.getByText(/Matched automatically on/)).toBeInTheDocument();
    // The fallback is not this brand's file, so there is nothing to remove.
    expect(panel.queryByRole("button", { name: "Remove logo" })).toBeNull();
    expect(panel.getByLabelText("Upload logo")).toBeInTheDocument();
  });

  it("shows a monogram state when there is neither an upload nor a pack match", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEditor(user, "Bare Brand");

    const panel = within(logoPanel());
    expect(previewImage()).toBeNull();
    expect(
      panel.getByText(/nothing in the built-in pack matches this name/)
    ).toBeInTheDocument();
    expect(panel.queryByRole("button", { name: "Remove logo" })).toBeNull();
  });

  it("names the uploaded logo as the brand's own and offers Replace and Remove", async () => {
    const user = userEvent.setup();
    listBrands.mockResolvedValue({ brands: [UPLOADED] });
    renderPage();
    await openEditor(user, "Bare Brand");

    const panel = within(logoPanel());
    /* The ADMIN route, not the public one: an archived brand keeps its
       uploaded logo and the editor must keep showing it, while the public
       route stays active-only. */
    expect(previewImage().getAttribute("src")).toContain(
      "/api/admin/catalog/brands/images/img-9/"
    );
    expect(panel.getByText("This brand's uploaded logo.")).toBeInTheDocument();
    expect(panel.getByLabelText("Replace logo")).toBeInTheDocument();
    expect(
      panel.getByRole("button", { name: "Remove logo" })
    ).toBeInTheDocument();
  });

  it("still previews an archived brand's uploaded logo", async () => {
    const user = userEvent.setup();
    /* Archiving retains the file, and the admin read route serves it
       whatever the brand's status -- so the editor must show the stored
       logo rather than falling through to the pack or a monogram. */
    listBrands.mockResolvedValue({
      brands: [{ ...UPLOADED, isActive: false }],
    });
    renderPage();
    await openEditor(user, "Bare Brand");

    const panel = within(logoPanel());
    expect(previewImage().getAttribute("src")).toContain(
      "/api/admin/catalog/brands/images/img-9/"
    );
    expect(panel.getByText("This brand's uploaded logo.")).toBeInTheDocument();
    expect(
      panel.getByRole("button", { name: "Remove logo" })
    ).toBeInTheDocument();
  });

  it("defers the upload until the brand exists", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Add brand" }));

    const panel = within(logoPanel());
    expect(
      panel.getByText("Save the brand first, then upload its logo.")
    ).toBeInTheDocument();
    expect(panel.queryByLabelText(/Upload logo/)).toBeNull();
    expect(panel.queryByRole("button", { name: "Remove logo" })).toBeNull();
  });

  it("never makes a packed logo selectable", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEditor(user, "Packed Brand");
    await user.click(screen.getByRole("button", { name: "Browse logo pack" }));

    const items = document.querySelectorAll(".brand-logo-pack-item");
    expect(items.length).toBeGreaterThan(0);
    items.forEach((item) => {
      expect(item.querySelector("button")).toBeNull();
      expect(item.querySelector("input")).toBeNull();
    });
  });
});

describe("brand logo mutations", () => {
  it("uploads with the current version and merges the response without losing slug", async () => {
    const user = userEvent.setup();
    uploadBrandLogo.mockResolvedValue({
      // The server's single-brand response carries no slug.
      brand: { ...BARE, version: 3, logo: { id: "img-1", altText: "" } },
    });
    listBrands
      .mockResolvedValueOnce({ brands: [PACKED, BARE] })
      .mockRejectedValueOnce(new Error("Refresh unavailable"));
    renderPage();
    await openEditor(user, "Bare Brand");

    await user.upload(
      within(logoPanel()).getByLabelText("Upload logo"),
      pngFile()
    );

    await waitFor(() => expect(uploadBrandLogo).toHaveBeenCalled());
    expect(uploadBrandLogo).toHaveBeenCalledWith("b-bare", {
      file: expect.any(File),
      altText: "",
      expectedVersion: 2,
    });

    // The refresh failed, so only the merge kept state correct -- and the
    // slug the merge preserved is what the pack fallback is looked up by.
    await waitFor(() =>
      expect(
        within(logoPanel()).getByText("This brand's uploaded logo.")
      ).toBeInTheDocument()
    );
    const card = (await screen.findByText(/may be out of date/)).closest(
      ".admin-toast"
    );
    expect(card).toHaveClass("admin-toast-warning");
  });

  it("confirms a success only when the required refresh also succeeded", async () => {
    const user = userEvent.setup();
    uploadBrandLogo.mockResolvedValue({
      brand: { ...BARE, version: 3, logo: { id: "img-1", altText: "" } },
    });
    listBrands
      .mockResolvedValueOnce({ brands: [PACKED, BARE] })
      .mockResolvedValueOnce({
        brands: [PACKED, { ...BARE, version: 3, logo: { id: "img-1", altText: "" } }],
      });
    renderPage();
    await openEditor(user, "Bare Brand");
    await user.upload(
      within(logoPanel()).getByLabelText("Upload logo"),
      pngFile()
    );

    const card = await waitFor(() => {
      const match = [...document.querySelectorAll(".admin-toast")].find((node) =>
        node.textContent.includes("Bare Brand logo uploaded.")
      );
      expect(match).toBeTruthy();
      return match;
    });
    expect(card).toHaveClass("admin-toast-success");
  });

  it("hands the bumped version to a subsequent rename", async () => {
    const user = userEvent.setup();
    const afterUpload = { ...BARE, version: 3, logo: { id: "img-1", altText: "" } };
    uploadBrandLogo.mockResolvedValue({ brand: afterUpload });
    updateBrand.mockResolvedValue({ brand: { ...afterUpload, version: 4 } });
    listBrands
      .mockResolvedValueOnce({ brands: [PACKED, BARE] })
      .mockResolvedValue({ brands: [PACKED, afterUpload] });
    renderPage();
    await openEditor(user, "Bare Brand");
    await user.upload(
      within(logoPanel()).getByLabelText("Upload logo"),
      pngFile()
    );
    await waitFor(() => expect(uploadBrandLogo).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(updateBrand).toHaveBeenCalled());
    // 3, not the 2 the editor opened with.
    expect(updateBrand).toHaveBeenCalledWith("b-bare", {
      name: "Bare Brand",
      version: 3,
    });
  });

  it("keeps an unsaved rename in the field across a logo upload", async () => {
    const user = userEvent.setup();
    uploadBrandLogo.mockResolvedValue({
      brand: { ...BARE, version: 3, logo: { id: "img-1", altText: "" } },
    });
    listBrands.mockResolvedValue({ brands: [PACKED, BARE] });
    renderPage();
    await openEditor(user, "Bare Brand");

    const name = screen.getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Renamed But Unsaved");

    await user.upload(
      within(logoPanel()).getByLabelText("Upload logo"),
      pngFile()
    );
    await waitFor(() => expect(uploadBrandLogo).toHaveBeenCalled());

    expect(screen.getByLabelText("Name")).toHaveValue("Renamed But Unsaved");
  });

  it("removes only after confirmation and reveals the pack fallback", async () => {
    const user = userEvent.setup();
    const uploadedPacked = {
      ...PACKED,
      version: 5,
      logo: { id: "img-2", altText: "" },
    };
    const afterRemoval = { ...PACKED, version: 6, logo: null };
    removeBrandLogo.mockResolvedValue({ brand: afterRemoval });
    listBrands
      .mockResolvedValueOnce({ brands: [uploadedPacked] })
      .mockResolvedValue({ brands: [afterRemoval] });
    renderPage();
    await openEditor(user, "Packed Brand");

    await user.click(
      within(logoPanel()).getByRole("button", { name: "Remove logo" })
    );
    expect(removeBrandLogo).not.toHaveBeenCalled();
    // The dialog says what comes back, because a packed match exists.
    expect(
      screen.getByText(/matching logo from the built-in pack will be used/)
    ).toBeInTheDocument();

    await user.click(
      within(screen.getByRole("dialog", { name: /Remove Packed Brand logo/ }))
        .getByRole("button", { name: "Remove logo" })
    );
    await waitFor(() =>
      expect(removeBrandLogo).toHaveBeenCalledWith("b-packed", 5)
    );

    await waitFor(() =>
      expect(
        within(logoPanel()).getByText(/No logo uploaded yet, so the matching/)
      ).toBeInTheDocument()
    );
  });
});

describe("brand logo feedback", () => {
  it("refuses a wrong file type inline without calling the API", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEditor(user, "Bare Brand");

    chooseFile(
      within(logoPanel()).getByLabelText("Upload logo"),
      pngFile("notes.gif", "image/gif")
    );

    expect(uploadBrandLogo).not.toHaveBeenCalled();
    expect(
      await within(logoPanel()).findByRole("alert")
    ).toHaveTextContent("Choose a JPEG, PNG, or WebP image.");
  });

  it("refuses an oversized file inline without calling the API", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEditor(user, "Bare Brand");

    chooseFile(
      within(logoPanel()).getByLabelText("Upload logo"),
      pngFile("huge.png", "image/png", 3 * 1024 * 1024 + 1)
    );

    expect(uploadBrandLogo).not.toHaveBeenCalled();
    expect(await within(logoPanel()).findByRole("alert")).toHaveTextContent(
      "Choose an image under 3 MB."
    );
  });

  it("turns a server rejection into one actionable error toast", async () => {
    const user = userEvent.setup();
    const rejection = new Error("Brand logos must be no larger than 3 MB");
    rejection.status = 413;
    rejection.code = "BRAND_LOGO_UPLOAD_LIMIT";
    uploadBrandLogo.mockRejectedValue(rejection);
    renderPage();
    await openEditor(user, "Bare Brand");

    await user.upload(
      within(logoPanel()).getByLabelText("Upload logo"),
      pngFile()
    );

    const card = (
      await screen.findByText(
        "Couldn't upload the Bare Brand logo. The image is larger than 3 MB."
      )
    ).closest(".admin-toast");
    expect(card).toHaveClass("admin-toast-error");
    expect(document.querySelectorAll(".admin-toast")).toHaveLength(1);
  });

  it("treats a stale version as a warning, not an error", async () => {
    const user = userEvent.setup();
    const conflict = new Error("This brand changed after it was loaded");
    conflict.status = 409;
    conflict.code = "BRAND_VERSION_CONFLICT";
    uploadBrandLogo.mockRejectedValue(conflict);
    renderPage();
    await openEditor(user, "Bare Brand");

    await user.upload(
      within(logoPanel()).getByLabelText("Upload logo"),
      pngFile()
    );

    const card = (
      await screen.findByText(/Someone else changed this first/)
    ).closest(".admin-toast");
    expect(card).toHaveClass("admin-toast-warning");
  });

  it("falls back to a safe sentence when the server gives no code", async () => {
    const user = userEvent.setup();
    const failure = new Error("Internal server error");
    failure.status = 500;
    uploadBrandLogo.mockRejectedValue(failure);
    renderPage();
    await openEditor(user, "Bare Brand");

    await user.upload(
      within(logoPanel()).getByLabelText("Upload logo"),
      pngFile()
    );

    const card = (
      await screen.findByText("Couldn't upload the Bare Brand logo.")
    ).closest(".admin-toast");
    expect(card).toHaveClass("admin-toast-error");
    // Nothing about storage internals reaches the merchant.
    expect(card.textContent).not.toMatch(/webp|storage|\/api\//i);
  });
});
