import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import CategoryTreeEditor from "../components/CategoryTreeEditor.jsx";

// Makeup › Face › Foundation › Liquid Foundation, plus a sibling branch that
// must never be offered as a parent of its own ancestors.
const category = (id, name, parentId, displayOrder = 0) => ({
  id,
  name,
  parentId,
  displayOrder,
  version: 1,
  isActive: true,
  draftProductCount: 0,
  activeProductCount: 0,
  archivedProductCount: 0,
});

const deepTree = [
  category("makeup", "Makeup", null, 0),
  category("face", "Face", "makeup", 0),
  category("foundation", "Foundation", "face", 0),
  category("liquid", "Liquid Foundation", "foundation", 0),
  category("eyes", "Eyes", "makeup", 1),
  category("skincare", "Skincare", null, 1),
];

function renderTree(props = {}) {
  return render(
    <CategoryTreeEditor
      categories={deepTree}
      onSave={vi.fn()}
      onToggle={vi.fn()}
      onMove={vi.fn()}
      onDelete={vi.fn()}
      {...props}
    />
  );
}

const row = (name) => screen.getByRole("group", { name: `${name} category` });

it("renders arbitrarily deep categories as nested lists, not flattened rows", () => {
  renderTree();
  for (const name of ["Makeup", "Face", "Foundation", "Liquid Foundation"])
    expect(row(name)).toBeInTheDocument();

  // Depth is structural: each branch is a list labelled by its parent, so a
  // screen reader conveys the nesting without relying on indentation.
  const faceBranch = screen.getByRole("list", {
    name: "Subcategories of Face",
  });
  expect(
    within(faceBranch).getByRole("group", { name: "Foundation category" })
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("list", { name: "Subcategories of Liquid Foundation" })
  ).toBeNull();
});

it("states each nested category's ancestry in text, never by indentation alone", () => {
  renderTree();
  expect(
    within(row("Liquid Foundation")).getByText("in Makeup › Face › Foundation")
  ).toBeInTheDocument();
  expect(within(row("Face")).getByText("in Makeup")).toBeInTheDocument();
  // A top-level category has no path to state.
  expect(within(row("Makeup")).queryByText(/^in /)).toBeNull();
});

it("stops indenting past a few levels so a deep branch stays readable", () => {
  renderTree({
    categories: [...deepTree, category("dewy", "Dewy", "liquid", 0)],
  });
  // A realistic taxonomy indents in full.
  expect(
    screen.getByRole("list", { name: "Subcategories of Face" })
  ).not.toHaveClass("tree-branch-flat");
  expect(
    screen.getByRole("list", { name: "Subcategories of Foundation" })
  ).not.toHaveClass("tree-branch-flat");
  // Past that the nesting semantics stay, but the row stops marching
  // rightwards off a narrow screen; the textual path carries the meaning.
  expect(
    screen.getByRole("list", { name: "Subcategories of Liquid Foundation" })
  ).toHaveClass("tree-branch-flat");
  expect(
    within(screen.getByRole("group", { name: "Dewy category" })).getByText(
      "in Makeup › Face › Foundation › Liquid Foundation"
    )
  ).toBeInTheDocument();
});

it("offers every category as a parent, excluding the category and its subtree", async () => {
  const user = userEvent.setup();
  renderTree();
  await user.click(screen.getByRole("button", { name: "Edit Face" }));

  const picker = screen.getByLabelText("Parent");
  const options = within(picker)
    .getAllByRole("option")
    .map((option) => option.textContent);
  expect(options).toContain("Top level");
  expect(options).toContain("Makeup");
  expect(options).toContain("Skincare");
  // Its own subtree would be a cycle; the database refuses it, so the picker
  // never offers it.
  for (const forbidden of ["Face", "Foundation", "Liquid Foundation"])
    expect(options.some((label) => label.includes(forbidden))).toBe(false);
  // Deeper options carry their full path, so the dashes are decoration only.
  expect(options).toContain("— Eyes (in Makeup)");
});

it("creates a subcategory under any category, at any depth", async () => {
  const user = userEvent.setup();
  const save = vi.fn().mockResolvedValue({ ok: true, item: { id: "matte" } });
  renderTree({ onSave: save });

  await user.click(
    screen.getByRole("button", {
      name: "Add subcategory under Liquid Foundation",
    })
  );
  await user.type(screen.getByLabelText("Name"), "Matte");
  await user.click(screen.getByRole("button", { name: "Save" }));

  expect(save).toHaveBeenCalledWith(null, {
    name: "Matte",
    parentId: "liquid",
    displayOrder: 0,
  });
});

it("moves a category by reordering it only among its own siblings", async () => {
  const user = userEvent.setup();
  const move = vi.fn().mockResolvedValue({ ok: true });
  renderTree({ onMove: move });

  // Face and Eyes are siblings under Makeup; Face is first, so it cannot move
  // up out of its branch.
  expect(screen.getByRole("button", { name: "Move Face up" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Move Eyes down" })).toBeDisabled();
  // An only child has no reordering to do in either direction.
  expect(
    screen.getByRole("button", { name: "Move Foundation up" })
  ).toBeDisabled();

  await user.click(screen.getByRole("button", { name: "Move Face down" }));
  expect(move).toHaveBeenCalledWith(expect.objectContaining({ id: "face" }), 1);
});

it("survives a corrupt parent chain instead of recursing forever", () => {
  // A cycle can only reach the client through corrupt data -- the trigger
  // refuses to create one -- but rendering must still terminate.
  renderTree({
    categories: [
      category("makeup", "Makeup", null, 0),
      category("loop-a", "Loop A", "loop-b"),
      category("loop-b", "Loop B", "loop-a"),
    ],
  });
  expect(row("Makeup")).toBeInTheDocument();
  // The unreachable pair is simply not rendered; nothing hangs or duplicates.
  expect(screen.queryByRole("group", { name: "Loop A category" })).toBeNull();
});
