import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import BrandEditor from "../components/BrandEditor.jsx";
import CategoryTreeEditor from "../components/CategoryTreeEditor.jsx";
import AdminBrandsPage from "../pages/AdminBrandsPage.jsx";
import AdminCategoriesPage from "../pages/AdminCategoriesPage.jsx";
import {
  createBrand,
  createCategory,
  deleteBrand,
  deleteCategory,
  listBrands,
  listCategories,
  reorderCategories,
  setBrandActive,
  updateBrand,
  updateCategory,
} from "../services/catalogApi.js";

vi.mock("../services/catalogApi.js", () => ({
  listCategories: vi.fn(),
  createCategory: vi.fn(),
  updateCategory: vi.fn(),
  reorderCategories: vi.fn(),
  setCategoryActive: vi.fn(),
  listBrands: vi.fn(),
  createBrand: vi.fn(),
  updateBrand: vi.fn(),
  setBrandActive: vi.fn(),
  deleteBrand: vi.fn(),
  deleteCategory: vi.fn(),
}));

const orderedCategories = [
  {
    id: "alpha",
    name: "Alpha",
    parentId: null,
    displayOrder: 0,
    version: 2,
    isActive: true,
  },
  {
    id: "beta",
    name: "Beta",
    parentId: null,
    displayOrder: 1,
    version: 4,
    isActive: true,
  },
];

const existingBrands = [
  {
    id: "brand-alpha",
    name: "Brand Alpha",
    version: 1,
    isActive: true,
  },
];

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function BrandFocusHarness() {
  const [brands, setBrands] = useState(existingBrands);
  async function save(id, body) {
    const brand = id
      ? { ...brands.find((item) => item.id === id), ...body, version: 2 }
      : {
          id: "created-brand",
          name: body.name,
          version: 1,
          isActive: true,
        };
    setBrands((current) =>
      id
        ? current.map((item) => (item.id === id ? brand : item))
        : [...current, brand]
    );
    return { ok: true, item: brand };
  }
  async function toggle(item) {
    const brand = {
      ...item,
      isActive: !item.isActive,
      version: item.version + 1,
    };
    setBrands((current) =>
      current.map((candidate) =>
        candidate.id === brand.id ? brand : candidate
      )
    );
    return { ok: true, item: brand };
  }
  return <BrandEditor brands={brands} onSave={save} onToggle={toggle} />;
}

function CategoryReorderHarness() {
  const [categories, setCategories] = useState([
    ...orderedCategories,
    {
      id: "gamma",
      name: "Gamma",
      parentId: null,
      displayOrder: 2,
      version: 1,
      isActive: true,
    },
  ]);
  async function move(item, direction) {
    const sorted = [...categories].sort(
        (left, right) => left.displayOrder - right.displayOrder
      ),
      index = sorted.findIndex((candidate) => candidate.id === item.id);
    [sorted[index], sorted[index + direction]] = [
      sorted[index + direction],
      sorted[index],
    ];
    setCategories(
      sorted.map((candidate, displayOrder) => ({
        ...candidate,
        displayOrder,
      }))
    );
    return { ok: true, item, direction };
  }
  return (
    <CategoryTreeEditor
      categories={categories}
      onSave={vi.fn()}
      onToggle={vi.fn()}
      onMove={move}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  listCategories.mockResolvedValue({ categories: orderedCategories });
  listBrands.mockResolvedValue({ brands: existingBrands });
  reorderCategories.mockResolvedValue({});
});

it("permanently deletes an Archived Brand only after named confirmation", async () => {
  const user = userEvent.setup(),
    archived = { ...existingBrands[0], isActive: false, version: 4 };
  listBrands.mockResolvedValueOnce({ brands: [archived] });
  deleteBrand.mockResolvedValue({});
  render(<AdminBrandsPage />);
  await user.click(
    await screen.findByRole("button", {
      name: "Delete Brand Alpha permanently",
    })
  );
  expect(
    screen.getByRole("dialog", { name: "Delete Brand Alpha?" })
  ).toHaveTextContent(
    "Permanently delete the Brand “Brand Alpha”? This cannot be undone."
  );
  await user.click(screen.getByRole("button", { name: "Delete Brand" }));
  expect(deleteBrand).toHaveBeenCalledWith("brand-alpha", 4);
  expect(
    await screen.findByText("Brand Alpha permanently deleted.")
  ).toBeInTheDocument();
});

it("permanently deletes an Archived Category only after named confirmation", async () => {
  const user = userEvent.setup(),
    archived = { ...orderedCategories[0], isActive: false, version: 5 };
  listCategories.mockResolvedValueOnce({ categories: [archived] });
  deleteCategory.mockResolvedValue({});
  render(<AdminCategoriesPage />);
  await user.click(
    await screen.findByRole("button", {
      name: "Delete Alpha permanently",
    })
  );
  expect(
    screen.getByRole("dialog", { name: "Delete Alpha?" })
  ).toHaveTextContent(
    "Permanently delete the Category “Alpha”? This cannot be undone."
  );
  await user.click(screen.getByRole("button", { name: "Delete Category" }));
  expect(deleteCategory).toHaveBeenCalledWith("alpha", 5);
  expect(
    await screen.findByText("Alpha permanently deleted.")
  ).toBeInTheDocument();
});

it("shows category loading without flashing the empty state", async () => {
  const pending = deferred();
  listCategories.mockReturnValueOnce(pending.promise);
  render(<AdminCategoriesPage />);
  const status = screen.getByRole("status");
  expect(status).toHaveAttribute("aria-live", "polite");
  expect(status).toHaveAttribute("aria-atomic", "true");
  expect(screen.getByText("Loading categories…")).toBeInTheDocument();
  expect(
    screen.queryByText("No categories are available.")
  ).not.toBeInTheDocument();
  pending.resolve({ categories: [] });
  expect(
    await screen.findByText("No categories are available.")
  ).toBeInTheDocument();
  expect(screen.queryByText("Loading categories…")).not.toBeInTheDocument();
});

it("shows brand loading without flashing the empty state", async () => {
  const pending = deferred();
  listBrands.mockReturnValueOnce(pending.promise);
  render(<AdminBrandsPage />);
  expect(screen.getByText("Loading brands…")).toBeInTheDocument();
  expect(
    screen.queryByText("No brands have been added yet.")
  ).not.toBeInTheDocument();
  pending.resolve({ brands: [] });
  expect(
    await screen.findByText("No brands have been added yet.")
  ).toBeInTheDocument();
});

it("distinguishes an empty brand list from an empty search result", async () => {
  const user = userEvent.setup();
  const { rerender } = render(
    <BrandEditor brands={[]} onSave={vi.fn()} onToggle={vi.fn()} />
  );
  expect(
    screen.getByText("No brands have been added yet.")
  ).toBeInTheDocument();
  rerender(
    <BrandEditor brands={existingBrands} onSave={vi.fn()} onToggle={vi.fn()} />
  );
  await user.type(screen.getByLabelText("Search brands"), "missing");
  expect(screen.getByText("No brands match your search.")).toBeInTheDocument();
  expect(
    screen.queryByText("No brands have been added yet.")
  ).not.toBeInTheDocument();
});

it("recovers from a controlled initial category load failure with Retry", async () => {
  const user = userEvent.setup();
  listCategories
    .mockRejectedValueOnce(new Error("Categories could not be loaded."))
    .mockResolvedValueOnce({ categories: orderedCategories });
  render(<AdminCategoriesPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Categories could not be loaded."
  );
  expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
  await user.click(
    screen.getByRole("button", { name: "Retry loading categories" })
  );
  expect(await screen.findByText("Alpha")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("announces a successful category mutation after authoritative refresh", async () => {
  const user = userEvent.setup();
  const updated = {
    ...orderedCategories[0],
    name: "Alpha Updated",
    version: 3,
  };
  listCategories
    .mockResolvedValueOnce({ categories: orderedCategories })
    .mockResolvedValueOnce({ categories: [updated, orderedCategories[1]] });
  updateCategory.mockResolvedValue({ category: updated });
  render(<AdminCategoriesPage />);
  await user.click(await screen.findByRole("button", { name: "Edit Alpha" }));
  const name = screen.getByLabelText("Name");
  await user.clear(name);
  await user.type(name, "Alpha Updated");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(updateCategory).toHaveBeenCalledWith("alpha", {
    name: "Alpha Updated",
    parentId: null,
    displayOrder: 0,
    version: 2,
  });
  expect(await screen.findByText("Category updated.")).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("Category updated.");
  expect(screen.getByText("Alpha Updated")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Edit Alpha Updated" })
  ).toHaveFocus();
  expect(listCategories).toHaveBeenCalledTimes(2);
});

it("creates a category with Enter without sending a version", async () => {
  const user = userEvent.setup();
  const created = {
    id: "gamma",
    name: "Gamma",
    parentId: null,
    displayOrder: 2,
    version: 1,
    isActive: true,
  };
  listCategories
    .mockResolvedValueOnce({ categories: orderedCategories })
    .mockResolvedValueOnce({ categories: [...orderedCategories, created] });
  createCategory.mockResolvedValue({ category: created });
  render(<AdminCategoriesPage />);
  await user.click(await screen.findByRole("button", { name: "Add category" }));
  await user.type(screen.getByLabelText("Name"), "Gamma{Enter}");
  await waitFor(() =>
    expect(createCategory).toHaveBeenCalledWith({
      name: "Gamma",
      parentId: null,
      displayOrder: 0,
    })
  );
  expect(Object.hasOwn(createCategory.mock.calls[0][0], "version")).toBe(false);
  expect(await screen.findByText("Category created.")).toBeInTheDocument();
  const edit = await screen.findByRole("button", { name: "Edit Gamma" });
  await waitFor(() => expect(edit).toHaveFocus());
});

it("keeps a successful returned brand when its authoritative refresh fails", async () => {
  const user = userEvent.setup();
  const created = {
    id: "new-brand",
    name: "New Brand",
    version: 1,
    isActive: true,
  };
  listBrands
    .mockResolvedValueOnce({ brands: [] })
    .mockRejectedValueOnce(new Error("Refresh unavailable."));
  createBrand.mockResolvedValue({ brand: created });
  render(<AdminBrandsPage />);
  await user.click(await screen.findByRole("button", { name: "Add brand" }));
  await user.type(screen.getByLabelText("Name"), "New Brand{Enter}");
  expect(createBrand).toHaveBeenCalledWith({ name: "New Brand" });
  expect(Object.hasOwn(createBrand.mock.calls[0][0], "version")).toBe(false);
  expect(await screen.findByText("Brand created.")).toBeInTheDocument();
  expect(screen.getByText("New Brand")).toBeInTheDocument();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The change was saved, but the latest brands could not be refreshed. Refresh unavailable."
  );
});

it("keeps the current version in Brand update payloads", async () => {
  const user = userEvent.setup();
  updateBrand.mockResolvedValue({
    brand: { ...existingBrands[0], name: "Brand Updated", version: 2 },
  });
  listBrands
    .mockResolvedValueOnce({ brands: existingBrands })
    .mockResolvedValueOnce({
      brands: [{ ...existingBrands[0], name: "Brand Updated", version: 2 }],
    });
  render(<AdminBrandsPage />);
  await user.click(
    await screen.findByRole("button", { name: "Edit Brand Alpha" })
  );
  const name = screen.getByLabelText("Name");
  await user.clear(name);
  await user.type(name, "Brand Updated{Enter}");
  expect(updateBrand).toHaveBeenCalledWith("brand-alpha", {
    name: "Brand Updated",
    version: 1,
  });
});

it("preserves category form values and data after validation failure", async () => {
  const user = userEvent.setup();
  updateCategory.mockRejectedValue(
    Object.assign(new Error("Category name is already in use."), {
      status: 409,
      code: "CATEGORY_CONFLICT",
    })
  );
  render(<AdminCategoriesPage />);
  await user.click(await screen.findByRole("button", { name: "Edit Alpha" }));
  const name = screen.getByLabelText("Name");
  await user.clear(name);
  await user.type(name, "Duplicate name");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Category name is already in use."
  );
  expect(screen.getByLabelText("Name")).toHaveValue("Duplicate name");
  expect(screen.getByText("Alpha")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Reload latest categories" })
  ).not.toBeInTheDocument();
});

it("preserves current data and the form through version-conflict Reload", async () => {
  const user = userEvent.setup();
  const latest = { ...orderedCategories[0], name: "Server Alpha", version: 3 };
  listCategories
    .mockResolvedValueOnce({ categories: orderedCategories })
    .mockResolvedValueOnce({ categories: [latest, orderedCategories[1]] });
  updateCategory.mockRejectedValue(
    Object.assign(new Error("Category changed elsewhere."), {
      status: 409,
      code: "CATEGORY_VERSION_CONFLICT",
    })
  );
  render(<AdminCategoriesPage />);
  await user.click(await screen.findByRole("button", { name: "Edit Alpha" }));
  const name = screen.getByLabelText("Name");
  await user.clear(name);
  await user.type(name, "Local Alpha");
  await user.click(screen.getByRole("button", { name: "Save" }));
  const reload = await screen.findByRole("button", {
    name: "Reload latest categories",
  });
  expect(screen.getByLabelText("Name")).toHaveValue("Local Alpha");
  expect(screen.getByText("Alpha")).toBeInTheDocument();
  await user.click(reload);
  expect(await screen.findByText("Server Alpha")).toBeInTheDocument();
  expect(screen.getByLabelText("Name")).toHaveValue("Local Alpha");
  expect(screen.getByLabelText("Name")).toHaveFocus();
  expect(
    screen.queryByRole("button", { name: "Reload latest categories" })
  ).not.toBeInTheDocument();
});

it("exposes busy semantics, disables mutations, and keeps search usable", async () => {
  const user = userEvent.setup();
  const pendingMutation = deferred();
  createBrand.mockReturnValue(pendingMutation.promise);
  listBrands
    .mockResolvedValueOnce({ brands: existingBrands })
    .mockResolvedValueOnce({ brands: existingBrands });
  render(<AdminBrandsPage />);
  await user.click(await screen.findByRole("button", { name: "Add brand" }));
  await user.type(screen.getByLabelText("Name"), "Pending Brand");
  const save = screen.getByRole("button", { name: "Save" });
  await user.click(save);
  expect(save).toBeDisabled();
  expect(
    screen.getByRole("heading", { name: "Brands" }).closest(".taxonomy-editor")
  ).toHaveAttribute("aria-busy", "true");
  expect(screen.getByRole("button", { name: "Add brand" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  save.click();
  expect(createBrand).toHaveBeenCalledTimes(1);
  const search = screen.getByLabelText("Search brands");
  expect(search).not.toBeDisabled();
  await user.type(search, "alpha");
  expect(search).toHaveValue("alpha");
  pendingMutation.resolve({
    brand: {
      id: "pending-brand",
      name: "Pending Brand",
      version: 1,
      isActive: true,
    },
  });
  expect(await screen.findByText("Brand created.")).toBeInTheDocument();
});

it("focuses Add/Edit forms and returns focus to their originating controls", async () => {
  const user = userEvent.setup();
  render(
    <BrandEditor brands={existingBrands} onSave={vi.fn()} onToggle={vi.fn()} />
  );
  const add = screen.getByRole("button", { name: "Add brand" });
  await user.click(add);
  expect(screen.getByLabelText("Name")).toHaveFocus();
  expect(screen.getByRole("form")).toHaveAccessibleName("Add brand");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(add).toHaveFocus();

  const edit = screen.getByRole("button", { name: "Edit Brand Alpha" });
  await user.click(edit);
  expect(screen.getByLabelText("Name")).toHaveFocus();
  expect(screen.getByLabelText("Name")).toHaveValue("Brand Alpha");
  expect(screen.getByRole("form")).toHaveAccessibleName("Edit brand");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(edit).toHaveFocus();
});

it("restores focus after keyboard create and update submissions", async () => {
  const user = userEvent.setup();
  render(<BrandFocusHarness />);
  await user.click(screen.getByRole("button", { name: "Add brand" }));
  await user.type(screen.getByLabelText("Name"), "Keyboard Brand{Enter}");
  expect(
    await screen.findByRole("button", { name: "Edit Keyboard Brand" })
  ).toHaveFocus();

  await user.click(screen.getByRole("button", { name: "Edit Keyboard Brand" }));
  const name = screen.getByLabelText("Name");
  await user.clear(name);
  await user.type(name, "Updated Keyboard Brand{Enter}");
  expect(
    await screen.findByRole("button", {
      name: "Edit Updated Keyboard Brand",
    })
  ).toHaveFocus();
});

it("restores focus to the updated lifecycle control", async () => {
  const user = userEvent.setup();
  render(<BrandFocusHarness />);
  await user.click(screen.getByRole("button", { name: "Archive Brand Alpha" }));
  expect(
    await screen.findByRole("button", { name: "Reactivate Brand Alpha" })
  ).toHaveFocus();
  await user.keyboard(" ");
  expect(
    await screen.findByRole("button", { name: "Archive Brand Alpha" })
  ).toHaveFocus();
});

it("preserves logical category focus after reorder", async () => {
  const user = userEvent.setup();
  render(<CategoryReorderHarness />);
  await user.click(screen.getByRole("button", { name: "Move Gamma up" }));
  expect(screen.getByRole("button", { name: "Move Gamma up" })).toHaveFocus();
});

it("keeps a failed save open with focus inside the editor", async () => {
  const user = userEvent.setup();
  render(
    <BrandEditor
      brands={existingBrands}
      onSave={vi.fn(async () => ({ ok: false }))}
      onToggle={vi.fn()}
    />
  );
  await user.click(screen.getByRole("button", { name: "Edit Brand Alpha" }));
  const name = screen.getByLabelText("Name");
  await user.clear(name);
  await user.type(name, "Preserved value");
  const save = screen.getByRole("button", { name: "Save" });
  await user.click(save);
  expect(screen.getByLabelText("Name")).toHaveValue("Preserved value");
  expect(screen.getByRole("form")).toBeInTheDocument();
  expect(save).toHaveFocus();
});

it("provides scoped Brand table semantics", () => {
  render(
    <BrandEditor brands={existingBrands} onSave={vi.fn()} onToggle={vi.fn()} />
  );
  expect(
    screen.getByRole("table", {
      name: "Brand names, product counts, statuses, and actions",
    })
  ).toBeInTheDocument();
  for (const heading of ["Name", "Products", "Status", "Actions"])
    expect(screen.getByRole("columnheader", { name: heading })).toHaveAttribute(
      "scope",
      "col"
    );
});

it("edits categories without hiding Admin product counts", async () => {
  const user = userEvent.setup();
  const save = vi.fn();
  render(
    <CategoryTreeEditor
      categories={[
        {
          id: "c",
          name: "Makeup",
          parentId: null,
          displayOrder: 0,
          version: 1,
          isActive: true,
          draftProductCount: 4,
          activeProductCount: 2,
          archivedProductCount: 1,
        },
      ]}
      onSave={save}
      onToggle={vi.fn()}
      onMove={vi.fn()}
    />
  );
  expect(
    screen.getByText("4 draft / 2 active / 1 archived")
  ).toBeInTheDocument();
  const category = screen.getByRole("group", { name: "Makeup category" }),
    actions = within(category).getByRole("group", {
      name: "Makeup category actions",
    });
  expect(category).toHaveClass("tree-row");
  expect(category.querySelector(".category-row-content")).not.toBeNull();
  expect(actions).toHaveClass("category-row-actions");
  expect(
    within(actions).getByRole("button", { name: "Move Makeup up" })
  ).toBeDisabled();
  expect(
    within(actions).getByRole("button", { name: "Move Makeup down" })
  ).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Edit Makeup" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(save).toHaveBeenCalled();
});

it("reorders a complete sibling set with one atomic request", async () => {
  const user = userEvent.setup();
  render(<AdminCategoriesPage />);
  await user.click(await screen.findByRole("button", { name: "Move Beta up" }));
  await waitFor(() =>
    expect(reorderCategories).toHaveBeenCalledWith(null, [
      { id: "beta", version: 4 },
      { id: "alpha", version: 2 },
    ])
  );
  expect(updateCategory).not.toHaveBeenCalled();
  expect(screen.getByText("Category order updated.")).toBeInTheDocument();
});

it("preserves an archived brand and reports dependency failures", async () => {
  const user = userEvent.setup();
  const archived = {
    id: "archived-brand",
    name: "Archived Brand",
    version: 1,
    isActive: false,
    draftProductCount: 2,
    activeProductCount: 0,
    archivedProductCount: 3,
  };
  listBrands.mockResolvedValueOnce({ brands: [archived] });
  setBrandActive.mockRejectedValue(
    Object.assign(new Error("Brand has dependent products."), {
      status: 409,
      code: "BRAND_HAS_DEPENDENCIES",
    })
  );
  render(<AdminBrandsPage />);
  await user.click(
    await screen.findByRole("button", { name: "Reactivate Archived Brand" })
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Brand has dependent products."
  );
  expect(screen.getByText("Archived")).toBeInTheDocument();
  expect(
    screen.getByText("2 draft / 0 active / 3 archived")
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Reload latest brands" })
  ).not.toBeInTheDocument();
});

it("continues filtering brands without losing preserved rows", async () => {
  const user = userEvent.setup();
  render(
    <BrandEditor
      brands={[
        { id: "a", name: "Alpha", isActive: true },
        { id: "b", name: "Beta", isActive: true },
      ]}
      onSave={vi.fn()}
      onToggle={vi.fn()}
    />
  );
  await user.type(screen.getByLabelText("Search brands"), "alp");
  expect(screen.getByText("Alpha")).toBeInTheDocument();
  expect(screen.queryByText("Beta")).not.toBeInTheDocument();
});
